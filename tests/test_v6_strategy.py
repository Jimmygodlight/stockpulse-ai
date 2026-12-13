"""Regression tests for the V4 control, V6 policy selection and paired replay."""

import io
import json
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch
from zipfile import ZipFile

import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits

from v4.signals import orders, prepare, train
from v6.__main__ import forward, read_policy, research
from v6.strategy import LABELS, adjusted, baskets, choose, market, validate


def history(end):
    days = pd.bdate_range("2018-01-02", end)
    t = np.arange(len(days))
    prices, files = [], []
    for i, symbol in enumerate(["SPY"] + list("ABCDEFGHIJKLMNOPQRST")):
        quotes = 40 * np.exp(0.0006 * t + 0.007 * np.sin(t / 6 + i))
        prices.append(
            pd.DataFrame(
                {
                    "date": days,
                    "ticker": symbol,
                    "open": quotes,
                    "close": quotes,
                    "sector": str(i % 5),
                    "added": "2015-01-02",
                    "volume": 1000,
                }
            )
        )
        if symbol != "SPY":
            for j, day in enumerate(pd.date_range("2018-01-01", end, freq="90D")):
                files.append(
                    {
                        "ticker": symbol,
                        "filed": day + pd.Timedelta(30, unit="D"),
                        "period": day,
                        "roa": 0.05 + i / 100,
                        "growth": np.cos(i + j) / 5,
                        "margin": np.sin(j - i) / 6,
                        "leverage": 1.0,
                    }
                )
    return pd.concat(prices, ignore_index=True), pd.DataFrame(files)


class StrategyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.prices, cls.files = history("2025-08-01")
        cls.panel = prepare(cls.prices, cls.files)
        cls.state = market(cls.panel, cls.prices)
        with threadpool_limits(limits=1):
            cls.picks, _ = baskets(cls.panel, cls.prices, cls.state)

    def test_size_only_policy_preserves_original_v4_orders(self):
        with threadpool_limits(limits=1):
            ref = orders(
                self.panel, 40, "growth", train(self.panel, 40, 5, True), "2022-01-01"
            )
        pd.testing.assert_frame_equal(ref, self.picks["v4"])
        for key in ("breadth", "volatility"):
            pd.testing.assert_frame_equal(
                ref.drop(columns="weight"), self.picks[key].drop(columns="weight")
            )
        for basket in self.picks.values():
            self.assertTrue(basket.weight.between(0, 1 / 3).all())
            self.assertLessEqual(basket.groupby("date").weight.sum().max(), 1.0)

    def test_below_trend_and_stress_budgets(self):
        state = self.state.copy()
        state["above_200"] = False
        state["volatility"] = 0.08
        state["regime"] = "Stress"
        state["tightening"] = True
        normal = self.panel.size.copy()
        for key, ratio in (("volatility", 1.0), ("breadth", 0.60), ("macro", 0.48)):
            candidate = adjusted(self.panel, key, state)
            np.testing.assert_allclose(candidate.size, normal * ratio)
        state["volatility"] = 0.65
        np.testing.assert_allclose(
            adjusted(self.panel, "volatility", state).size, normal * 0.55
        )
        np.testing.assert_equal(self.panel.size, normal)

    def test_future_prices_and_filings_do_not_change_earlier_orders_or_selection(self):
        before = self.prices.loc[self.prices.date < "2025-01-01"]
        panel = prepare(before, self.files.loc[self.files.filed < "2025-01-01"])
        state = market(panel, before)
        with threadpool_limits(limits=1), redirect_stdout(io.StringIO()):
            earlier, _ = baskets(panel, before, state)
            prior = validate(earlier, before)
            full = validate(self.picks, self.prices)
        self.assertEqual(prior, full)
        for key, frame in earlier.items():
            current = self.picks[key]
            pd.testing.assert_frame_equal(
                frame, current.loc[current.date < "2025-01-01"]
            )

    def test_late_events_do_not_add_a_validation_candidate(self):
        with (
            TemporaryDirectory() as tmp,
            threadpool_limits(limits=1),
            redirect_stdout(io.StringIO()),
        ):
            events = Path(tmp) / "events.csv"
            events.write_text(
                "available_at,ticker,kind,signal\n2024-12-26T00:00:00Z,A,earnings_surprise,1\n"
            )
            picks, coverage = baskets(self.panel, self.prices, self.state, events)
            self.assertNotIn("events", picks)
            self.assertEqual(coverage["validation_days"], 0)
            with self.assertRaisesRegex(ValueError, "--events"):
                baskets(self.panel, self.prices, self.state, locked="events")

    def test_challenger_never_overrides_risk_gate(self):
        bad = {"key": "macro", "qualified": False, "total_return": 2, "sharpe": 2}
        ref = {**bad, "key": "v4", "qualified": True}
        with self.assertRaisesRegex(ValueError, "No V6 candidate"):
            choose([bad, ref])
        good = {**ref, "key": "breadth", "total_return": 0.1}
        self.assertEqual(choose([bad, ref, good]), "breadth")

    def test_export_and_frozen_policy(self):
        with (
            TemporaryDirectory() as tmp,
            threadpool_limits(limits=1),
            redirect_stdout(io.StringIO()),
        ):
            root = Path(tmp)
            self.prices.to_csv(root / "us.csv", index=False)
            self.files.to_csv(root / "filings.csv", index=False)
            folder = root / "report"
            args = SimpleNamespace(
                output=folder,
                events=None,
                rates=None,
                policy=folder / "policy.json",
                journal=root / "paper",
            )
            research(args, self.panel, self.prices, self.state, root, "unused")
            with ZipFile(folder.with_suffix(".zip")) as bundle:
                self.assertIsNone(bundle.testzip())
                report = json.loads(bundle.read("report.json"))
                self.assertIn("dashboard.html", bundle.namelist())
                self.assertEqual(report["costs"][1]["v6"], report["v6"]["total_return"])
                gap = sum(v["gap"] for v in report["contribution"].values())
                self.assertAlmostEqual(
                    gap, report["v6"]["total_return"] - report["v4"]["total_return"]
                )
                self.assertGreater(
                    report["liquidation_metrics"]["v6"]["trades"],
                    report["v6"]["trades"],
                )
            with self.assertRaises(FileExistsError):
                research(args, self.panel, self.prices, self.state, root, "unused")
            policy = read_policy(args.policy)
            self.assertEqual(LABELS[policy["key"]], report["policy"])
            with self.assertRaisesRegex(ValueError, "after"):
                forward(args, self.panel, self.prices, self.state)
            self.assertFalse(args.journal.exists())
            prices, files = history("2025-08-04")
            panel = prepare(prices, files)
            with patch(
                "v6.__main__.validate", side_effect=AssertionError("reselected")
            ):
                forward(args, panel, prices, market(panel, prices))
            entry = json.loads((args.journal / "2025-08-04.json").read_text())
            self.assertEqual(entry["asof"], "2025-08-01")
            self.assertTrue(entry["v4"] and entry["v6"])
            args.policy.write_text(json.dumps({**policy, "horizon": 5}))
            with self.assertRaisesRegex(ValueError, "Incompatible"):
                read_policy(args.policy)
