"""Regression tests for liquidity, intraday and SEC change factors."""

import unittest
from types import SimpleNamespace

import numpy as np
import pandas as pd

from v4.signals import asof_reports
from v5.factors import FACTOR_FEATURES, factor_features


class FactorsTest(unittest.TestCase):
    def setUp(self):
        self.dates = pd.bdate_range("2023-01-01", "2024-03-15")
        self.names = np.array(["A", "B", "C"])
        trend = np.arange(len(self.dates), dtype=float)
        self.close = np.column_stack((500 + trend, 500 - trend, 500 + trend))
        self.prices = pd.DataFrame(
            {
                "date": np.repeat(self.dates, 3),
                "ticker": np.tile(self.names, len(self.dates)),
                "volume": 100,
                "low": (self.close - [15, 1, 1]).ravel(),
                "high": (self.close + [1, 2, 1]).ravel(),
            }
        )
        self.prices.loc[
            (self.prices.date >= self.dates[-5]) & self.prices.ticker.eq("A"), "volume"
        ] = 200
        self.filings = pd.DataFrame(
            [
                (ticker, filed, period, 0.3, g, m, 0.1)
                for ticker in self.names
                for filed, period, g, m in [
                    ("2023-01-20", "2022-12-31", 0.2, 0.3),
                    ("2023-10-19", "2023-09-30", 0.1, 0.1),
                    (
                        "2024-01-22",
                        "2023-12-31",
                        0.3 if ticker == "A" else 0.1,
                        0.4 if ticker == "A" else 0.3,
                    ),
                    ("2024-02-06", "2023-12-31", 0.01, 0.1),
                ]
            ],
            columns=[
                "ticker",
                "filed",
                "period",
                "roa",
                "growth",
                "margin",
                "leverage",
            ],
        )

    def cube(self, end=None):
        dates = self.dates[:end]
        close = self.close[:end]
        eligible = np.ones_like(close, dtype=bool)
        eligible[:, 2] = False
        panel = SimpleNamespace(
            dates=dates,
            close=close,
            names=self.names,
            eligible=eligible,
            reports=asof_reports(self.filings, dates, self.names),
        )
        return factor_features(panel, self.prices[self.prices.date <= dates[-1]])

    def test_eligible_volume_and_intraday_features(self):
        values = self.cube()
        self.assertEqual(values.dtype, np.float32)
        self.assertEqual(values.shape, (*self.close.shape, len(FACTOR_FEATURES)))
        self.assertTrue(np.isfinite(values).all())
        np.testing.assert_array_equal(values[:, 2, :], 0)
        np.testing.assert_array_equal(values[-1, 0, :4], 0.5)
        np.testing.assert_array_equal(values[-1, 1, :4], -0.5)
        np.testing.assert_array_equal(values[:64, :, 0], 0)
        self.prices = self.prices.drop(columns=["high", "low"])
        reduced = self.cube()
        np.testing.assert_array_equal(reduced[:, :, 2:4], 0)
        np.testing.assert_array_equal(reduced[:, :, :2], values[:, :, :2])

    def test_prior_filing_and_amendment(self):
        self.filings = self.filings.loc[
            ~((self.filings.ticker == "B") & (self.filings.filed == "2024-02-06"))
        ]
        values = self.cube()

        def on(day):
            return values[self.dates.get_loc(day), 0, 4:]

        np.testing.assert_array_equal(on("2024-01-22"), 0)
        np.testing.assert_array_equal(on("2024-01-23"), [0.5, 0.5, 0])
        np.testing.assert_array_equal(on("2024-02-06"), [0.5, 0.5, 0])
        np.testing.assert_array_equal(on("2024-02-07"), [-0.5, -0.5, 0.5])
        self.filings = self.filings.loc[self.filings.ticker == "A"]
        np.testing.assert_array_equal(self.cube(), 0)

    def test_prefix_invariance(self):
        stop = self.dates.get_loc("2024-02-05")
        full = self.cube()
        self.filings = self.filings.loc[self.filings.filed < "2024-02-05"]
        self.prices = self.prices.sample(frac=1, random_state=9)
        np.testing.assert_array_equal(self.cube(stop), full[:stop])


if __name__ == "__main__":
    unittest.main()
