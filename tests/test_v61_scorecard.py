"""An independent, read-only valuation of forecasts frozen before the open."""

import json
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import pandas as pd

from v5.artifacts import digest
from v61.journal import SESSION, record
from v61.scorecard import DEFAULT, evaluate, read_decisions


class ScorecardTests(unittest.TestCase):
    def setUp(self):
        sandbox = TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.folder = Path(sandbox.name) / "journal"
        self.days = pd.date_range("2027-03-29", periods=41, freq=SESSION)
        self.prices = pd.DataFrame(
            [
                (date, ticker, 100.0, final if i == 40 else 100.0)
                for i, date in enumerate(self.days)
                for ticker, final in [("SPY", 104.0), ("A", 110.0), ("B", 90.0)]
            ],
            columns=["date", "ticker", "open", "close"],
        )
        picks = pd.DataFrame(
            {
                "date": self.days[0],
                "ticker": ["A", "B"],
                "weight": 1 / 3,
                "score": 0.8,
                "probability": [0.56, 0.55],
            }
        )
        books = {"v4": picks, "v6": picks, "v61": picks.assign(calibrated=[0.66, 0.59])}
        record(
            self.folder,
            digest(DEFAULT),
            "2026-12-11",
            self.prices.iloc[:3],
            books,
            now=datetime.fromisoformat("2027-03-29T20:02:00+00:00"),
        )
        self.now = datetime(2027, 6, 1, tzinfo=UTC)
        self.log, self.thresholds = read_decisions(DEFAULT, self.folder, self.now)

    def score(self, prices):
        return evaluate(self.log, self.thresholds, prices, self.now)

    def test_full_horizon_cutoff_fees_and_no_writes(self):
        original = {p.name: p.read_bytes() for p in self.folder.iterdir()}
        for n in (1, 40):
            interim = self.score(self.prices[self.prices.date < self.days[n]])
            self.assertEqual(interim["v61"]["pending"], 2)
            self.assertIsNone(interim["v61"]["matched_spy_gap"])
            self.assertIsNone(interim["v61"]["win_rate"])
            self.assertIsNone(interim["v61"]["exceptional_rate"])
        final = self.score(self.prices)
        book = final["v61"]
        self.assertEqual(book["trades"], 2)
        self.assertEqual(book["pending"], 0)
        self.assertEqual(book["win_rate"], 0.5)
        self.assertEqual(book["exceptional_count"], 1)
        self.assertEqual(book["exceptional_rate"], 1)
        self.assertEqual(book["exceptional_dates"], 1)
        self.assertIsNone(final["v4"]["exceptional_rate"])
        ratio = 0.9995 / 1.0005
        self.assertAlmostEqual(book["matched_spy_gap"], -0.04 * ratio)
        self.assertEqual(book["beat_spy"], 1)
        self.assertAlmostEqual(book["total_return"], (ratio - 1) / 60)
        self.assertAlmostEqual(final["spy_return"], 1.04 * ratio - 1)
        self.assertAlmostEqual(
            book["calibrated_brier"], ((1 - 0.66) ** 2 + 0.59**2) / 2
        )
        self.assertEqual(
            original, {p.name: p.read_bytes() for p in self.folder.iterdir()}
        )
        json.dumps(final, allow_nan=False)

    def test_matched_spy_uses_each_entry_open_and_actual_capital(self):
        # Reweight the profitable stock to one quarter of the amount invested.
        for point in self.log.values():
            point["v61"][0]["weight"] = 1 / 9
        self.prices.loc[
            (self.prices.ticker == "SPY") & (self.prices.date == self.days[1]), "open"
        ] = 95
        scores = self.score(self.prices)
        expected = (0.25 * 1.10 + 0.75 * 0.90 - 104 / 95) * 0.9995 / 1.0005
        self.assertAlmostEqual(scores["v61"]["matched_spy_gap"], expected)
        self.assertNotEqual(
            scores["v61"]["matched_spy_gap"], scores["v4"]["matched_spy_gap"]
        )
        from v61.scorecard import render

        self.assertIn("1/2", render(scores))
        self.assertIn("2027-05-24", render(scores))

    def test_no_signal_day_between_two_decisions_stays_cash(self):
        day = self.days[2]
        books = {
            k: pd.DataFrame(
                {
                    "date": [day],
                    "ticker": ["A"],
                    "weight": [0.25],
                    "score": [0.5],
                    "probability": [0.55],
                }
            )
            for k in ("v4", "v6", "v61")
        }
        record(
            self.folder,
            digest(DEFAULT),
            "2026-12-11",
            self.prices.iloc[:9],
            books,
            now=datetime.fromisoformat("2027-03-31T20:02:00+00:00"),
        )
        self.log, self.thresholds = read_decisions(DEFAULT, self.folder, self.now)
        result = self.score(self.prices)
        self.assertEqual(result["unrecorded_sessions"], 1)
        self.assertEqual(result["v61"]["pending"], 1)
        self.assertEqual(result["v61"]["trades"], 2)
        self.assertEqual(result["last_maturity"], "2027-05-26")
        self.assertAlmostEqual(
            result["v61"]["matched_spy_gap"], -0.04 * 0.9995 / 1.0005
        )

    def test_matches_stop_at_last_maturity(self):
        extra = self.prices.iloc[-3:].assign(date=self.days[-1] + SESSION, close=1)
        self.assertEqual(
            self.score(self.prices), self.score(pd.concat([self.prices, extra]))
        )

    def test_missing_prices_never_erase_a_loser_or_shift_a_fill(self):
        for ticker, i in (("SPY", 2), ("B", 1), ("B", 20), ("A", 40)):
            keep = (self.prices.ticker != ticker) | (self.prices.date != self.days[i])
            with self.subTest(ticker=ticker, i=i), self.assertRaises(ValueError):
                self.score(self.prices[keep])
        with self.assertRaises(ValueError):
            self.score(pd.concat([self.prices, self.prices.iloc[-1:]]))
        with self.assertRaises(ValueError):
            self.score(self.prices.assign(close=float("inf")))

    def test_no_unfinished_or_future_marks(self):
        with self.assertRaisesRegex(ValueError, "close"):
            evaluate(
                self.log,
                self.thresholds,
                self.prices,
                datetime.fromisoformat("2027-05-24T19:59:59+00:00"),
            )
        earlier = self.prices[self.prices.date <= self.days[2]]
        with self.assertRaises(ValueError):
            self.score(earlier[earlier.date > self.days[0]])

    def test_rejects_wrong_policy_report_and_empty_log(self):
        policy = self.folder.parent / "policy.json"
        policy.write_bytes(DEFAULT.read_bytes())
        report = json.loads(DEFAULT.with_name("report.json").read_text())
        report["inputs"]["prices"] = "bad"
        policy.with_name("report.json").write_text(json.dumps(report))
        with self.assertRaisesRegex(ValueError, "report"):
            read_decisions(policy, self.folder, self.now)
        with self.assertRaisesRegex(ValueError, "journal"):
            read_decisions(DEFAULT, self.folder.parent / "empty", self.now)

    def test_online_prices_end_at_last_maturity_and_only_use_journal_symbols(self):
        from v61.scorecard import refresh

        def quote(ticker, start, end):
            self.assertEqual(start, self.days[0].date())
            self.assertEqual(end, self.days[-1].date() + timedelta(days=1))
            return self.prices[self.prices.ticker == ticker]

        with patch("v61.scorecard.download", side_effect=quote) as fetch:
            frame = refresh(self.log, self.now)
            self.assertEqual(fetch.call_count, 3)
            self.assertEqual(self.score(frame)["v61"]["trades"], 2)
        with (
            patch(
                "v61.scorecard.download",
                side_effect=lambda *args: quote(*args).iloc[:-1],
            ),
            self.assertRaisesRegex(ValueError, "SPY"),
        ):
            refresh(self.log, self.now)

    def test_published_seed_is_pending_until_first_entry(self):
        from v61.scorecard import refresh, schedule

        now = datetime.fromisoformat("2026-12-17T12:00:00+00:00")
        log, limits = read_decisions(DEFAULT, DEFAULT.parent / "paper", now)
        calendar = schedule(log)
        self.assertEqual(calendar["first_open"], "2026-12-17")
        self.assertEqual(calendar["first_maturity"], "2027-02-16")
        self.assertEqual(len(log["2026-12-16"]["v61"]), 3)
        self.assertTrue(
            all(p["calibrated"] < limits["v61"] for p in log["2026-12-16"]["v61"])
        )
        with patch("v61.scorecard.download") as fetch:
            self.assertIsNone(refresh(log, now))
            fetch.assert_not_called()
