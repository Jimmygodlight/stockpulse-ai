"""Offline tests for dated headline conversion and its V6 signal timing."""

import importlib.util
import tempfile
import unittest
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd

from v6.events import overlay


class NewsTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.csv = self.root / "articles.csv"
        self.output = self.root / "events.csv"
        self.assertIsNotNone(
            importlib.util.find_spec("v61.news"), "Need historical news converter"
        )
        from v61 import news

        self.news = news

    def write(self, rows):
        self.csv.write_text("available_at,ticker,headline\n" + rows, encoding="utf-8")

    def convert(self, **kwargs):
        self.news.convert(self.output, **kwargs)
        return pd.read_csv(self.output, keep_default_na=False)

    def test_financial_language_and_negation(self):
        self.assertGreater(
            self.news.sentiment("Profit beats forecasts and shares rally"), 0
        )
        self.assertLess(self.news.sentiment("Guidance cut after analyst downgrade"), 0)
        self.assertLessEqual(self.news.sentiment("Will not beat estimates"), 0)
        self.assertEqual(self.news.sentiment("Update about the board meeting"), 0)
        self.assertLessEqual(self.news.sentiment("Rally surge growth upgrade beats"), 1)

    def test_same_issuer_day_aggregates_distinct_scored_headlines_once(self):
        self.write(
            "2024-03-11T10:00:00-04:00,NA,Profit surges\n"
            "2024-03-11T18:00:00Z,NA,PROFIT SURGES!\n"
            "2024-03-11T23:00:00Z,NA,Revenue plunges\n"
            "2024-03-11T22:00:00Z,NA,Board meeting\n"
            "2024-03-11T23:00:00Z,TSLA,Board meeting\n"
        )
        events = self.convert(csv=self.csv)
        self.assertEqual(events.ticker.tolist(), ["NA"])
        self.assertEqual(events.signal.tolist(), [0])
        self.assertEqual(events.kind.tolist(), ["news_sentiment"])
        self.assertEqual(events.available_at.tolist(), ["2024-03-11T23:59:59-04:00"])
        with self.assertRaises(FileExistsError):
            self.convert(csv=self.csv)

    def test_prior_ny_date_and_end_filter(self):
        self.write(
            "2024-01-05T01:35:20Z,AAA,Revenue rises\n"
            "2024-01-05T08:00:00Z,AAA,Company misses guidance\n"
        )
        self.convert(csv=self.csv, through=date(2024, 1, 4))
        panel = SimpleNamespace(
            dates=pd.date_range("2024-01-04", periods=7),
            names=["AAA"],
            close=np.ones((7, 1)),
            eligible=np.ones((7, 1), dtype=bool),
        )
        scores, stats = overlay(panel, self.output)
        self.assertEqual(stats["events"], 1)
        self.assertEqual(scores[0, 0], 0)
        self.assertGreater(scores[1, 0], 0)
        self.assertEqual(scores[6, 0], 0)

    def test_bad_news_input_never_produces_a_partial_file(self):
        for bad in [
            "2024-03-11,ABC,Profit surges",
            "2024-03-11T00:10:10,ABC,Profit surges",
            "2024-03-11T01:00:00Z,A/B,Profit surges",
            "2024-03-11T01:00:00Z,ABC, ",
        ]:
            self.write("2024-01-05T01:35:20Z,AAA,Revenue rises\n" + bad + "\n")
            with self.subTest(row=bad), self.assertRaises(ValueError):
                self.convert(csv=self.csv)
            self.assertFalse(self.output.exists())

    def test_archive_tags_limit_false_associations(self):
        fmp = [
            ("MAR", "2023-09-20T21:00:00Z", "Nokia earnings rise"),
            ("MAR", "2023-09-20T21:00:00Z", "Marriott shares rally"),
            ("AAPL", "2023-09-20T21:00:00Z", "Analyst upgrades (AAPL)"),
        ]
        self.assertEqual(
            [r[1] for r in self.news.fmp_rows(fmp, {"MAR": "Marriott International"})],
            ["MAR", "AAPL"],
        )
        rows = [
            ("meta", "Dec 6, 2025", "Shares plunge", tags)
            for tags in (
                '[{"symbol":"META","type":"stocks"},{"symbol":"W","type":"stocks"}]',
                '[{"symbol":"META","type":"funds"}]',
                '[{"symbol":"M","type":"stocks"}]',
                '[{"symbol":"META","type":"stocks"}]',
            )
        ]
        self.assertEqual(
            list(self.news.nasdaq_rows(rows)),
            [(date(2025, 12, 7), "META", "Shares plunge")],
        )

    @unittest.skipUnless(importlib.util.find_spec("duckdb"), "optional archive adapter")
    def test_parquet_import_waits_extra_day_and_ignores_vendor_score(self):
        import duckdb

        src = self.root / "fixture.parquet"
        with duckdb.connect() as db:
            db.sql(
                "SELECT 'AAPL' AS symbol, '2023-03-11T16:00:00Z' AS publishedDate, "
                "'(AAPL) shares rise' AS title, -1 AS sentimentScore"
            ).write_parquet(str(src))
        results = self.convert(fmp=src)
        self.assertEqual(results.available_at.tolist(), ["2023-03-12T23:59:59-04:00"])
        self.assertGreater(results.signal.iloc[0], 0)
