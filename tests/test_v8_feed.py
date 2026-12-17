"""End-to-end checks for the daily public dataset using synthetic quotes."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import pandas as pd

from tests.test_v6_strategy import history
from v8.feed import HISTORY, _explain, build
from v61.journal import SESSION


class FeedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        prices, filings = history("2026-12-16")
        sessions = pd.date_range(prices.date.min(), prices.date.max(), freq=SESSION)
        prices = prices[prices.date.isin(sessions)].copy()
        # Include the three frozen V6 names plus an issuer with two symbol forms.
        symbols = {"A": "WELL", "B": "PSX", "C": "SN", "D": "BRK-B"}
        prices["ticker"] = prices.ticker.replace(symbols)
        filings["ticker"] = filings.ticker.replace(symbols)
        # A stock without a full price window must not receive any forecast.
        recent = prices.date >= sessions[-15]
        cls.prices = prices[~prices.ticker.eq("E") | recent]
        names = filings.ticker.unique()
        cls.roster = pd.DataFrame(
            {
                "Symbol": [s.replace("-", ".") for s in names],
                "Security": ["Company " + s for s in names],
                "CIK": np.arange(1, len(names) + 1),
            }
        )
        # Include one stale issuer and same-day and future filed data.
        filings = filings[~filings.ticker.eq("F")].copy()
        last = filings.iloc[[-1]]
        cls.filings = pd.concat(
            [
                filings,
                last.assign(filed=sessions[-1], growth=900),
                last.assign(filed=sessions[-1] + SESSION, growth=901),
            ]
        )

    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.out = self.root / "public" / "data.json"
        self.journal = self.root / "ledger"
        self.file = self.root / "roster.csv"
        self.prices.to_csv(self.root / "us.csv", index=False)
        self.filings.to_csv(self.root / "filings.csv", index=False)
        self.roster.to_csv(self.file, index=False)

    def test_display_data_with_frozen_picks_and_point_in_time_inputs(self):
        build(self.root, self.file, self.journal, self.out)
        data = json.loads(self.out.read_text())
        self.assertEqual(data["asof"], "2026-12-16")
        self.assertEqual(data["dates"][-1], data["asof"])
        self.assertEqual(len(data["dates"]), HISTORY)
        self.assertLess(data["filingsAsOf"], data["asof"])
        self.assertEqual([p["ticker"] for p in data["picks"]], ["SN", "PSX", "WELL"])
        self.assertEqual(data["paper"]["pending"], 3)
        self.assertIsNone(data["paper"]["winRate"])
        self.assertFalse(self.journal.exists())
        rows = {s["ticker"]: s for s in data["stocks"]}
        self.assertEqual(data["stocks"][0]["ticker"], "SPY")
        self.assertEqual(len(rows), 21)
        for s in rows.values():
            self.assertEqual(len(s["prices"]), HISTORY)
            self.assertLess(s["growth"] or 0, 900)
            self.assertTrue(s["explanation"])
        for ticker in ("SPY", "E", "F"):
            self.assertFalse(rows[ticker]["eligible"])
            for field in ("win", "beat", "score", "net", "excess"):
                self.assertIsNone(rows[ticker][field])
        self.assertIsNone(rows["E"]["prices"][-16])
        self.assertIsNone(rows["E"]["volatility"])
        self.assertIsNone(rows["F"]["filed"])
        s = rows["BRK-B"]
        self.assertEqual(s["name"], "Company BRK-B")
        self.assertEqual(s["cik"], "0000000004")
        self.assertTrue(s["eligible"])
        self.assertTrue(0 <= s["win"] <= 1)
        self.assertTrue(0 <= s["beat"] <= 1)
        close = self.prices[self.prices.ticker.eq("BRK-B")].close
        expected = close.pct_change().tail(63).std() * np.sqrt(252)
        self.assertAlmostEqual(s["volatility"], expected, places=6)

    def test_explanation_separates_rank_drivers_from_relative_forecast(self):
        panel = SimpleNamespace(
            eligible=np.array([[True]]),
            reports={"growth": np.array([[0.3]]), "roa": np.array([[0.18]])},
            factors={"price": np.array([[-0.7]]), "growth": np.array([[-0.2]])},
            accounts=np.array([[[0.5]]]),
        )
        for spread, description in [
            (-0.007, "0.70 percentage points below SPY"),
            (0.010, "1.00 percentage point above SPY"),
            (0.0, "close to SPY"),
        ]:
            prediction = SimpleNamespace(excess=np.array([[spread]]))
            text = _explain(panel, 0, prediction)
            self.assertIn("Price trend subtracts 0.42 from the V6 score", text)
            self.assertIn("Revenue growth adds 0.15", text)
            self.assertIn(description, text)

    def test_missing_quote_cannot_overwrite_last_success(self):
        self.out.parent.mkdir()
        self.out.write_text("previous")
        self.prices.iloc[:-1].to_csv(self.root / "us.csv", index=False)
        with self.assertRaisesRegex(ValueError, "positive-volume"):
            build(self.root, self.file, self.journal, self.out, record=True)
        self.assertEqual(self.out.read_text(), "previous")
        self.assertFalse(self.journal.exists())

    def test_missing_company_or_duplicate_per_symbol_rejected(self):
        for roster in [
            self.roster.iloc[:-1],
            pd.concat([self.roster, self.roster.iloc[:1]]),
        ]:
            roster.to_csv(self.file, index=False)
            with self.assertRaisesRegex(ValueError, "company"):
                build(self.root, self.file, self.journal, self.out)

    def test_filing_feed_too_old_to_record(self):
        filings = self.filings[self.filings.filed < "2026-09-17"]
        filings.to_csv(self.root / "filings.csv", index=False)
        with self.assertRaisesRegex(ValueError, "90 days"):
            build(self.root, self.file, self.journal, self.out, record=True)
        self.assertFalse(self.journal.exists())

    def test_invalid_output_keeps_previous_json(self):
        self.out.parent.mkdir()
        self.out.write_text("previous")
        with (
            patch("v8.feed.dashboard", return_value=([], {"nav": float("nan")})),
            self.assertRaises(ValueError),
        ):
            build(self.root, self.file, self.journal, self.out)
        self.assertEqual(self.out.read_text(), "previous")
