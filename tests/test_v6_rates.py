"""Check that Treasury observations respect SPY sessions and publication lags."""

import unittest
from datetime import date
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import pandas as pd

from v6.rates import BUNDLED, collect, rates


class RateTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "rates.csv"

    def snapshot(self, *rows):
        self.path.write_text("observed,two_year,ten_year\n" + "\n".join(rows))

    def test_strictly_prior_weekend_and_staleness(self):
        self.snapshot("2025-01-03,4.1,4.8", "2025-01-02,4.0,4.7")
        dates = pd.bdate_range("2025-01-02", "2025-01-13")
        data = rates(dates, self.path)
        self.assertEqual(data.at["2025-01-03", "two_year"], 4.0)
        self.assertEqual(data.at["2025-01-06", "observed"], pd.Timestamp("2025-01-03"))
        self.assertEqual(data.at["2025-01-10", "ten_year"], 4.8)
        self.assertTrue(data.iloc[[0, -1], :3].isna().all().all())
        self.assertFalse(data.tightening.any())

    def test_new_york_dates_and_original_index(self):
        self.snapshot("2024-07-01,3.1,3.5", "2024-07-02,3.4,3.6")
        # First timestamp is still July 2 in New York.
        dates = pd.DatetimeIndex(["2024-07-03 03:30", "2024-07-03 04:30"], tz="UTC")
        data = rates(dates, self.path)
        pd.testing.assert_index_equal(data.index, dates)
        self.assertEqual(data.two_year.tolist(), [3.1, 3.4])

    def test_63_spy_sessions_50_basis_points_and_prefix_invariance(self):
        dates = pd.bdate_range("2024-01-02", periods=66)
        rows = ["2023-12-29,3.6,4.5", "2024-01-02,3.6,4.5"]
        rows += [
            f"{dates[i]:%Y-%m-%d},{value},5"
            for i, value in [(61, 4.50), (62, 4.10), (63, 4.09)]
        ]
        self.snapshot(*rows)
        data = rates(dates, self.path)
        self.assertFalse(data.tightening.iloc[:63].any())
        # 4.10 - 3.60 rounds just below 0.50 in binary. 4.09 - 3.60 misses.
        self.assertEqual(data.tightening.iloc[63:].tolist(), [True, False, False])
        self.snapshot(*rows, f"{dates[64]:%Y-%m-%d},7.0,6.0")
        changed = rates(dates, self.path)
        pd.testing.assert_frame_equal(data.iloc[:-1], changed.iloc[:-1])
        self.assertTrue(changed.tightening.iloc[-1])

    def test_bad_inputs(self):
        row = "2025-01-02,3,4"
        for bad in (row, "2025-02-30,1,2", "2025-01-03,inf,2", "2025-01-03,1,"):
            self.snapshot(row, bad)
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                rates(pd.bdate_range("2025-01-02", periods=3), self.path)
        self.snapshot(row)
        for second in ("2025-01-01", "2025-01-02", None):
            with self.subTest(second=second), self.assertRaises(ValueError):
                rates(pd.DatetimeIndex(["2025-01-02", second]), self.path)

    @patch("v6.rates.urlopen", side_effect=AssertionError("network access"))
    def test_offline_bundle(self, _):
        self.assertTrue(BUNDLED.is_file())
        dates = pd.DatetimeIndex(["2015-12-31", "2016-01-04", "2026-12-11"])
        data = rates(dates)
        self.assertTrue(data.iloc[:2, :3].isna().all().all())
        self.assertEqual(data.observed.iloc[-1], pd.Timestamp("2026-12-10"))
        self.assertEqual(data.two_year.iloc[-1], 4.78)
        self.assertEqual(data.ten_year.iloc[-1], 4.93)

    @patch("v6.rates.urlopen")
    def test_collect_filters_sorts_and_preserves_existing_files(self, fetch):
        fetch.return_value = BytesIO(
            b"Date,10 Yr,2 Yr\n01/06/2016,2,1\n01/05/2016,2.2,1.1\n01/04/2016,2.1,1\n"
        )
        end = date(2016, 1, 5)
        collect(end, self.path)
        self.assertEqual(
            self.path.read_text().splitlines(),
            [
                "observed,two_year,ten_year",
                "2016-01-04,1.00,2.10",
                "2016-01-05,1.10,2.20",
            ],
        )
        with self.assertRaises(FileExistsError):
            collect(end, self.path)
        fetch.assert_called_once()

    @patch("v6.rates.urlopen")
    def test_wrong_year_or_stale_download_cannot_create_output(self, fetch):
        for value in ("01/04/2015", "01/04/2016"):
            fetch.return_value = BytesIO(f"Date,2 Yr,10 Yr\n{value},2,3\n".encode())
            with self.subTest(value=value), self.assertRaises(ValueError):
                collect(date(2016, 2, 1), self.path)
            self.assertFalse(self.path.exists())
