"""Optional ETF data must be calendar-aligned and causal."""

import io
import unittest
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import pandas as pd

from v5.context import CONTEXT_FEATURES, TICKERS, collect_context, context_features


class ContextTests(unittest.TestCase):
    def setUp(self):
        self.days = pd.bdate_range("2020-01-02", periods=200)
        rng = np.random.default_rng(777)
        spy = 100 * np.exp(rng.normal(0, 0.01, len(self.days)).cumsum())
        self.prices = pd.DataFrame({"date": self.days, "ticker": "SPY", "close": spy})
        self.quotes = pd.concat(
            [
                self.prices.assign(
                    ticker=ticker,
                    close=spy
                    * np.exp(rng.normal(0.001, 0.01, len(self.days)).cumsum()),
                )
                for ticker in TICKERS
            ],
            ignore_index=True,
        )
        qqq = self.quotes.loc[self.quotes.ticker == "QQQ", "close"].to_numpy()
        self.panel = SimpleNamespace(
            dates=self.days,
            close=np.column_stack([qqq, spy**2 / qqq]),
            factors={"price": np.tile([0.3, -0.3], (len(self.days), 1))},
        )

    def read(self, quotes):
        return context_features(
            self.panel, self.prices, io.StringIO(quotes.to_csv(index=False))
        )

    def test_exposure_and_causality(self):
        baseline = self.read(self.quotes)
        self.assertEqual(baseline.shape, (200, 2, len(CONTEXT_FEATURES)))
        self.assertEqual(baseline.dtype, np.float32)
        self.assertTrue(np.isfinite(baseline).all())
        self.assertTrue((baseline[:126] == 0).all())
        self.assertGreater(abs(baseline[-1, 0, 0]), 0.001)
        np.testing.assert_allclose(baseline[:, 0], -baseline[:, 1], atol=1e-5)
        altered = self.quotes.sample(frac=1, random_state=4)
        altered.loc[altered.date >= self.days[160], "close"] *= 2
        self.panel.close[160:] *= 3
        after = self.read(altered)
        np.testing.assert_array_equal(baseline[:160], after[:160])
        self.assertFalse(np.array_equal(baseline[160:], after[160:]))

    def test_strict_calendar(self):
        for bad in (
            self.quotes.drop(index=80),
            self.quotes.loc[self.quotes.ticker != "QQQ"],
            self.quotes.assign(
                close=self.quotes.close.mask(self.quotes.index == 80, np.inf)
            ),
            self.quotes.assign(
                close=self.quotes.close.mask(self.quotes.index == 80, 0)
            ),
        ):
            with self.assertRaisesRegex(ValueError, "QQQ"):
                self.read(bad)
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            self.read(pd.concat([self.quotes, self.quotes.iloc[:1]]))
        self.prices = self.prices.iloc[1:]
        with self.assertRaisesRegex(ValueError, "SPY"):
            self.read(self.quotes)

    @patch("v5.context.download")
    def test_snapshot_publication(self, download):
        start, end = date(2020, 1, 2), date(2020, 12, 1)
        with TemporaryDirectory() as tmp:
            output = Path(tmp) / "context.csv"
            download.side_effect = [self.quotes.iloc[:200], OSError("offline")]
            with self.assertRaises(OSError):
                collect_context(output, start, end)
            self.assertFalse(output.exists())
            download.side_effect = lambda name, a, b: self.quotes.loc[
                self.quotes.ticker == name
            ]
            self.assertEqual(collect_context(output, start, end), output)
            self.assertEqual(set(pd.read_csv(output).ticker), set(TICKERS))
            with self.assertRaises(FileExistsError):
                collect_context(output, start, end)
            self.assertEqual(download.call_count, 2 + len(TICKERS))
