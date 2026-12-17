"""Timing and benchmark checks for the 40-session return forecasts."""

import unittest
from dataclasses import replace
from types import SimpleNamespace

import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits

from tests.test_v6_strategy import history
from v4.signals import prepare, train
from v5.models import BPS, H
from v7.forecast import forecast, relative_labels


class ForecastTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.prices, cls.files = history("2022-11-30")
        cls.panel = prepare(cls.prices, cls.files)

    def test_same_entry_open_exit_close_and_fees(self):
        days = pd.bdate_range("2021-01-04", periods=H + 2)
        opening = np.full((len(days), 3), 95.0)
        close = np.full_like(opening, 90.0)
        opening[1] = [50.0, 80.0, np.nan]
        close[H] = [55.0, 88.0, 120.0]
        panel = SimpleNamespace(dates=days, opening=opening, close=close)
        spy = pd.DataFrame(
            {"date": days, "ticker": "SPY", "open": 100.0, "close": 101.0}
        )
        spy.loc[1, "open"] = 200.0
        spy.loc[H, "close"] = 230.0
        spread = relative_labels(panel, spy.iloc[::-1])
        fee = BPS / 10000
        np.testing.assert_allclose(spread[0, :2], -0.05 * (1 - fee) / (1 + fee))
        self.assertTrue(np.isnan(spread[0, 2]))
        self.assertTrue(np.isnan(spread[-H:]).all())

    def test_absolute_controls_match_and_future_rows_do_not_change_forecasts(self):
        cutoff = self.panel.dates[-50]
        short = self.prices.loc[self.prices.date <= cutoff]
        earlier = prepare(short, self.files.loc[self.files.filed <= cutoff])
        with threadpool_limits(limits=1):
            baseline = train(earlier, H, BPS, True)
            initial = forecast(earlier, short)
            extended = forecast(self.panel, self.prices)
        np.testing.assert_equal(initial.net, baseline[0])
        np.testing.assert_equal(initial.win, baseline[1])
        for name in ("net", "win", "excess", "beat"):
            values = getattr(initial, name)
            self.assertEqual(values.shape, earlier.close.shape)
            np.testing.assert_allclose(
                values, getattr(extended, name)[: len(values)], atol=1e-12
            )
            self.assertTrue(np.isfinite(values[-H:]).all())

    def test_conservative_probability_counts_mature_signal_dates_only(self):
        # Every stock beats a flat benchmark. One day of 20 stocks counts once.
        prices = self.prices.copy()
        prices["open"] = 100.0
        prices["close"] = np.where(prices.ticker == "SPY", 100.0, 110.0)
        panel = prepare(prices, self.files)
        with threadpool_limits(limits=1):
            pred = forecast(panel, prices)
        first = np.flatnonzero(panel.eligible[:, 0])[0]
        # The shared ridge solver needs 1,000 matured observations.
        ready = first + 1000 // len(panel.names) - 1 + H
        self.assertTrue(np.isnan(pred.beat[:ready]).all())
        self.assertTrue(np.isnan(pred.excess[:ready]).all())
        fee = BPS / 10000
        np.testing.assert_allclose(
            pred.excess[ready], 0.10 * (1 - fee) / (1 + fee), atol=1e-8
        )
        np.testing.assert_allclose(
            pred.beat[ready], 0.5 + 0.5 * 50 / (50 + H), atol=1e-8
        )
        self.assertGreater(pred.beat[-1, 0], pred.beat[ready, 0])
        self.assertLess(pred.beat[-1, 0], 1)

    def test_missing_eligibility_or_financials_does_not_produce_a_relative_pick(self):
        p = self.panel
        eligible = p.eligible.copy()
        eligible[-1, 0] = False
        growth = p.reports["growth"].copy()
        growth[-1, 1] = np.nan
        missing = replace(p, eligible=eligible, reports={**p.reports, "growth": growth})
        with threadpool_limits(limits=1):
            result = forecast(missing, self.prices)
        for values in (result.beat, result.excess):
            self.assertTrue(np.isnan(values[-1, :2]).all())
            self.assertTrue(np.isfinite(values[-1, 2:]).all())

    def test_missing_duplicate_or_bad_spy_prices_are_rejected(self):
        spy = self.prices.loc[self.prices.ticker == "SPY"]
        for frame in (
            spy.iloc[1:],
            pd.concat([spy, spy.iloc[:1]]),
            spy.assign(open=0),
            spy.assign(close=np.nan),
        ):
            with self.assertRaisesRegex(ValueError, "SPY"):
                relative_labels(self.panel, frame)
