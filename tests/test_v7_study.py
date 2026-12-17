"""Stock and SPY accounting and time-separated model selection."""

import unittest

import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits

from tests.test_v6_strategy import history
from v4.signals import orders, prepare, train
from v6.strategy import adjusted, market
from v7.cash import dynamic
from v7.forecast import forecast
from v7.selection import decisions
from v7.study import policies, replay, validate


class StudyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.prices, cls.files = history("2025-08-01")
        p = prepare(cls.prices, cls.files)
        state = market(p, cls.prices)
        with threadpool_limits(limits=1):
            f = forecast(p, cls.prices)
            cls.reference = orders(
                adjusted(p, "volatility", state),
                40,
                "growth",
                train(p, 40, 5, True),
                "2022-01-01",
            )
        cls.v6, cls.v7 = decisions(p, state, f)
        cls.books = policies(cls.v6, cls.v7, dynamic(state))
        cls.selection, cls.runs = validate(cls.books, cls.prices)

    def test_reference_matches_incumbent_and_validation_ignores_future(self):
        pd.testing.assert_frame_equal(
            self.reference[["date", "ticker", "weight"]],
            self.v6[["date", "ticker", "weight"]],
        )
        shortened = self.prices[self.prices.date < "2025-01-01"]
        decision, rows = validate(self.books, shortened)
        self.assertEqual(decision, self.selection)
        self.assertEqual(rows, self.runs)
        self.assertEqual(set(rows), {"cash", "v6", "combined", "select"})

    def test_no_spy_win_rate_inflation_and_reconciled_returns(self):
        # Force the diagnostic to use cash allocation. Require actual SPY trades.
        selection = {
            **self.selection,
            "challenger": "cash",
            "qualified": False,
            "key": "v6",
        }
        books = policies(
            self.v6.assign(weight=0.12),
            self.v7,
            pd.Series(0.50, index=pd.DatetimeIndex(self.prices.date.unique())),
        )
        report, curve, trades = replay(books, self.prices, selection, self.runs)
        self.assertEqual(report["gate"]["key"], "v6")
        self.assertEqual([c["bps"] for c in report["costs"]], [5, 10, 20])
        self.assertEqual(curve[-1]["date"], "2025-08-01")
        m = report["costs"][0]["v7"]
        ledger = trades["v7"]
        stocks = [t for t in ledger if t["ticker"] != "SPY"]
        self.assertGreater(len(ledger), len(stocks))
        self.assertEqual(m["stock_trades"], len(stocks))
        self.assertAlmostEqual(
            m["stock_win_rate"], np.mean([t["pnl"] > 0 for t in stocks])
        )
        self.assertEqual(m["stock_trades"], report["decisions"]["kept"])
        self.assertAlmostEqual(curve[-1]["v7"], 10000 + sum(t["pnl"] for t in ledger))
        self.assertAlmostEqual(m["total_return"], curve[-1]["v7"] / 10000 - 1)
        self.assertLess(report["completed"]["v7"]["trades"], m["stock_trades"])

    def test_all_rejected_means_no_stocks_or_spy(self):
        empty = self.v7.assign(ticker=None, action="rejected", weight=0.0)
        books = policies(self.v6, empty, self.books["cash"][1])
        decision, rows = validate(books, self.prices)
        self.assertEqual(rows["select"]["5"]["stock_trades"], 0)
        self.assertFalse(decision["scores"]["combined"]["qualified"])
        report, _, trades = replay(
            books,
            self.prices,
            {**decision, "challenger": "combined", "qualified": False},
            rows,
        )
        self.assertEqual(trades["v7"], [])
        self.assertIsNone(report["completed"]["v7"]["beat_rate"])
        self.assertEqual(report["costs"][0]["v7"]["total_return"], 0)
