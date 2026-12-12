import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import pandas as pd

from v3.__main__ import choose, forecast_log, stress_test
from v3.model import inputs, net_label, picks, predict
from v3.portfolio import simulate


def bars(n=6):
    dates = pd.bdate_range("2021-01-04", periods=n)
    return pd.DataFrame(
        [dict(date=d, ticker=t, open=100.0, close=100.0) for d in dates for t in ("SPY", "X")]
    )


class PaperTrading(unittest.TestCase):
    def setUp(self):
        self.market = bars()
        self.days = self.market.date.unique()
        self.order = pd.DataFrame({"date": [self.days[0]], "ticker": ["X"]})

    def change(self, i, at, price):
        self.market.loc[(self.market.date == self.days[i]) & (self.market.ticker == "X"), at] = (
            price
        )

    def test_fees_and_timing(self):
        self.change(1, "open", 50.0)
        self.change(1, "close", 60.0)
        self.change(2, "open", 90.0)
        for h, factor in [(1, 1.2), (0, 1.5), (2, 2.0)]:
            result = simulate(self.order, self.market, h, bps=10)
            trade = result["trades"][0]
            self.assertAlmostEqual(trade["net_return"], factor * 0.999 / 1.001 - 1)
            self.assertAlmostEqual(trade["cost"], 10000 / max(1, h))
            x = self.market[self.market.ticker == "X"]
            self.assertAlmostEqual(
                net_label(x.close.values, x.open.values, h, 10)[0], trade["net_return"]
            )

    def test_stress_matched_cash_and_costs(self):
        checks = stress_test(self.order.assign(weight=0.25), self.market, 1, 5)
        self.assertEqual(checks[0]["total_return"], 0.0)
        for a, b in zip(checks, checks[1:]):
            self.assertGreater(a["total_return"], b["total_return"])
            self.assertEqual(b["same_weights_spy"], b["total_return"])
            self.assertLess(b["spy_return"], b["total_return"])

    def test_halt_and_weights(self):
        self.change(1, "close", 50)
        orders = pd.DataFrame({"date": self.days, "ticker": "X", "weight": 0.5})
        result = simulate(orders, self.market, 1, bps=0)
        self.assertTrue(result["metrics"]["halted"])
        self.assertEqual(result["metrics"]["trades"], 1)
        self.assertEqual(result["curve"][-1]["value"], 7500)
        with self.assertRaises(ValueError):
            simulate(orders.assign(weight=1.2), self.market, 1)

    def test_mark_and_missing_bar(self):
        self.change(1, "close", 80.0)
        replay = simulate(self.order, self.market, 2, bps=0)
        self.assertEqual(replay["curve"][1]["value"], 9000)
        self.assertEqual(replay["curve"][-1]["value"], 10000)
        self.change(2, "close", np.nan)
        with self.assertRaisesRegex(ValueError, "Missing held"):
            simulate(self.order, self.market, 2)

    def test_forward_snapshot(self):
        choice = dict(
            id="ensemble-2-daily", horizon=2, rankings=[dict(ticker="X", weight=0.4, picked=True)]
        )
        with TemporaryDirectory() as d:
            first = forecast_log(Path(d), choice, self.market.iloc[:2], 5)
            self.assertEqual(first["pending"], 1)
            choice["rankings"] = []
            forecast_log(Path(d), choice, self.market.iloc[:2], 5)
            final = forecast_log(Path(d), choice, self.market, 5)
            self.assertEqual(final["completed"], 1)
            self.assertEqual(final["trades"][0]["cost"], 2000)

    def test_selection_ignores_test(self):
        v = dict(sharpe=0.4, total_return=0.08, halted=False, trades=135)
        choices = [
            dict(id="a", validation=v, metrics={"sharpe": -1}),
            dict(id="b", validation=dict(v, halted=True, sharpe=3), metrics={"sharpe": 9}),
        ]
        self.assertEqual(choose(choices), "a")
        self.assertIsNone(choose(choices[1:]))

    def test_future_prices_have_no_effect(self):
        rng = np.random.default_rng(7)
        days = pd.bdate_range("2019-01-01", periods=500)
        rows = []
        for symbol in ["SPY", "A", "B", "C", "D", "E", "F", "G"]:
            c = 50 * np.exp(rng.normal(0, 0.015, len(days)).cumsum())
            rows.append(
                pd.DataFrame(
                    dict(
                        ticker=symbol,
                        date=days,
                        open=c * 0.995,
                        close=c,
                        high=c * 1.01,
                        low=c * 0.98,
                        volume=1e6,
                        added="2018-01-01",
                    )
                )
            )
        raw = pd.concat(rows, ignore_index=True)
        raw.loc[raw.ticker == "G", "added"] = "2025-01-01"
        panel = inputs(raw)
        raw.loc[raw.date > days[400], ["open", "close", "high", "low"]] *= 1.2
        for h in (0, 1, 20):
            f = predict(panel, h, 5)
            changed = predict(inputs(raw), h, 5)
            self.assertTrue(np.isfinite(f["score"][400, 0]))
            np.testing.assert_allclose(f["score"][:401], changed["score"][:401], equal_nan=True)
            selected = picks(panel, f, "daily", days[390])
            self.assertEqual(selected.groupby("date").size().max(), 3)
            self.assertNotIn("G", selected.ticker.values)
            self.assertTrue(
                picks(panel, dict(f, probability=f["probability"] * 0), "rare", days[390]).empty
            )
