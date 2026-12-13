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
