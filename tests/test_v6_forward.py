"""Offline fixtures for paired V6 forward paper observations."""

import json
import tempfile
import unittest
from pathlib import Path

import pandas as pd

from v6.forward import record


class ForwardTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / "forward"
        self.dates = pd.bdate_range("2027-01-04", periods=43)
        self.prices = pd.DataFrame(
            [
                (day, ticker, 100.0, final if i == 40 else 100.0)
                for i, day in enumerate(self.dates)
                for ticker, final in (("SPY", 105.0), ("A", 110.0), ("B", 90.0))
            ],
            columns=["date", "ticker", "open", "close"],
        )

    def observe(self, index, v4=None, v6=None, key="a" * 64, asof="2026-12-31"):
        day = self.dates[index]

        def order(ticker):
            if ticker is None:
                return pd.DataFrame()
            if isinstance(ticker, pd.DataFrame):
                return ticker
            return pd.DataFrame([{"date": day, "ticker": ticker, "weight": 0.3}])

        result = record(
            self.folder,
            key,
            asof,
            self.prices[self.prices.date <= day],
            order(v4),
            order(v6),
        )
        json.dumps(result, allow_nan=False)
        return result

    def test_repeated_observation_keeps_original_pair(self):
        result = self.observe(0, "A", "B")
        self.assertEqual(result, self.observe(0, "B", None))
        self.assertEqual(result["v4"]["latest_picks"], [{"ticker": "A", "weight": 0.3}])
        self.assertEqual(result["v6"]["latest_picks"], [{"ticker": "B", "weight": 0.3}])
        self.assertEqual(len(list(self.folder.glob("*.json"))), 1)
        self.assertIsNone(result["spy_return"])
        self.assertIsNone(result["v4"]["total_return"])
        self.assertEqual(result["v6"]["pending"], 1)

    def test_maturity_fees_gaps_and_common_benchmark(self):
        self.observe(0, "A", "B")
        interim = self.observe(39, "B")
        self.assertEqual(interim["v4"]["pending"], 2)
        self.assertEqual(interim["v4"]["trades"], 0)
        self.assertIsNone(interim["v6"]["win_rate"])
        result = self.observe(40)
        fee_factor = 0.9995 / 1.0005
        self.assertAlmostEqual(result["spy_return"], 1.05 * fee_factor - 1)
        self.assertEqual(result["logged_days"], 3)
        self.assertEqual(result["missing_sessions"], 38)
        self.assertIn("38", result["warnings"][0])
        self.assertEqual(result["v4"]["pending"], 1)
        self.assertEqual(result["v6"]["pending"], 0)
        for name, gross, wins in [("v4", 1.1, 1), ("v6", 0.9, 0)]:
            self.assertEqual(result[name]["trades"], 1)
            self.assertEqual(result[name]["wins"], wins)
            self.assertEqual(result[name]["win_rate"], float(wins))
            self.assertAlmostEqual(
                result[name]["total_return"], (gross * fee_factor - 1) * 0.3 / 40
            )
        self.assertAlmostEqual(result["v6"]["drawdown"], result["v6"]["total_return"])
        self.assertEqual(result, self.observe(40, "B", "A"))

    def test_open_loss_is_visible_before_first_maturity(self):
        self.assertIsNone(self.observe(0, "A", "B")["v6"]["if_closed_today"])
        self.prices.loc[
            (self.prices.date == self.dates[2]) & (self.prices.ticker == "B"), "close"
        ] = 75
        result = self.observe(2)
        self.assertIsNone(result["v6"]["total_return"])
        self.assertEqual(result["v6"]["trades"], 0)
        marked = result["v6"]["if_closed_today"]
        fee = 0.9995 / 1.0005
        self.assertAlmostEqual(marked["total_return"], (0.75 * fee - 1) * 0.3 / 40)
        self.assertAlmostEqual(marked["spy_return"], fee - 1)
        self.assertLess(marked["drawdown"], 0)

    def test_no_trades_and_missing_entry_remain_in_cash(self):
        self.observe(0, None, "B")
        self.prices = self.prices.loc[
            (self.prices.date != self.dates[1]) | (self.prices.ticker != "B")
        ]
        result = self.observe(40)
        for name in ("v4", "v6"):
            self.assertEqual(result[name]["total_return"], 0)
            self.assertEqual(result[name]["trades"], 0)
            self.assertIsNone(result[name]["win_rate"])
        self.assertEqual(result["v6"]["unfilled"], 1)

    def test_missing_held_bar_stops_both_scores(self):
        self.observe(0, "A", "B")
        self.prices = self.prices.loc[
            (self.prices.date != self.dates[20]) | (self.prices.ticker != "B")
        ]
        with self.assertRaisesRegex(ValueError, "Missing held close"):
            self.observe(40)
        self.assertEqual(len(list(self.folder.glob("*.json"))), 1)

    def test_halt_is_independent_and_blocks_pending_signals(self):
        # Force a large peak and drawdown within the first of 40 sleeves.
        self.prices.loc[
            (self.prices.date == self.dates[10]) & (self.prices.ticker == "A"), "close"
        ] = 5000
        self.observe(0, "A", "B")
        result = self.observe(40, "A", "B")
        self.assertTrue(result["v4"]["halted"])
        self.assertEqual(result["v4"]["halt_date"], self.dates[11].date().isoformat())
        self.assertEqual(result["v4"]["pending"], 0)
        self.assertEqual(result["v4"]["skipped"], 1)
        self.assertFalse(result["v6"]["halted"])
        self.assertEqual(result["v6"]["pending"], 1)

    def test_invalid_pair_cannot_partially_publish(self):
        with self.assertRaises(ValueError):
            self.observe(0, "A", "SPY")
        with self.assertRaises(ValueError):
            self.observe(0, "A", asof="2027-01-04")
        with self.assertRaises(ValueError):
            self.observe(0, key="abc")
        for day, weight in [(0, 1.1), (1, 0.3)]:
            with self.assertRaises(ValueError):
                self.observe(
                    0,
                    "A",
                    pd.DataFrame(
                        [{"date": self.dates[day], "ticker": "B", "weight": weight}]
                    ),
                )
        self.assertFalse(list(self.folder.glob("*.json")))

    def test_no_backfill_policy_or_calendar_change(self):
        self.observe(0)
        self.observe(4)
        with self.assertRaisesRegex(ValueError, "backfill"):
            self.observe(2)
        with self.assertRaisesRegex(ValueError, "policy"):
            self.observe(5, key="b" * 64)
        self.prices = self.prices[self.prices.date != self.dates[2]]
        with self.assertRaisesRegex(ValueError, "calendar"):
            self.observe(5)
        self.assertEqual(len(list(self.folder.glob("*.json"))), 2)
