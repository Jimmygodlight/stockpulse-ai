"""Offline checks for historical EPS surprises and forecast revisions."""

import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd

from v6.events import overlay


class ConsensusTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.output = self.root / "events.csv"
        self.earnings = self.root / "earnings.csv"
        self.revisions = self.root / "revisions.csv"

    def convert(self, **sources):
        from v61.consensus import convert

        convert(self.output, **sources)
        return pd.read_csv(self.output, keep_default_na=False)

    def test_losing_less_than_expected_is_a_positive_surprise(self):
        self.earnings.write_text(
            "ticker,actual,consensus,available_at\n"
            "A,-0.9,-1.00,2024-03-05T00:01:00Z\n"
            "NA,0.5,0,2024-03-06T05:00:00-05:00\n"
        )
        df = self.convert(earnings=self.earnings)
        self.assertEqual(df.ticker.tolist(), ["A", "NA"])
        self.assertEqual(df.kind.tolist(), ["earnings_surprise"] * 2)
        self.assertAlmostEqual(df.signal.iloc[0], 0.5)
        self.assertEqual(df.signal.iloc[1], 1.0)

    def test_signed_revision_and_surprise_can_coexist(self):
        self.earnings.write_text(
            "available_at,ticker,consensus,actual\n2024-03-05T12:00:00Z,A,0.02,0.03\n"
        )
        self.revisions.write_text(
            "available_at,ticker,old,new,old_period,new_period\n"
            "2024-03-05T12:00:00Z,A,2,1.9,2024-03-31,2024-03-31\n"
            "2024-03-05T07:00:00-05:00,A,2,1.9,2024-03-31,2024-03-31\n"
        )
        df = self.convert(earnings=self.earnings, revisions=self.revisions)
        self.assertEqual(len(df), 2)
        scores = df.set_index("kind").signal
        self.assertAlmostEqual(scores.earnings_surprise, 0.2)
        self.assertAlmostEqual(scores.analyst_revision, -0.5)

    def test_bad_timestamp_invalid_number_or_ambiguous_update_writes_nothing(self):
        first = "2024-03-05T12:00:00Z,A,2,1.9\n"
        for data in (
            "2024-03-05,A,1,2\n",
            "2024-03-05T00:00:00Z,A,inf,1\n",
            "2024-03-05T00:00:00Z,A,0,\n",
            first + "2024-03-05T07:00:00-05:00,A,2,2.2\n",
        ):
            self.revisions.write_text(
                "available_at,ticker,old,new,old_period,new_period\n"
                + "".join(row + ",2024-03-31,2024-03-31\n" for row in data.splitlines())
            )
            with self.subTest(data=data), self.assertRaises(ValueError):
                self.convert(revisions=self.revisions)
            self.assertFalse(self.output.exists())

    def calendar(self, day="Tue, Mar 5, 2024"):
        prices = self.root / "us.csv"
        prices.write_text("date,ticker\n2024-03-05,SPY\n2024-03-05,A\n2024-03-05,B\n")
        data = {
            "data": {
                "asOf": day,
                "rows": [
                    {
                        "symbol": "A",
                        "eps": "($0.90)",
                        "epsForecast": "($1.00)",
                        "noOfEsts": "4",
                    },
                    {
                        "symbol": "B",
                        "eps": "$0.05",
                        "epsForecast": "",
                        "noOfEsts": "N/A",
                    },
                    {
                        "symbol": "X",
                        "eps": "$1.25",
                        "epsForecast": "$1.00",
                        "noOfEsts": "4",
                    },
                ],
            }
        }
        (self.root / "2024-03-05.json").write_text(json.dumps(data))
        return prices

    def test_calendar_excludes_same_day_and_waits_an_extra_day(self):
        df = self.convert(calendar=self.calendar(), cache=self.root)
        self.assertEqual(df.ticker.tolist(), ["A"])
        self.assertAlmostEqual(df.signal.iloc[0], 0.5)
        panel = SimpleNamespace(
            dates=pd.bdate_range("2024-03-05", periods=3),
            close=np.ones((3, 1)),
            eligible=np.ones((3, 1), bool),
            names=["A"],
        )
        effect, _ = overlay(panel, self.output)
        np.testing.assert_allclose(effect.ravel(), [0, 0, 0.0225])

    def test_wrong_calendar_date_is_rejected(self):
        with self.assertRaises(ValueError):
            self.convert(calendar=self.calendar("Mon, Mar 4, 2024"), cache=self.root)
        self.assertFalse(self.output.exists())

    def test_no_input_and_no_overwrite(self):
        with self.assertRaises(ValueError):
            self.convert()
        self.output.write_text("already present")
        with self.assertRaises(FileExistsError):
            self.convert(calendar=self.calendar(), cache=self.root)
        self.assertEqual(self.output.read_text(), "already present")

    def test_merge_keeps_news_events_and_fractional_seconds(self):
        news = self.root / "news.csv"
        news.write_text(
            "available_at,ticker,kind,signal\n2024-03-05T03:42:00.125Z,A,news_sentiment,-0.4\n"
        )
        frame = self.convert(calendar=self.calendar(), cache=self.root, merge=[news])
        self.assertEqual(frame.kind.tolist(), ["news_sentiment", "earnings_surprise"])
        self.assertEqual(pd.Timestamp(frame.available_at.iloc[0]).microsecond, 125000)

    def test_revisions_require_two_matching_quarter_end_dates(self):
        for suffix, periods in [
            ("", ""),
            (",old_period,new_period", ",2024-03-31,2024-06-30"),
            (",old_period,new_period", ",2024-02-31,2024-02-31"),
            (",old_period,new_period", ",,"),
        ]:
            self.revisions.write_text(
                f"available_at,ticker,old,new{suffix}\n"
                f"2024-03-05T12:00:00Z,A,2,1.9{periods}\n"
            )
            with self.subTest(periods=periods), self.assertRaises(ValueError):
                self.convert(revisions=self.revisions)
            self.assertFalse(self.output.exists())

    def test_nasdaq_forecast_only_rows_never_substitute_prior_eps(self):
        calendar = self.calendar()
        cached = self.root / "2024-03-05.json"
        data = json.loads(cached.read_text())
        row = data["data"]["rows"][1]
        del row["eps"]
        row.update(lastYearEPS="$0.99", epsForecast="$0.88", noOfEsts="5")
        cached.write_text(json.dumps(data))
        frame = self.convert(calendar=calendar, cache=self.root)
        self.assertEqual(frame.ticker.tolist(), ["A"])

    def test_pinned_snapshot_uses_only_its_own_current_quarter_and_publication(self):
        from v61.consensus import _trend_snapshot

        data = pd.DataFrame(
            {
                "date": [
                    "2024-02-26",
                    "2024-03-11",
                    "2024-03-11",
                    "2024-03-11",
                    "2024-03-11",
                ],
                "symbol": ["A", "A", "BRK.B", "NA", "B"],
                "current_qtr": [
                    "Mar 2024",
                    "Mar 2024",
                    "Apr 2024",
                    "Feb 2024",
                    "Mar 2024",
                ],
                "30_days_ago_current_qtr": [0.9, 2.00, -1, 0.5, 0],
                "current_estimate_current_qtr": [1.25, 2.1, -1.05, 0.75, 0.5],
            }
        )
        result = _trend_snapshot(data, "2024-03-11", "2024-03-12T06:38:55Z")
        self.assertEqual(result.ticker.tolist(), ["A", "BRK-B"])
        self.assertEqual(
            pd.Timestamp(result.available_at.iloc[0]),
            pd.Timestamp("2024-03-13T03:59:59Z"),
        )
        np.testing.assert_allclose(result.signal, [0.5, -0.5])

    def test_unrecognized_trends_are_rejected_before_parquet_loading(self):
        path = self.root / "trends.parquet"
        path.write_bytes(b"unrecognized")
        with self.assertRaises(ValueError):
            self.convert(trends=[path])
        self.assertFalse(self.output.exists())
