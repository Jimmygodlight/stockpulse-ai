"""Offline tests for the US research universe."""

import io
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError

import pandas as pd

from v3 import universe


def sample(ticker, start, end):
    days = [date(2020, 1, 2), date(2020, 1, 3)]
    if ticker == "BRK-B":
        days = days[1:]
    return pd.DataFrame(
        [[d, ticker, 1.0, 2.0, 0.9, 1.5, 123] for d in days],
        columns=universe.COLUMNS,
    )


class UniverseTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.cache = Path(folder.name)
        self.output = self.cache / "us.csv"
        self.snapshot = self.cache / "constituents.csv"
        self.snapshot.write_text(
            "Symbol,Security,GICS Sector,CIK\n"
            "MSFT,Microsoft,Information Technology,1\n"
            "BRK.B,Berkshire,Financials,2\n"
            "AAPL,Apple,Information Technology,3\n"
            "V,Visa,Financials,4\n"
        )
        self.args = [self.cache, self.output, date(2020, 1, 1), date(2020, 1, 4)]

    def test_round_robin_and_symbol_conversion(self):
        self.assertEqual(
            [symbol for symbol, _ in universe.members(self.cache)],
            ["BRK-B", "AAPL", "V", "MSFT"],
        )

    def test_download_reuses_cache_preserves_listing_and_includes_benchmark(self):
        with (
            patch("v3.universe.download", side_effect=sample) as provider,
            patch("v3.universe.time.sleep"),
            redirect_stdout(io.StringIO()),
        ):
            universe.collect(*self.args, limit=2)
            first = self.output.read_bytes()
            universe.collect(*self.args, limit=2)
            self.assertEqual(first, self.output.read_bytes())
            self.assertEqual(provider.call_count, 3)
        data = pd.read_csv(self.output)
        self.assertEqual(data.groupby("ticker").size().to_dict(), {"SPY": 2, "BRK-B": 1, "AAPL": 2})
        self.assertEqual(data[data.ticker == "SPY"].sector.unique().tolist(), ["Benchmark"])

    def test_failed_equity_reported_and_excluded(self):
        def fail_one(ticker, start, end):
            if ticker == "AAPL":
                raise ValueError("Unavailable")
            return sample(ticker, start, end)

        with (
            patch("v3.universe.download", side_effect=fail_one),
            patch("v3.universe.time.sleep"),
            redirect_stdout(io.StringIO()),
            redirect_stderr(io.StringIO()) as err,
        ):
            universe.collect(*self.args)
        self.assertIn("Missing 1 equities (AAPL)", err.getvalue())
        self.assertNotIn("AAPL", pd.read_csv(self.output).ticker.values)

    def test_rate_limit_stops_requests_and_protects_prior_snapshot(self):
        self.output.write_text("prior")
        with (
            patch(
                "v3.universe.download",
                side_effect=[sample("SPY", None, None), HTTPError("", 429, "Slow down", {}, None)],
            ) as provider,
            patch("v3.universe.time.sleep"),
            redirect_stdout(io.StringIO()),
        ):
            with self.assertRaises(RuntimeError):
                universe.collect(*self.args)
        self.assertEqual(provider.call_count, 2)
        self.assertEqual(self.output.read_text(), "prior")

    def test_rejects_unsafe_symbols(self):
        self.snapshot.write_text("Symbol,GICS Sector\n../escape,Financials\n")
        with self.assertRaises(ValueError):
            universe.members(self.cache)
