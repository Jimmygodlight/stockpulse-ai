"""Standalone reporting for the two different V6.1 holding conventions."""

import tempfile
import unittest
from pathlib import Path

from v61.dashboard import dashboard


class ReportTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        (self.folder / "curve.csv").write_text(
            "date,v4,v6,v61,spy\n2025-01-02,100,100,100,100\n"
            "2025-01-03,98,94,95,90\n2025-01-06,107,112,114,110\n"
        )
        (self.folder / "latest.csv").write_text(
            "ticker,sector,weight,score,probability,calibrated,signal_date\n"
            "NA,<img onerror=bad>,0.22,0.719,0.622,0.581,2025-01-06\n"
        )
        baseline = {
            "total_return": 0.07,
            "drawdown": -0.02,
            "win_rate": 0.5,
            "sharpe": 0.9,
            "trades": 100,
            "spy_return": 0.1,
            "halted": False,
            "exceptional_count": 11,
            "exceptional_dates": 9,
            "exceptional_rate": 7 / 11,
        }
        self.report = {
            "start": "2025-01-02",
            "end": "2025-01-06",
            "policy": "Quality & momentum",
            "v4": baseline,
            "v6": dict(baseline, total_return=0.12, drawdown=-0.06, win_rate=0.55),
            "v61": dict(baseline, total_return=0.14, drawdown=-0.05, win_rate=0.58),
            "full": {
                key: dict(baseline, total_return=0.19, win_rate=0.6, trades=90)
                for key in ("v4", "v6", "v61")
            },
            "intervals": {"return_gap": [-0.03, 0.09], "win_gap": [None, None]},
            "costs": [{"bps": 10, "v4": 0.06, "v6": 0.11, "v61": 0.1234, "spy": 0.099}],
            "candidates": [
                dict(baseline, label="<script>bad()</script>", qualified=True)
            ],
            "events": {"matched_events": 12, "covered_stock_days": 2101},
            "calibration": {"raw_brier": 0.2504, "brier": 0.2511},
            "status": "Paper study <only>.",
        }

    def render(self):
        dashboard(self.folder, self.report)
        return (self.folder / "dashboard.html").read_text(encoding="utf-8")

    def test_final_close_is_primary_and_full_holdings_are_separate(self):
        page = self.render()
        primary, separate = page.split("Complete 40-session trades", 1)
        self.assertIn("14.00%", primary)
        self.assertIn("58.00%", primary)
        self.assertIn("+4.00 pp vs SPY", primary)
        self.assertIn("+2.00 pp", primary)
        self.assertIn("−3.00 pp to +9.00 pp", primary)
        self.assertNotIn("19.00%", primary)
        for value in ("19.00%", "60.00%", "63.64%", "0.2504", "0.2511"):
            self.assertIn(value, separate)
        self.assertIn("10 bp", separate)
        self.assertIn("12.34%", separate)

    def test_four_series_in_each_chart_and_spy_peak_drawdown(self):
        page = self.render()
        self.assertEqual(page.count("<polyline"), 8)
        self.assertIn("−10.00%", page)
        self.assertIn('for="dd"', page)
        self.assertIn("2025-01-03", page)

    def test_offline_and_safe_for_untrusted_labels(self):
        page = self.render()
        for forbidden in (
            "<img",
            "<script>bad()",
            "https://",
            "http://",
            "<script src",
        ):
            self.assertNotIn(forbidden, page)
        for value in (
            "&lt;img",
            "Quality &amp; momentum",
            "&lt;script&gt;bad()",
            "&lt;only&gt;",
            "62.20%",
            "58.10%",
            ">NA</th>",
            "2,101",
        ):
            self.assertIn(value, page)

    def test_empty_predictions_missing_estimates_and_halt(self):
        (self.folder / "latest.csv").write_text("")
        (self.folder / "curve.csv").write_text(
            "date,v4,v6,v61,spy\n2025-01-02,100,100,100,100\n2025-01-03,100,100,100,100\n"
        )
        self.report["v61"].update(halted=True, win_rate=None, exceptional_rate=None)
        self.report.update(
            intervals=None, events=None, calibration={"raw_brier": None, "brier": None}
        )
        page = self.render()
        self.assertIn("V6.1 stopped opening", page)
        self.assertIn("No qualifying stocks", page)
        self.assertIn("No external event", page)
        self.assertIn(">—</td>", page)
        self.assertNotIn("None", page)
        self.assertNotIn("nan%", page)

    def test_historical_coverage_discloses_missing_names_and_staleness(self):
        self.report["membership_mode"] = "Historical intervals"
        self.report["membership"] = {
            "snapshots": [
                {"date": "2022-01-03", "members": 4, "covered": 3, "coverage": 0.75}
            ],
            "latest": {
                "date": "2025-01-06",
                "members": 3,
                "covered": 3,
                "coverage": 1.0,
            },
            "missing_count": 2,
            "stale": True,
        }
        page = self.render()
        for label in (
            "Historical intervals",
            "2 distinct tickers",
            "2022-01-03",
            "75.00%",
            "100.00%",
            "stale",
        ):
            self.assertIn(label, page)
        self.report["membership"].update(snapshots=[], latest=None, stale=False)
        page = self.render()
        self.assertNotIn("None", page)
        self.assertNotIn("stale", page)
