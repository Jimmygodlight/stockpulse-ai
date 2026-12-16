"""The research window must end before the first replay quote."""

import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import pandas as pd

from tests.test_v6_strategy import history
from v4.signals import prepare
from v61.selection import generate


class StudyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.prices, cls.filings = history("2025-08-01")
        cls.panel = prepare(cls.prices, cls.filings)
        cls.books, _ = generate(cls.panel, cls.prices)

    def test_cannot_choose_on_replay_performance(self):
        from v61.study import validate

        with redirect_stdout(io.StringIO()):
            key, rows = validate(self.books, self.prices)
            truncated = self.prices.loc[self.prices.date < "2025-01-01"]
            self.assertEqual((key, rows), validate(self.books, truncated))
        self.assertNotIn(key, ["v4", "v6"])
        with self.assertRaisesRegex(ValueError, "No qualifying"):
            validate({"limits": self.books["limits"].iloc[:45]}, self.prices)

    def test_complete_horizon_scoring_excludes_early_liquidations(self):
        from v61.study import replay, validate

        with redirect_stdout(io.StringIO()):
            key, rows = validate(self.books, self.prices)
        report, runs, full = replay(self.books, self.prices, key, rows)
        self.assertGreater(report["v61"]["trades"], report["full"]["v61"]["trades"])
        self.assertEqual(report["calibration"]["n"], len(full["v61"]["trades"]))
        self.assertGreaterEqual(report["calibration"]["brier"], 0)
        self.assertEqual(report["v4"]["spy_return"], report["v61"]["spy_return"])
        self.assertEqual(report["v6"]["total_return"], report["costs"][1]["v6"])
        self.assertGreater(report["costs"][0]["v61"], report["costs"][-1]["v61"])
        gap = report["contribution_vs_v6"]
        self.assertEqual(set(gap), {"v61_only", "v6_only", "shared"})
        self.assertAlmostEqual(
            sum(row["gap"] for row in gap.values()),
            report["v61"]["total_return"] - report["v6"]["total_return"],
        )
        self.assertEqual(runs["v61"]["curve"][-1]["date"], "2025-08-01")

    def test_cli_exports_and_freezes_versions(self):
        from v61.__main__ import main, read_policy

        with tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()):
            root = Path(folder)
            self.prices.to_csv(root / "us.csv", index=False)
            self.filings.to_csv(root / "filings.csv", index=False)
            params = ["--snapshot", str(root), "--output", str(root / "run")]
            main(params)
            lock = root / "run" / "policy.json"
            with ZipFile(root / "run.zip") as z:
                self.assertIsNone(z.testzip())
                report = json.loads(z.read("report.json"))
                policy = read_policy(lock)
                self.assertEqual(policy["asof"], report["end"])
                self.assertEqual(policy["key"], report["key"])
                self.assertIn("dashboard.html", z.namelist())
                latest = pd.read_csv(io.BytesIO(z.read("latest.csv")))
                self.assertTrue(latest.calibrated.between(0, 1).all())
                self.assertTrue(np.isfinite(latest.score).all())
                self.assertTrue(set(latest.signal_date) == {"2025-08-01"})
            with self.assertRaisesRegex(ValueError, "after"):
                main(["--snapshot", str(root), "--policy", str(lock)])
            with self.assertRaises(FileExistsError):
                main(params)
            lock.write_text(json.dumps({**policy, "bps": 0}))
            with self.assertRaisesRegex(ValueError, "policy"):
                read_policy(lock)
            (root / "restored.json").write_text("{}")
            with self.assertRaisesRegex(ValueError, "historical"):
                main(params[:2])

    def test_repeated_event_files_dont_amplify_scores(self):
        from v61.__main__ import read_events

        with tempfile.TemporaryDirectory() as folder:
            f = Path(folder) / "a.csv"
            f.write_text(
                "ticker,kind,available_at,signal\nA,news_sentiment,2024-04-11T12:00:00Z,1\n"
            )
            scores, counts = read_events(self.panel, [f, f])
            self.assertEqual(counts["matched_events"], 1)
            self.assertAlmostEqual(scores.max(), 0.02)
            self.assertTrue((scores[self.panel.dates < "2024-04-12"] == 0).all())


class RefreshTests(unittest.TestCase):
    def test_refresh_rejects_stale_and_unfinished_sessions_before_bulk_collection(self):
        from datetime import datetime

        from v61.__main__ import check_refresh

        now = datetime.fromisoformat("2026-12-16T07:00:00+00:00")
        lock = {"asof": "2026-12-11"}
        dates = pd.Series(pd.to_datetime(["2026-12-11", "2026-12-14"]))
        with self.assertRaisesRegex(ValueError, "2026-12-15"):
            check_refresh(lock, dates, now)
        check_refresh(lock, pd.Series([pd.Timestamp("2026-12-15")]), now)
        with self.assertRaisesRegex(ValueError, "after"):
            check_refresh(
                {"asof": "2026-12-15"}, pd.Series([pd.Timestamp("2026-12-15")]), now
            )
        with self.assertRaisesRegex(ValueError, "next open"):
            check_refresh(
                lock,
                pd.Series([pd.Timestamp("2026-12-15")]),
                datetime.fromisoformat("2026-12-16T14:31:00+00:00"),
            )
