"""Confirm timing, coverage and weak-data behavior for optional V6 events."""

import io
import json
import unittest
from types import SimpleNamespace

import numpy as np
import pandas as pd

from v6.events import overlay


class EventTests(unittest.TestCase):
    def setUp(self):
        dates = pd.bdate_range("2024-01-01", "2024-08-01")
        shape = (len(dates), 2)
        self.panel = SimpleNamespace(
            close=np.ones(shape),
            dates=dates,
            names=np.array(["NA", "BRK-B"]),
            eligible=np.ones(shape, dtype=bool),
        )

    def run_rows(self, *rows):
        data = io.StringIO("available_at,ticker,kind,signal\n" + "\n".join(rows))
        scores, stats = overlay(self.panel, data)
        json.dumps(stats, allow_nan=False)
        self.assertEqual(scores.shape, self.panel.close.shape)
        return pd.DataFrame(scores, index=self.panel.dates), stats

    def test_explicit_timezone_and_daylight_saving(self):
        scores, _ = self.run_rows(
            "2024-01-02T04:30:00Z,NA,news_sentiment,1",
            "2024-07-02T04:30:00Z,BRK-B,news_sentiment,1",
        )
        # 23:30 on Jan 1 in New York, but 00:30 on Jul 2.
        self.assertEqual(scores.at["2024-01-01", 0], 0)
        self.assertEqual(scores.at["2024-01-02", 0], 0.02)
        self.assertEqual(scores.at["2024-07-02", 1], 0)
        self.assertEqual(scores.at["2024-07-03", 1], 0.02)

    def test_corrections_duplicates_and_future_prefix(self):
        first = "2024-01-02T08:00:00-05:00,NA,analyst_revision,1"
        duplicate = "2024-01-02T13:00:00Z,NA,analyst_revision,1.0"
        revision = "2024-01-04T12:00:00-05:00,NA,analyst_revision,-1"
        before, _ = self.run_rows(first)
        after, stats = self.run_rows(
            revision,
            first,
            duplicate,
            "2024-01-04T10:00:00-05:00,NA,analyst_revision,0.5",
            "2025-01-01T00:00:00Z,NA,analyst_revision,0",
        )
        pd.testing.assert_frame_equal(
            before.loc[:"2024-01-04"], after.loc[:"2024-01-04"]
        )
        self.assertEqual(after.at["2024-01-05", 0], -0.035)
        self.assertEqual(after.at["2024-01-26", 0], 0)
        self.assertEqual(stats["events"], 4)
        self.assertEqual(stats["matched_events"], 2)
        with self.assertRaisesRegex(ValueError, "Conflicting"):
            self.run_rows(first, duplicate.replace("1.0", "-1"))

    def test_tz_aware_sessions_follow_new_york_calendar(self):
        self.panel.dates = pd.bdate_range(
            "2024-01-01 01:00", periods=len(self.panel.dates), normalize=False, tz="UTC"
        )
        scores, _ = self.run_rows("2024-01-01T12:00:00Z,NA,news_sentiment,-1")
        self.assertEqual(scores.iat[1, 0], 0)
        self.assertEqual(scores.iat[2, 0], -0.02)

    def test_missing_neutral_and_unknown_names(self):
        zero, stats = overlay(self.panel)
        self.assertFalse(zero.any())
        self.assertEqual(stats["events"], 0)
        scores, stats = self.run_rows(
            "2024-01-05T11:00:00Z,NA,news_sentiment,0",
            "2024-01-05T11:00:00Z,UNKNOWN,earnings_surprise,-1",
        )
        self.assertFalse(scores.to_numpy().any())
        self.assertEqual(stats["events"], 2)
        self.assertEqual(stats["tickers"], 1)
        self.assertEqual(stats["by_kind"]["news_sentiment"], 1)
        self.assertEqual(stats["covered_stock_days"], 3)
        self.assertEqual(stats["sessions"], 3)

    def test_staleness_cap_and_ineligible_names(self):
        self.panel.eligible[:, 1] = False
        scores, stats = self.run_rows(
            "2024-01-02T12:00:00Z,NA,earnings_surprise,1",
            "2024-01-02T12:00:00Z,NA,analyst_revision,1",
            "2024-01-02T12:00:00Z,NA,news_sentiment,1",
            "2024-01-02T12:00:00Z,BRK-B,news_sentiment,1",
        )
        self.assertAlmostEqual(scores.at["2024-01-03", 0], 0.1)
        self.assertLess(scores.at["2024-01-04", 0], scores.at["2024-01-03", 0])
        self.assertFalse(scores[1].any())
        self.assertEqual(stats["matched_events"], 3)
        self.assertAlmostEqual(scores.at["2024-02-16", 0], 0.045 / 45)
        self.assertEqual(scores.at["2024-02-19", 0], 0)

    def test_malformed_rows_and_unbounded_signals(self):
        for text in (
            "",
            "extra,2024-01-01T12:00:00Z,NA,news_sentiment,1",
            "2024-01-01T12:00:00,NA,news_sentiment,1",
            "2024-01-01T12:00:00-05:60,NA,news_sentiment,1",
            "2024-02-30T12:00:00Z,NA,news_sentiment,1",
            "2024-01-01T12:00:00Z,NA,invented,1",
            "2024-01-01T12:00:00Z,NA,analyst_revision,1.01",
            "2024-01-01T12:00:00Z,NA,news_sentiment,-inf",
            "2024-01-01T12:00:00Z,NA,news_sentiment,NaN",
            "2024-01-01T12:00:00Z,,news_sentiment,-1",
        ):
            with self.subTest(text=text), self.assertRaises(ValueError):
                self.run_rows(text)
