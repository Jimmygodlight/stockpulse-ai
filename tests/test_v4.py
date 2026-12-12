"""Offline checks for the filing clock, model fitting and target accounting."""

import unittest

import numpy as np
import pandas as pd

from v4.__main__ import evaluate, select
from v4.signals import asof_reports, orders, prepare, train


def reports():
    return pd.DataFrame(
        [
            dict(
                ticker="A",
                period="2020-12-31",
                filed="2021-02-08",
                roa=0.11,
                margin=0.1,
                leverage=0.6,
                growth=0.3,
            ),
            dict(
                ticker="A",
                period="2020-12-31",
                filed="2021-02-10",
                roa=0.12,
                margin=0.1,
                leverage=0.6,
                growth=np.nan,
            ),
        ]
    )


class SignalTests(unittest.TestCase):
    def test_lag_expiry_and_missing(self):
        days = pd.to_datetime(
            ["2021-02-08", "2021-02-09", "2021-02-10", "2021-02-11", "2021-09-10"]
        )
        matrix = asof_reports(reports(), days, ["A", "B"])
        np.testing.assert_allclose(
            matrix["roa"][:, 0], [np.nan, 0.11, 0.11, 0.12, np.nan], equal_nan=True
        )
        self.assertTrue(np.isnan(matrix["growth"][3, 0]))
        self.assertTrue(np.isnan(matrix["roa"][:, 1]).all())

    def test_threshold_and_outcomes(self):
        days = pd.bdate_range("2020-01-01", periods=5)
        prices = pd.concat(
            [pd.DataFrame(dict(date=days, open=100.0, close=101.0, ticker=t)) for t in ["A", "SPY"]]
        )
        picks = pd.DataFrame(
            dict(date=days, ticker="A", probability=[0.53, 0.55, 0.56, 0.60, 0.98], weight=0.3)
        )
        run = evaluate(picks, prices, 1, 5)
        self.assertAlmostEqual(run["threshold"], 0.588)
        fixed = evaluate(picks, prices, 1, 5, 0.61)
        self.assertIsNone(fixed["metrics"]["exceptional_rate"])
        self.assertEqual(fixed["metrics"]["exceptional_count"], 0)
        self.assertEqual(run["metrics"]["exceptional_count"], 1)
        self.assertEqual(run["metrics"]["win_rate"], 1.0)

    def test_selection(self):
        valid = dict(trades=450, total_return=0.56, sharpe=0.8, drawdown=-0.17, halted=False)
        a = dict(id="a", validation=valid, metrics=dict(total_return=-1))
        b = dict(
            id="b",
            validation=dict(valid, drawdown=-0.21, total_return=2),
            metrics=dict(total_return=9),
        )
        self.assertEqual(select([a, b]), "a")
        with self.assertRaises(ValueError):
            select([b])

    def test_later_prices_and_accounts_do_not_change_past(self):
        rng = np.random.default_rng(99)
        days = pd.bdate_range("2019-01-01", periods=610)
        cutoff = days[550]
        symbols = list("ABCDEFGHI")
        frames = []
        for i, t in enumerate(symbols + ["SPY"]):
            c = 50 * np.exp(rng.normal(0.002, 0.013, len(days)).cumsum())
            frames.append(
                pd.DataFrame(
                    dict(
                        date=days,
                        ticker=t,
                        added="2018-01-01",
                        sector=str(i % 4),
                        close=c,
                        open=c * 0.998,
                        volume=2e6,
                    )
                )
            )
        raw = pd.concat(frames, ignore_index=True)
        facts = pd.concat([reports().assign(ticker=t) for t in symbols], ignore_index=True)
        panel = prepare(raw, facts)
        changed = raw.copy()
        changed.loc[changed.date > cutoff, "close"] *= 2
        amendment = facts.iloc[:1].assign(filed=str(cutoff.date()), growth=9.0, roa=-1)
        other = prepare(changed, pd.concat([facts, amendment], ignore_index=True))
        before = train(panel, 10, 5, True)
        after = train(other, 10, 5, True)
        self.assertTrue(np.isfinite(before[1][550]).all())
        np.testing.assert_allclose(before[1][:551], after[1][:551], equal_nan=True)
        np.testing.assert_allclose(before[0][:551], after[0][:551], equal_nan=True)
        fake = (np.ones_like(before[0]), np.ones_like(before[1]))
        chosen = orders(panel, 20, "price", fake, days[500])
        self.assertTrue(len(chosen) > 0)
        self.assertTrue(chosen.groupby("date").size().max() <= 3)
        self.assertTrue((chosen.groupby("date").weight.sum() <= 1.000001).all())
        self.assertTrue(chosen.groupby("ticker").date.diff().dt.days.min() >= 5)


class PortfolioSensitivityTests(unittest.TestCase):
    def test_cash_replacement_has_separate_costs_and_outcomes(self):
        from v3.portfolio import simulate

        days = pd.bdate_range("2023-01-03", periods=4)
        stocks = pd.DataFrame(dict(date=days, open=100.0, close=100.0, ticker="A"))
        index = stocks.assign(ticker="SPY", close=110.0)
        prices = pd.concat([stocks, index])
        picks = pd.DataFrame(dict(date=days[:1], ticker="A", weight=0.4))
        alt = simulate(picks, prices, 1, bps=10, invest_residual=True)
        self.assertEqual([t["ticker"] for t in alt["trades"]], ["A", "SPY"])
        self.assertAlmostEqual(alt["metrics"]["total_return"], 1.06 * 0.999 / 1.001 - 1)
        self.assertEqual(alt["metrics"]["win_rate"], 0.5)
        main = simulate(picks, prices, 1, bps=10)
        self.assertEqual(main["metrics"]["win_rate"], 0.0)
        self.assertEqual(main["trades"][0], alt["trades"][0])

    def test_final_session_liquidation(self):
        from v3.portfolio import simulate

        days = pd.bdate_range("2023-01-03", periods=6)
        prices = pd.concat(
            [pd.DataFrame(dict(date=days, open=100.0, close=101.0, ticker=t)) for t in ["SPY", "A"]]
        )
        picks = pd.DataFrame(dict(date=days, ticker="A"))
        self.assertEqual(simulate(picks, prices, 3)["metrics"]["trades"], 3)
        terminal = simulate(picks, prices, 3, liquidate_at_end=True)
        self.assertEqual(terminal["metrics"]["trades"], 5)
        self.assertEqual(terminal["trades"][-1]["exit_date"], str(days[-1].date()))
