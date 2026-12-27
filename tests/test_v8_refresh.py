"""Offline coverage of the daily refresh, including the checked-in data seed."""

import gzip
import json
import os
import unittest
from contextlib import redirect_stdout
from datetime import date, datetime
from hashlib import sha256
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError, URLError

import pandas as pd

from v8 import refresh as job

ROOT = Path(__file__).resolve().parents[1]
ROSTER = ROOT / "v8/roster.csv"


class RefreshTests(unittest.TestCase):
    def test_roster_and_frozen_filings_match_the_research_snapshot(self):
        roster = job._roster(ROSTER)
        self.assertEqual(len(roster), 503)
        self.assertTrue({"SPY", "BRK-B", "BF-B"} <= set(roster))
        self.assertNotIn("HUBB", roster)
        lock = json.loads((ROOT / "evaluation/v6.1/policy.json").read_text())
        source = gzip.decompress((ROSTER.parent / "filings.csv.gz").read_bytes())
        self.assertEqual(sha256(source).hexdigest(), lock["inputs"]["filings"])

    def test_cutoff_holidays_dst_and_special_closures(self):
        for utc, expected in (
            ("2026-12-17T05:30", "2026-12-16"),
            ("2026-12-28T14:29", "2026-12-24"),
            ("2027-03-15T13:29", "2027-03-12"),
            ("2027-03-15T20:15", "2027-03-15"),
        ):
            stamp = datetime.fromisoformat(utc + "+00:00")
            self.assertEqual(str(job._close(stamp)), expected)
        for utc in ("2027-03-15T13:30", "2027-03-15T20:14"):
            with self.assertRaises(ValueError):
                job._close(datetime.fromisoformat(utc + "+00:00"))
        days = job._sessions(date(2026, 12, 16))
        self.assertEqual(len(days), 4265)
        self.assertNotIn("2012-10-30", days)
        self.assertNotIn("2018-12-05", days)


class DailyTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.names = {
            "SPY": ("Benchmark", "", "2026-12-01"),
            "A": ("Tech", "2026-12-01", "2026-12-02"),
        }
        self.days = pd.bdate_range("2026-12-01", "2026-12-17").strftime("%Y-%m-%d")
        self.end = self.days[-2]
        self.patch(
            "v8.refresh._close", side_effect=lambda now: date.fromisoformat(self.end)
        )
        self.patch("v8.refresh._roster", return_value=self.names)
        self.patch(
            "v8.refresh._sessions",
            side_effect=lambda day: self.days[self.days <= str(day)],
        )
        self.patch("v8.refresh.sleep")
        self.patch("v8.refresh._capture")
        self.patch("v8.refresh.download", side_effect=self.bars)
        env = patch.dict(os.environ, {"SEC_USER_AGENT": ""})
        env.start()
        self.addCleanup(env.stop)

    def patch(self, *args, **kwargs):
        job_patch = patch(*args, **kwargs)
        self.addCleanup(job_patch.stop)
        return job_patch.start()

    def bars(self, ticker, start, end):
        idx = self.days[(self.days >= str(start)) & (self.days < str(end))]
        return pd.DataFrame(
            {
                "date": pd.to_datetime(idx).date,
                "ticker": ticker,
                "open": 10.0,
                "high": 12.0,
                "low": 9.0,
                "close": 11.0,
                "volume": 10,
            }
        )

    def run_refresh(self):
        job.refresh(self.root, ROSTER)
        return pd.read_csv(self.root / "us.csv")

    def test_incremental_join_with_overlap_and_full_rebase_on_adjustment(self):
        first = self.run_refresh()
        self.assertEqual(len(first), 2 * (len(self.days) - 1) - 1)
        self.assertEqual(first.date.max(), self.end)
        self.assertEqual(first.loc[first.ticker == "A", "date"].min(), "2026-12-02")
        self.end = self.days[-1]
        job.download.reset_mock()

        def revised(ticker, start, end):
            rows = self.bars(ticker, start, end)
            if ticker == "A":
                rows[["open", "high", "low", "close"]] *= 0.5
            return rows

        job.download.side_effect = revised
        updated = self.run_refresh()
        self.assertEqual(len(updated), len(first) + 2)
        self.assertFalse(updated.duplicated(["ticker", "date"]).any())
        self.assertTrue(updated.loc[updated.ticker == "A", "close"].eq(5.5).all())
        self.assertEqual(job.download.call_count, 3)
        calls = [x.args[1] for x in job.download.call_args_list]
        self.assertGreater(calls[0], date(2026, 12, 1))
        self.assertGreater(calls[1], date(2026, 12, 2))
        self.assertEqual(calls[-1], date(2026, 12, 2))

    def test_rebuild_bad_cached_history_without_trusting_or_patching_bad_prices(self):
        first = self.run_refresh()
        self.end = self.days[-1]
        path = self.root / "us.csv"
        i = first.index[first.ticker == "A"][0]
        invalid = first.copy()
        invalid.loc[i, "high"] = 8
        for damaged in (first.drop(index=i), invalid):
            with self.subTest(rows=len(damaged)):
                damaged.to_csv(path, index=False)
                job.download.reset_mock()
                repaired = self.run_refresh()
                self.assertEqual(len(repaired), len(first) + 2)
                self.assertTrue(repaired.high.eq(12).all())
                spy, stock = job.download.call_args_list
                self.assertGreater(spy.args[1], date(2026, 12, 1))
                self.assertEqual(stock.args[1], date(2026, 12, 2))
        path.write_text("unreadable price cache")
        self.assertEqual(len(self.run_refresh()), len(first) + 2)

    def test_never_replace_newer_cached_prices_with_older_session(self):
        self.run_refresh()
        previous = {p.name: p.read_bytes() for p in self.root.iterdir()}
        self.end = self.days[-3]
        job.download.reset_mock()
        with self.assertRaisesRegex(ValueError, "newer"):
            self.run_refresh()
        job.download.assert_not_called()
        self.assertEqual(
            {p.name: p.read_bytes() for p in self.root.iterdir()}, previous
        )

    def test_missing_corrupt_and_incomplete_rows_leave_previous_snapshot_intact(self):
        self.run_refresh()
        previous = {p.name: p.read_bytes() for p in self.root.iterdir()}
        self.end = self.days[-1]
        for mutate in (
            lambda f: f.iloc[:-1],
            lambda f: f.drop(index=1),
            lambda f: f.assign(high=8),
            lambda f: f.assign(volume=0),
            lambda f: f.assign(close=float("inf")),
            lambda f: f.assign(ticker="MSFT"),
        ):

            def incomplete(ticker, start, end, mutate=mutate):
                rows = self.bars(ticker, start, end)
                return mutate(rows) if ticker == "A" else rows

            job.download.side_effect = incomplete
            with self.assertRaisesRegex(ValueError, "A"):
                self.run_refresh()
            self.assertEqual(
                {p.name: p.read_bytes() for p in self.root.iterdir()}, previous
            )

    def test_missing_provider_bar_retries_and_returns_only_complete_history(self):
        complete = self.bars("SPY", date(2026, 12, 1), date(2026, 12, 17))
        # The provider importer omitted an incomplete historical bar.
        job.download.side_effect = [complete.drop(index=5), complete]
        rows = job._request("SPY", self.days[:-1])
        self.assertEqual(rows.date.tolist(), self.days[:-1].tolist())
        self.assertEqual(job.download.call_count, 2)

    def test_persistent_missing_bar_is_not_filled_or_accepted(self):
        complete = self.bars("SPY", date(2026, 12, 1), date(2026, 12, 17))
        job.download.side_effect = None
        job.download.return_value = complete.drop(index=5)
        with self.assertRaisesRegex(ValueError, "SPY.*missing"):
            job._request("SPY", self.days[:-1])
        self.assertEqual(job.download.call_count, 3)

    def test_duplicate_wrong_symbol_and_unexpected_date_never_retry(self):
        complete = self.bars("SPY", date(2026, 12, 1), date(2026, 12, 17))
        for bad in (
            pd.concat([complete, complete.iloc[:1]], ignore_index=True),
            complete.assign(ticker="QQQ"),
            complete.assign(date=date(2026, 12, 25)),
        ):
            with self.subTest(bad=bad):
                job.download.reset_mock(side_effect=True)
                job.download.return_value = bad
                with self.assertRaisesRegex(ValueError, "SPY"):
                    job._request("SPY", self.days[:-1])
                self.assertEqual(job.download.call_count, 1)

    def test_transient_errors_retry_but_never_publish_expired_snapshots(self):
        original = self.bars("SPY", date(2026, 12, 1), date(2026, 12, 17))
        stock = self.bars("A", date(2026, 12, 2), date(2026, 12, 17))
        job.download.side_effect = [
            TimeoutError(),
            original,
            HTTPError("url", 502, "bad gateway", {}, None),
            stock,
        ]
        job._capture.side_effect = ValueError("deadline passed")
        with self.assertRaisesRegex(ValueError, "deadline passed"):
            self.run_refresh()
        self.assertEqual(job.download.call_count, 4)
        self.assertFalse(list(self.root.iterdir()))

    def test_rate_limit_halts_immediately(self):
        job.download.side_effect = HTTPError("url", 429, "rate limited", {}, None)
        with self.assertRaisesRegex(RuntimeError, "SPY.*429"):
            self.run_refresh()
        self.assertEqual(job.download.call_count, 1)
        self.assertFalse(list(self.root.iterdir()))

    def test_retry_wrapped_transport_failures_once_and_honor_deferrals(self):
        dates = self.days[:-1]
        complete = self.bars("SPY", date(2026, 12, 1), date(2026, 12, 17))
        for failure in (
            URLError(TimeoutError()),
            URLError(ConnectionResetError()),
            HTTPError("url", 408, "timeout", None, None),
            HTTPError("url", 502, "gateway", None, None),
        ):
            with self.subTest(failure=failure):
                job.download.reset_mock()
                job.download.side_effect = [failure, complete]
                self.assertEqual(
                    job._request("SPY", dates).date.tolist(), dates.tolist()
                )
                self.assertEqual(job.download.call_count, 2)
        for failure, calls in (
            (URLError(TimeoutError()), 2),
            (URLError("non-transient"), 1),
            (HTTPError("url", 503, "busy", {"Retry-After": "120"}, None), 1),
        ):
            with self.subTest(failure=failure):
                job.download.reset_mock()
                job.download.side_effect = failure
                with self.assertRaisesRegex(RuntimeError, "SPY"):
                    job._request("SPY", dates)
                self.assertEqual(job.download.call_count, calls)

    def test_recording_warns_at_deadline_then_stops_before_price_downloads(self):
        self.run_refresh()
        previous = {p.name: p.read_bytes() for p in self.root.iterdir()}
        self.names["AMAT"] = ("Tech", "2026-12-01", "2026-12-02")
        with (
            patch("v8.refresh._prices") as prices,
            patch.dict(os.environ, {"GITHUB_ACTIONS": "true"}),
            redirect_stdout(StringIO()) as logs,
        ):
            self.end = "2027-03-11"
            prices.side_effect = RuntimeError("reached prices")
            with self.assertRaisesRegex(RuntimeError, "reached prices"):
                job.refresh(self.root, ROSTER, record=True)
            self.assertIn("::warning::", logs.getvalue())
            self.assertIn("2027-03-11", logs.getvalue())
            self.end = "2027-03-12"
            prices.reset_mock()
            with self.assertRaisesRegex(ValueError, "SEC_USER_AGENT"):
                job.refresh(self.root, ROSTER, record=True)
            prices.assert_not_called()
            self.assertEqual(
                {p.name: p.read_bytes() for p in self.root.iterdir()}, previous
            )
            # A preview still permits local research on older inputs.
            with self.assertRaisesRegex(RuntimeError, "reached prices"):
                job.refresh(self.root, ROSTER)

    def test_unrelated_and_future_filings_do_not_extend_the_deadline(self):
        reports = pd.DataFrame(
            {
                "ticker": ["SPY", "UNLISTED", "A", "A"],
                "filed": pd.to_datetime(
                    ["2027-03-11", "2027-03-11", "2027-03-12", "2027-03-15"]
                ),
            }
        )
        with self.assertRaisesRegex(ValueError, "SEC_USER_AGENT"):
            job._check_retained_filings(reports, self.names, date(2027, 3, 12))

    def test_contact_and_incomplete_refresh_never_leak_or_overwrite(self):
        self.run_refresh()
        previous = {p.name: p.read_bytes() for p in self.root.iterdir()}
        for contact, error in (
            ("bad\nsecret@example.org", ValueError),
            ("Example secret@example.org", RuntimeError),
        ):
            os.environ["SEC_USER_AGENT"] = contact
            with (
                patch("v8.refresh.fetch.download", return_value=False),
                self.assertRaises(error) as failure,
            ):
                self.run_refresh()
            self.assertNotIn("secret@example.org", str(failure.exception))
            self.assertEqual(
                {p.name: p.read_bytes() for p in self.root.iterdir()}, previous
            )

    def test_newer_sec_history_persists_and_regressions_are_rejected(self):
        self.run_refresh()
        known = pd.read_csv(self.root / "filings.csv", keep_default_na=False)
        recent = known.loc[known.ticker == "A"].tail(1).assign(filed="2026-12-14")
        revised = pd.concat([known, recent])
        os.environ["SEC_USER_AGENT"] = "Example data@example.org"
        with (
            patch("v8.refresh.fetch.download", return_value=True),
            patch("v8.refresh.fundamentals.build", side_effect=[revised, known]),
        ):
            self.run_refresh()
            good = (self.root / "filings.csv").read_bytes()
            self.assertIn(b"2026-12-14", good)
            with self.assertRaisesRegex(ValueError, "regressed"):
                self.run_refresh()
            self.assertEqual((self.root / "filings.csv").read_bytes(), good)
        del os.environ["SEC_USER_AGENT"]
        self.run_refresh()
        self.assertEqual((self.root / "filings.csv").read_bytes(), good)
