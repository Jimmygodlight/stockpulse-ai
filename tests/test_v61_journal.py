"""Prospective V6.1 decisions and realized outcomes with no network access."""

import json
import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory

import pandas as pd

from v61.journal import record


class JournalTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / "paper"
        # Session 0 follows Good Friday. No scheduled holidays through session 40.
        self.dates = pd.bdate_range("2027-03-29", "2027-05-24")
        self.prices = pd.DataFrame(
            [
                (day, ticker, 100.0, final if i == 40 else 100.0)
                for i, day in enumerate(self.dates)
                for ticker, final in (("SPY", 105.0), ("A", 110.0), ("B", 90.0))
            ],
            columns=["date", "ticker", "open", "close"],
        )

    def books(self, day):
        def picks(symbol):
            return pd.DataFrame(
                {
                    "date": [day],
                    "ticker": [symbol],
                    "weight": [0.3],
                    "probability": [0.6],
                    "score": [0.75],
                }
            )

        return {
            "v4": picks("B"),
            "v6": picks("A"),
            "v61": picks("A").assign(calibrated=0.7),
        }

    def log(self, i=0, *, at=None, books=None, fingerprint="a" * 64, asof="2027-03-25"):
        day = self.dates[i]
        now = datetime.fromisoformat(at or f"{day.date()}T20:01:00+00:00")
        result = record(
            self.folder,
            fingerprint,
            asof,
            self.prices[self.prices.date <= day],
            books if books is not None else self.books(day),
            now=now,
        )
        json.dumps(result, allow_nan=False)
        return result

    def test_rejects_unfinished_future_and_already_executable_first_snapshot(self):
        for stamp in (
            "2027-03-28T20:00:00+00:00",
            "2027-03-29T19:59:59+00:00",
            "2027-03-30T13:30:00+00:00",
            "2027-04-01T21:00:00+00:00",
            "2027-03-29T20:00:00",
        ):
            with self.subTest(stamp=stamp), self.assertRaises(ValueError):
                self.log(at=stamp)
        self.assertFalse(list(self.folder.glob("*.json")))
        self.assertEqual(self.log(at="2027-03-29T20:00:00+00:00")["logged_days"], 1)

    def test_holiday_and_dst_weekends_have_correct_next_open(self):
        # ISO timestamps intentionally use UTC.
        for day, opening in (
            ("2026-12-24", "2026-12-28T14:30:00+00:00"),  # Christmas
            ("2027-01-15", "2027-01-19T14:30:00+00:00"),  # MLK
            ("2027-03-12", "2027-03-15T13:30:00+00:00"),  # DST shift
            ("2027-03-25", "2027-03-29T13:30:00+00:00"),  # Good Friday
            ("2027-06-17", "2027-06-21T13:30:00+00:00"),  # Juneteenth
            ("2027-07-02", "2027-07-06T13:30:00+00:00"),  # Independence Day
            ("2027-12-30", "2027-12-31T14:30:00+00:00"),  # NYSE open on Dec 31
        ):
            with self.subTest(day=day):
                date = pd.Timestamp(day)
                prices = self.prices[self.prices.date == self.dates[0]].assign(
                    date=date
                )
                args = (
                    self.folder / day,
                    "a" * 64,
                    "2026-12-11",
                    prices,
                    self.books(date),
                )
                instant = datetime.fromisoformat(opening)
                with self.assertRaises(ValueError):
                    record(*args, now=instant)
                self.assertEqual(
                    record(*args, now=instant - pd.Timedelta(1, unit="s"))["latest"],
                    day,
                )

    def test_rejects_synthetic_holiday_sessions(self):
        for day in ("2027-03-26", "2027-03-27"):
            date = pd.Timestamp(day)
            prices = self.prices[self.prices.date == self.dates[0]].assign(date=date)
            with self.assertRaises(ValueError):
                record(
                    self.folder,
                    "a" * 64,
                    "2026-12-11",
                    prices,
                    self.books(date),
                    now=datetime.fromisoformat(day + "T21:00:00+00:00"),
                )

    def test_first_decisions_are_frozen_and_unchanged_on_repeat(self):
        result = self.log()
        day = self.folder / "2027-03-29.json"
        frozen = day.read_bytes()
        self.assertIsNone(result["spy_return"])
        for name in ("v4", "v6", "v61"):
            self.assertEqual(result[name]["pending"], 1)
            self.assertIsNone(result[name]["win_rate"])
            self.assertIsNone(result[name]["if_closed_today"])
        self.assertEqual(result["v61"]["latest_picks"][0]["calibrated"], 0.7)
        replacement = self.books(self.dates[0])
        replacement["v61"]["calibrated"] = 0.1
        replacement["v4"] = pd.DataFrame()
        self.assertEqual(
            result, self.log(books=replacement, at="2027-03-30T13:29:59+00:00")
        )
        self.assertEqual(day.read_bytes(), frozen)

    def test_only_matured_trades_affect_win_rate_and_brier(self):
        self.log()
        interim = self.log(39)
        self.assertIsNone(interim["v61"]["brier"])
        self.assertIsNone(interim["v61"]["calibrated_brier"])
        self.assertEqual(interim["v61"]["pending"], 2)
        result = self.log(40)
        fee = 0.9995 / 1.0005
        self.assertAlmostEqual(result["spy_return"], 1.05 * fee - 1)
        self.assertEqual(result["logged_days"], 3)
        self.assertEqual(result["missing_sessions"], 38)
        self.assertTrue(result["warnings"])
        for name, gross, brier, wins in (
            ("v4", 0.9, 0.36, 0),
            ("v6", 1.1, 0.16, 1),
            ("v61", 1.1, 0.16, 1),
        ):
            book = result[name]
            self.assertEqual(book["trades"], 1)
            self.assertEqual(book["wins"], wins)
            self.assertEqual(book["pending"], 2)
            self.assertAlmostEqual(book["brier"], brier)
            self.assertAlmostEqual(book["total_return"], (gross * fee - 1) * 0.3 / 40)
            self.assertAlmostEqual(
                book["if_closed_today"]["total_return"], (gross * fee - 1) * 0.6 / 40
            )
        self.assertAlmostEqual(result["v61"]["calibrated_brier"], 0.09)

    def test_unfinished_loss_reported_separately_and_gaps_stay_cash(self):
        self.log()
        self.prices.loc[
            (self.prices.ticker == "A") & (self.prices.date == self.dates[2]), "close"
        ] = 75
        result = self.log(
            2, books={name: pd.DataFrame() for name in ("v4", "v6", "v61")}
        )
        self.assertIsNone(result["v6"]["total_return"])
        self.assertEqual(result["v6"]["pending"], 1)
        self.assertEqual(result["missing_sessions"], 1)
        self.assertAlmostEqual(
            result["v6"]["if_closed_today"]["total_return"],
            (0.75 * 0.9995 / 1.0005 - 1) * 0.3 / 40,
        )

    def test_invalid_forecasts_and_backfills_never_publish_partial_records(self):
        for field, value in (
            ("weight", 1.1),
            ("probability", 1.1),
            ("score", float("nan")),
            ("calibrated", float("inf")),
            ("ticker", "SPY"),
            ("date", self.dates[1]),
        ):
            books = self.books(self.dates[0])
            books["v61"][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.log(books=books)
        with self.assertRaises(ValueError):
            self.log(asof="2027-03-29")
        with self.assertRaises(ValueError):
            self.log(fingerprint="invalid")
        with self.assertRaises(ValueError):
            self.log(books={})
        self.assertFalse(list(self.folder.glob("*.json")))
        self.log()
        self.log(2)
        with self.assertRaises(ValueError):
            self.log(1)
        with self.assertRaises(ValueError):
            self.log(3, fingerprint="b" * 64)
        self.prices = self.prices[self.prices.date != self.dates[1]]
        with self.assertRaises(ValueError):
            self.log(3)
        self.assertEqual(len(list(self.folder.glob("*.json"))), 2)

    def test_missing_held_quote_stops_publication_for_every_book(self):
        self.log()
        self.prices = self.prices.loc[
            (self.prices.date != self.dates[5]) | (self.prices.ticker != "B")
        ]
        with self.assertRaisesRegex(ValueError, "Missing held close"):
            self.log(6)
        self.assertEqual(len(list(self.folder.glob("*.json"))), 1)

    def test_corrupt_or_removed_previous_observation_is_detected(self):
        self.log()
        self.log(2)
        first = self.folder / "2027-03-29.json"
        original = json.loads(first.read_text())
        original["v4"][0]["weight"] = 0.1
        first.write_text(json.dumps(original))
        with self.assertRaises(ValueError):
            self.log(3)
        first.rename(first.with_suffix(".bak"))
        with self.assertRaises(ValueError):
            self.log(3)

    def test_incomplete_close_cannot_start_a_journal(self):
        for symbol in ("SPY", "A", "B"):
            self.prices.loc[
                (self.prices.date == self.dates[0]) & (self.prices.ticker == symbol),
                "close",
            ] = float("nan")
            with self.subTest(ticker=symbol), self.assertRaises(ValueError):
                self.log()
            self.prices.loc[self.prices.date == self.dates[0], "close"] = 100
        self.assertFalse(list(self.folder.glob("*.json")))

    def test_missing_next_open_never_counts_as_a_forecast_result(self):
        self.log()
        self.prices = self.prices.loc[
            (self.prices.date != self.dates[1]) | (self.prices.ticker != "A")
        ]
        result = self.log(40)
        self.assertEqual(result["v61"]["unfilled"], 1)
        self.assertEqual(result["v61"]["pending"], 1)
        self.assertIsNone(result["v61"]["calibrated_brier"])
        self.assertEqual(result["v61"]["trades"], 0)
        self.assertEqual(result["v4"]["trades"], 1)

    def test_early_halt_blocks_new_entrants_in_only_affected_books(self):
        self.log()
        self.prices.loc[
            (self.prices.date == self.dates[2]) & (self.prices.ticker == "A"), "close"
        ] = 5000
        result = self.log(3)
        self.assertTrue(result["v61"]["if_closed_today"]["halted"])
        self.assertFalse(result["v4"]["if_closed_today"]["halted"])
        self.assertEqual(result["v61"]["pending"], 1)
        self.assertEqual(result["v4"]["pending"], 2)

    def test_paper_budget_uses_each_frozen_book(self):
        from v61.journal import prior_decisions

        self.log()
        prev = prior_decisions(self.folder, "a" * 64, "2027-03-25", self.dates[1])
        self.assertEqual(prev["v61"]["2027-03-29"][0]["ticker"], "A")
        self.assertEqual(prev["v4"]["2027-03-29"][0]["ticker"], "B")
        with self.assertRaises(ValueError):
            prior_decisions(self.folder, "c" * 64, "2027-03-25", self.dates[1])
