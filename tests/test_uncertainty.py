import unittest

import numpy as np

from v4.uncertainty import intervals


def market_curve(n=100):
    return [
        {"date": str(day), "value": 100 * 1.002**day, "spy": 100 * 1.001**day}
        for day in range(n + 1)
    ]


class UncertaintyTests(unittest.TestCase):
    def test_compounding_and_sparse_signals(self):
        sample = [{"exit_date": "4", "pnl": 1, "exceptional": True}]
        bands = intervals(market_curve(), sample, 10)
        self.assertEqual(bands["win_rate"], [None, None])
        self.assertEqual(bands["exceptional_rate"], [None, None])
        np.testing.assert_allclose(bands["excess_return"], [1.002**100 - 1.001**100] * 2)

    def test_preserve_exit_date_clusters_and_uneven_final_block(self):
        # One loss and two wins on each date, one win in the exceptional pair.
        trades = [
            {"exit_date": str(day), "pnl": pnl, "exceptional": j < 2}
            for day in range(1, 102)
            for j, pnl in enumerate((-1, 1, 1))
        ]
        bands = intervals(market_curve(101), trades, 10)
        self.assertEqual(bands["win_rate"], [2 / 3, 2 / 3])
        self.assertEqual(bands["exceptional_rate"], [0.5, 0.5])

    def test_market_pairing_and_reproducibility(self):
        curve = market_curve()
        for i, row in enumerate(curve):
            row["value"] = row["spy"] = 100 + i % 8
        trades = [{"exit_date": str(i), "pnl": 1 if i < 50 else -1} for i in range(1, 101)]
        bands = intervals(curve, trades, 10)
        self.assertEqual(bands["excess_return"], [0, 0])
        self.assertEqual(bands, intervals(curve, trades, 10))
        self.assertLess(bands["win_rate"][0], 0.49)
        self.assertGreater(bands["win_rate"][1], 0.49)
        self.assertEqual(bands["exceptional_rate"], [None, None])

    def test_insufficient_history_and_invalid_block(self):
        self.assertTrue(all(x == [None, None] for x in intervals(market_curve(), [], 21).values()))
        with self.assertRaises(ValueError):
            intervals(market_curve(), [], 0)
