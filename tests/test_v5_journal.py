import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import pandas as pd

from v5.journal import record
from v5.models import H


class JournalTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.days = pd.bdate_range("2026-01-05", periods=H + 1)
        self.prices = pd.DataFrame(
            [
                (day, name, 100.0, 100.0)
                for day in self.days
                for name in ("SPY", "A", "B", "C", "D", "E")
            ],
            columns=["date", "ticker", "open", "close"],
        )
        self.ranks = pd.DataFrame(
            {
                "ticker": list("ABCDE"),
                "sector": list("XXYZW"),
                "weight": 0.2,
                "score": [0.99, 0.93, 0.88, 0.8, 0.55],
                "win_estimate": 0.55,
                "net_estimate": 0.03,
                "high_score": True,
            }
        )

    def log(self, i, ranks=None, fingerprint="f" * 64, asof="2026-01-04"):
        prices = self.prices[self.prices.date <= self.days[i]]
        result = record(
            self.folder,
            fingerprint,
            asof,
            self.ranks if ranks is None else ranks,
            prices,
        )
        json.dumps(result, allow_nan=False)
        return result

    def test_first_observation_and_cooldown(self):
        def names(report):
            return "".join(row["ticker"] for row in report["latest_picks"])

        first = self.log(0)
        self.assertEqual(names(first), "ACD")
        self.assertIsNone(first["win_rate"])
        self.assertEqual(first, self.log(0, self.ranks[::-1]))
        self.assertEqual(names(self.log(9)), "BE")
        tenth = self.log(10)
        self.assertEqual(names(tenth), "ACD")
        self.assertEqual(tenth["missing_sessions"], 8)
        self.assertTrue(tenth["warnings"])

    def test_empty_and_incompatible(self):
        self.assertEqual(self.log(0, self.ranks.iloc[:0])["pending"], 0)
        with self.assertRaisesRegex(ValueError, "separate"):
            self.log(1, fingerprint="e" * 64)
        with self.assertRaisesRegex(ValueError, "after"):
            self.log(1, asof="2026-01-06")
        self.assertEqual(len(list(self.folder.glob("*.json"))), 1)
        self.log(5)
        with self.assertRaisesRegex(ValueError, "missing"):
            self.log(4)

    def test_matching_entry_exit_and_missing_bar(self):
        self.log(0)
        self.assertEqual(self.log(H - 1, self.ranks.iloc[:0])["pending"], 3)
        p = self.prices
        p.loc[(p.date == self.days[1]) & (p.ticker == "A"), "open"] = 90.0
        p.loc[(p.date == self.days[-1]) & (p.ticker == "SPY"), "close"] = 101.0
        self.prices = p[~((p.date == self.days[-1]) & (p.ticker == "D"))]
        result = self.log(H, self.ranks.iloc[:0])
        self.assertEqual(result["closed"], 2)
        self.assertEqual(result["unavailable"], 1)
        self.assertEqual(result["pending"], 0)
        self.assertEqual(result["win_rate"], 0.5)
        cost = 0.9995 / 1.0005
        self.assertAlmostEqual(result["mean_return"], (100 / 90 + 1) * cost / 2 - 1)
        self.assertAlmostEqual(result["spy_mean_return"], 1.01 * cost - 1)
        self.assertEqual(result["spy_wins"], 2)
