"""V5 CSV input, filing timeline and metadata regressions."""

import io
import unittest

import numpy as np
import pandas as pd

from v5.data import read_panel


class DataTests(unittest.TestCase):
    def setUp(self):
        self.days = pd.bdate_range("2020-01-01", periods=520)
        spy = pd.DataFrame(
            {
                "date": self.days,
                "ticker": "SPY",
                "open": 100,
                "close": 101,
                "high": 102,
                "low": 97,
                "sector": "Benchmark",
                "added": "",
                "volume": 10,
            }
        )
        stocks = spy.assign(ticker="NA", sector="Energy", added=self.days[300].date())
        self.prices = pd.concat([stocks, spy], ignore_index=True)
        self.facts = pd.DataFrame(
            {
                "ticker": "NA",
                "period": self.days[[283, 283, 364, 283]],
                "filed": self.days[[309, 340, 382, 389]],
                "roa": [0.11, 0.14, 0.16, 0.07],
                "growth": [0.3, np.nan, 0.6, 0.8],
                "margin": 0.1,
                "leverage": 0.5,
            }
        )

    def read(self, prices=None, facts=None):
        bars = self.prices if prices is None else prices
        filings = self.facts if facts is None else facts
        return read_panel(
            io.StringIO(bars.to_csv(index=False)),
            io.StringIO(filings.to_csv(index=False)),
        )

    def test_literal_ticker_and_eligibility(self):
        prices, panel = self.read()
        self.assertEqual(list(panel.names), ["NA"])
        self.assertEqual(prices.ticker.iloc[0], "NA")
        self.assertTrue(np.issubdtype(panel.close.dtype, np.floating))
        self.assertFalse(panel.eligible[299, 0])
        self.assertTrue(panel.eligible[300, 0])

    def test_amendment_applies_after_filing_without_reverting_period(self):
        _, initial = self.read(facts=self.facts.iloc[:1])
        _, panel = self.read(facts=self.facts.iloc[::-1])
        np.testing.assert_allclose(initial.accounts[:341], panel.accounts[:341])
        roa = panel.reports["roa"][:, 0]
        self.assertTrue(np.isnan(roa[309]))
        self.assertEqual(roa[340], 0.11)
        self.assertEqual(roa[341], 0.14)
        self.assertTrue(np.isnan(panel.reports["growth"][341, 0]))
        self.assertEqual(roa[390], 0.16)
        self.assertTrue(np.isnan(roa[-1]))

    def test_adjusted_price_precision(self):
        # These adjacent prices reverse order under pandas' fast CSV parser.
        fields = ["open", "high", "low", "close"]
        prices = self.prices.astype({key: float for key in fields})
        near_low, near_high = 211.4731750488281, 211.47317504882812
        prices.loc[500, fields] = [near_low, near_high, near_low, near_high]
        before, _ = self.read()
        bars, panel = self.read(prices=prices)
        self.assertEqual(bars.at[500, "open"], near_low)
        self.assertEqual(panel.close[500, 0], near_high)
        self.assertTrue((bars.high >= bars.open).all())
        self.assertTrue((bars.low <= bars.close).all())
        pd.testing.assert_frame_equal(bars.drop(500), before.drop(500))

    def test_adjusted_low_below_close_by_one_float(self):
        fields = ["open", "high", "low", "close"]
        prices = self.prices.astype({key: float for key in fields})
        prices.loc[500, fields] = [
            3.970158446230534,
            3.995325829406411,
            3.8569052219390865,
            3.856905221939087,
        ]
        bars, _ = self.read(prices=prices)
        self.assertLessEqual(bars.at[500, "low"], bars.at[500, "close"])
        self.assertEqual(bars.at[500, "close"], 3.856905221939087)

    def test_real_violation_names_stock_and_date(self):
        prices = self.prices.copy()
        prices.loc[500, "high"] = 99
        with self.assertRaisesRegex(
            ValueError, f"Invalid OHLC range for NA on {self.days[500].date()}"
        ):
            self.read(prices=prices)

    def test_bad_bars_and_metadata(self):
        for key, value, error in [
            ("close", np.inf, "close"),
            ("open", 0, "open"),
            ("low", 101, "OHLC"),
            ("volume", -1, "volume"),
            ("added", "2020-01-01", "added"),
            ("sector", "New", "sector"),
            ("date", "2020-01-01 11:00:00", "date"),
            ("ticker", "", "ticker"),
        ]:
            with self.subTest(key=key):
                bars = self.prices.copy()
                bars[key] = bars[key].astype(object)
                bars.loc[500, key] = value
                with self.assertRaisesRegex(ValueError, error):
                    self.read(prices=bars)
        with self.assertRaisesRegex(ValueError, "volume"):
            self.read(prices=self.prices.drop(columns="volume"))
        with self.assertRaisesRegex(ValueError, "added"):
            self.read(prices=self.prices.assign(added=""))
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            self.read(prices=pd.concat([self.prices, self.prices.iloc[:1]]))

    def test_invalid_and_unmatched_filings(self):
        for facts, error in [
            (self.facts.assign(roa=np.inf), "roa"),
            (self.facts.assign(growth="bad"), "growth"),
            (self.facts.assign(ticker="A"), "matching"),
            (self.facts.assign(period="2028-01-01"), "timeline"),
            (self.facts.assign(filed=""), "filed"),
            (pd.concat([self.facts, self.facts.iloc[:1]]), "same-day"),
        ]:
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, error):
                self.read(facts=facts)
