"""Exercise the dashboard book from the actual signed seed using synthetic prices."""

import json
import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import pandas as pd

from v8.paper import FIRST, dashboard
from v61.journal import SESSION


class PaperDashboard(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / "journal"
        self.dates = pd.date_range(FIRST, periods=42, freq=SESSION)
        self.names = np.array(["SN", "PSX", "WELL", "A", "B", "C", "D"])
        self.prices = pd.DataFrame(
            [
                (day, ticker, 100.0, 110.0 if ticker in {"SN", "PSX", "SPY"} else 90.0)
                for day in self.dates
                for ticker in ["SPY", *self.names]
            ],
            columns=["date", "ticker", "open", "close"],
        )

    def build(self, i, *, record=False, stamp=None, win=0.6):
        dates = self.dates[: i + 1]
        day = dates[-1]
        shape = (len(dates), len(self.names))
        panel = SimpleNamespace(
            dates=dates,
            names=self.names,
            sector=np.array(["X", "Y", "Z", "X", "X", "Y", "Z"]),
            eligible=np.ones(shape, dtype=bool),
            factors={
                "growth": np.tile([1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4], (len(dates), 1))
            },
            reports={"growth": np.ones(shape), "roa": np.ones(shape)},
        )
        forecast = SimpleNamespace(win=np.full(shape, win), net=np.full(shape, 0.01))
        with patch("v61.journal.datetime", wraps=datetime) as clock:
            clock.now.return_value = datetime.fromisoformat(
                stamp or f"{day.date()}T21:10:00+00:00"
            )
            result = dashboard(
                panel,
                self.prices[self.prices.date <= day],
                forecast,
                np.full(shape, 0.2),
                self.folder,
                record=record,
            )
        json.dumps(result, allow_nan=False)
        return result

    def test_seed_has_no_simulated_returns(self):
        picks, paper = self.build(0, record=True)
        self.assertEqual([p["ticker"] for p in picks], ["SN", "PSX", "WELL"])
        self.assertAlmostEqual(picks[0]["probability"], 0.5819592620703563)
        self.assertEqual(paper["signals"][0]["entryDate"], "2026-12-17")
        self.assertEqual(paper["signals"][0]["exitDate"], "2027-02-16")
        self.assertEqual(paper["pending"], 3)
        self.assertEqual(paper["nav"], 10000)
        self.assertIsNone(paper["net"])
        self.assertIsNone(paper["spy"])
        self.assertIsNone(paper["winRate"])
        self.assertFalse(self.folder.exists())

    def test_preview_honors_cooldown_and_sector_without_inventing_positions(self):
        picks, paper = self.build(1)
        self.assertEqual([p["ticker"] for p in picks], ["A", "C", "D"])
        self.assertFalse(paper["recorded"])
        self.assertEqual(paper["open"], 3)
        self.assertEqual(paper["pending"], 0)
        self.assertFalse(self.folder.exists())
        self.assertEqual(self.build(1, win=0.49)[0], [])

    def test_unfinished_positions_count_in_nav_only_and_dates_skip_holidays(self):
        _, paper = self.build(39)
        fee = 0.9995 / 1.0005
        self.assertAlmostEqual(paper["spy"], 1.1 * fee - 1)
        self.assertIsNone(paper["winRate"])
        self.assertEqual(paper["closed"], 0)
        self.assertEqual(paper["open"], 3)
        self.assertAlmostEqual(paper["signals"][0]["net"], 1.1 * fee - 1)
        self.assertAlmostEqual(
            paper["nav"], 10000 + sum(s["pnl"] for s in paper["signals"])
        )
        self.assertEqual(paper["curve"][-1]["value"], paper["nav"])
        _, paper = self.build(40)
        self.assertEqual(paper["closed"], 3)
        self.assertAlmostEqual(paper["winRate"], 2 / 3)
        self.assertEqual(paper["open"], 0)

    def test_write_once_gaps_stay_cash_and_chain_rejects_edits(self):
        original = self.build(1, record=True)
        self.assertEqual(original, self.build(1, record=True, win=0.49))
        picks, paper = self.build(3, record=True)
        self.assertEqual([p["ticker"] for p in picks], ["B"])
        self.assertEqual(paper["loggedDays"], 3)
        self.assertEqual(paper["missingSessions"], 1)
        self.assertEqual(paper["pending"], 1)
        self.assertEqual(paper["open"], 6)
        with self.assertRaisesRegex(ValueError, "backfill"):
            self.build(2, record=True)
        path = self.folder / "2026-12-17.json"
        path.write_text(path.read_text().replace('"weight": 0.2', '"weight": 0.1'))
        with self.assertRaisesRegex(ValueError, "modified"):
            self.build(4, record=True)

    def test_stale_or_premature_capture_cannot_append(self):
        for at in ("2026-12-17T20:59:59+00:00", "2026-12-18T14:30:00+00:00"):
            with (
                self.subTest(at=at),
                self.assertRaisesRegex(ValueError, "Record between"),
            ):
                self.build(1, record=True, stamp=at)
        self.assertFalse(self.folder.exists())

    def test_missed_open_is_no_trade_and_missing_held_quotes_fail_closed(self):
        self.prices = self.prices.loc[
            (self.prices.date != self.dates[1]) | (self.prices.ticker != "SN")
        ]
        _, paper = self.build(40)
        self.assertEqual(paper["unfilled"], 1)
        self.assertEqual(paper["closed"], 2)
        self.assertEqual(paper["signals"][0]["status"], "unfilled")
        self.prices = self.prices.loc[
            (self.prices.date != self.dates[2]) | (self.prices.ticker != "PSX")
        ]
        with self.assertRaisesRegex(ValueError, "Missing held close"):
            self.build(3, record=True)
        self.assertFalse(self.folder.exists())

    def test_halt_distinguishes_blocked_signals_from_open_positions(self):
        self.prices.loc[
            (self.prices.date == self.dates[1]) & (self.prices.ticker == "SN"), "close"
        ] = 100000
        _, paper = self.build(2, record=True)
        self.assertTrue(paper["halted"])
        self.assertEqual(paper["haltDate"], "2026-12-18")
        self.assertEqual(paper["signals"][0]["status"], "halted")
        self.assertEqual(paper["pending"], 0)
        self.assertEqual(paper["open"], 3)
        self.assertEqual(paper["unfilled"], 0)

    def test_calendar_gap_cannot_shorten_holding_period(self):
        self.prices = self.prices[self.prices.date != self.dates[1]]
        with self.assertRaisesRegex(ValueError, "SPY sessions"):
            self.build(2, record=True)
        self.assertFalse(self.folder.exists())
