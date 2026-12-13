"""Offline reports must remain readable even for very sparse samples."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from v5.dashboard import dashboard


class DashboardTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.watch = "ticker,sector,forecast,score,high_score,win_estimate,net_estimate,growth_score,weight\n"
        (self.folder / "watchlist.csv").write_text(self.watch)
        (self.folder / "validation.csv").write_text(
            "id,objective,total_return,drawdown,win_rate,trades\n"
            "test,0.3,0.1,-0.12,0.5,10\n"
        )
        (self.folder / "curve.csv").write_text(
            "date,value,v5,v4,spy\n2025-01-02,100,100,100,100\n2025-01-03,100,100,100,100\n"
        )
        metrics = {
            "total_return": 0.0,
            "spy_return": 0.0,
            "drawdown": 0.0,
            "win_rate": None,
            "trades": 0,
            "exceptional_count": 0,
            "exceptional_rate": None,
        }
        self.report = {
            "start": "2025-01-02",
            "end": "2025-01-03",
            "test": metrics,
            "v5": metrics.copy(),
            "v4_return": 0.0,
            "v4_drawdown": 0.0,
            "v4_win": None,
            "folds": [],
            "costs": [],
            "diagnostics": {
                "rank_ic": None,
                "spread": None,
                "brier": None,
                "base_brier": None,
                "scored_trades": 0,
                "liquidation_return": 0.0,
            },
            "intervals": {
                k: [None, None]
                for k in ("win_rate", "exceptional_rate", "excess_return")
            },
        }
        self.choice = {
            "id": "example",
            "win_rate": 0.6,
            "trades": 20,
            "exceptional_count": 2,
            "exceptional_rate": 0.5,
        }

    def render(self):
        dashboard(self.folder, self.report, self.choice)
        return (self.folder / "dashboard.html").read_text(encoding="utf-8")

    def test_flat_curves_and_no_trades(self):
        page = self.render()
        self.assertIn("0 closed trades", page)
        self.assertIn("No observations available", page)
        self.assertNotIn("nan%", page)
        self.assertIn("−10.00 pp", page)
        self.assertEqual(page.count("<polyline"), 8)
        self.assertIn('name="chart"', page)
        self.assertNotIn("<script", page)
        self.assertNotIn("https://", page)

    def test_untrusted_fields_and_coverage(self):
        (self.folder / "watchlist.csv").write_text(
            self.watch + "NA,<script>,.03,.9,True,.53,.05,.8,.1\n"
        )
        self.choice["id"] = "<img onerror='test'>"
        self.report["test"].update(
            trades=25, exceptional_count=7, win_rate=0.52, exceptional_rate=0.5
        )
        page = self.render()
        self.assertNotIn("<script", page)
        self.assertNotIn("<img", page)
        self.assertIn("&lt;script&gt;", page)
        self.assertIn("&lt;img", page)
        self.assertIn("<td>NA</td>", page)
        self.assertIn("28.00%", page)
        self.assertIn("−2.00 pp", page)
