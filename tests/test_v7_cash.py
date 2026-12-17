"""V7 cash budgets depend only on the signal close and planned stock weights."""

import unittest

import numpy as np
import pandas as pd

from v3.portfolio import simulate
from v7.cash import dynamic


class CashTests(unittest.TestCase):
    def setUp(self):
        self.days = pd.bdate_range("2026-12-01", periods=6)
        self.quotes = pd.DataFrame(
            [
                (d, name, 100.0, close)
                for d in self.days
                for name, close in (("A", 100.0), ("SPY", 110.0))
            ],
            columns=["date", "ticker", "open", "close"],
        )
        self.picks = pd.DataFrame(
            {"date": self.days[[0, 2]], "ticker": "A", "weight": [0.4, 0.6]}
        )

    def test_market_thresholds_missing_values_and_prefix_invariance(self):
        state = pd.DataFrame(
            {
                "above_200": [True, True, True, False, True, None],
                "volatility": [0.20, 0.25, 0.251, 0.10, np.nan, 0.10],
                "breadth": [0.50, 0.40, 0.60, 0.90, 0.90, 0.70],
            },
            index=self.days,
        )
        weights = dynamic(state)
        self.assertTrue(weights.index.equals(state.index))
        self.assertEqual(weights.tolist(), [0.5, 0.25, 0, 0, 0, 0])
        pd.testing.assert_series_equal(weights.iloc[:2], dynamic(state.iloc[:2]))
        state["above_200"] = True
        state["volatility"] = 0.15
        state["breadth"] = [0.399, np.nan, 0.49, np.inf, 0.60, 1.0]
        self.assertEqual(dynamic(state).tolist(), [0, 0, 0.25, 0, 0.5, 0.5])

    def test_fees_cash_and_lag_with_unsorted_fractions(self):
        fractions = pd.Series([0.25, 0.50], index=self.days[[2, 0]])
        run = simulate(self.picks, self.quotes, 2, bps=10, residual_fractions=fractions)
        trades = run["trades"]
        self.assertEqual([t["ticker"] for t in trades], ["A", "SPY", "A", "SPY"])
        stock, fund, second, next_fund = trades
        self.assertEqual(fund["entry_date"], "2026-12-02")
        self.assertEqual(fund["exit_date"], "2026-12-03")
        self.assertEqual(stock["cost"], 2000)
        self.assertEqual(fund["cost"], 1500)
        self.assertAlmostEqual(fund["pnl"], 1500 * (1.1 * 0.999 / 1.001 - 1))
        sleeve = 5000 + stock["pnl"] + fund["pnl"]
        self.assertAlmostEqual(second["cost"], 0.6 * sleeve)
        self.assertAlmostEqual(next_fund["cost"], 0.1 * sleeve)

    def test_zero_and_full_match_legacy_modes_and_empty_days_remain_cash(self):
        for invest in (False, True):
            fraction = pd.Series(float(invest), index=self.days)
            before = simulate(self.picks, self.quotes, 1, invest_residual=invest)
            after = simulate(self.picks, self.quotes, 1, residual_fractions=fraction)
            self.assertEqual(before, after)
        for picks in (self.picks.head(0), self.picks.assign(weight=0)):
            run = simulate(picks, self.quotes, 1, residual_fractions=fraction)
            self.assertEqual(run["trades"], [])
        run = simulate(
            self.picks.assign(weight=1), self.quotes, 1, residual_fractions=fraction
        )
        self.assertEqual([t["ticker"] for t in run["trades"]], ["A", "A"])

    def test_halt_and_unfilled_cash_apply_to_the_same_sleeve(self):
        fraction = pd.Series(1.0, index=self.days)
        self.quotes.loc[self.quotes.ticker == "SPY", "close"] = 50
        self.quotes = self.quotes.drop(index=2)  # First stock's opening quote missing.
        run = simulate(self.picks, self.quotes, 1, bps=0, residual_fractions=fraction)
        self.assertEqual(run["metrics"]["unfilled"], 1)
        self.assertEqual(run["metrics"]["halt_date"], "2026-12-02")
        self.assertAlmostEqual(run["metrics"]["total_return"], -0.30)
        self.assertEqual(len(run["trades"]), 1)
        self.assertEqual(run["trades"][0]["cost"], 6000)

    def test_no_conflicting_or_invalid_schedules(self):
        valid = pd.Series(0.5, index=self.days)
        for fractions in (
            valid.iloc[1:],
            pd.concat([valid, valid.iloc[:1]]),
            valid.reset_index(drop=True),
            valid.astype(str),
            0.5,
            *[
                valid.where(valid.index != self.days[0], x)
                for x in (-0.01, 1.01, np.nan, np.inf)
            ],
        ):
            with self.subTest(fractions=fractions), self.assertRaises(ValueError):
                simulate(self.picks, self.quotes, 1, residual_fractions=fractions)
        with self.assertRaises(ValueError):
            simulate(
                self.picks,
                self.quotes,
                1,
                invest_residual=True,
                residual_fractions=valid,
            )
        with self.assertRaises(ValueError):
            simulate(self.picks, self.quotes, 0, residual_fractions=valid)
