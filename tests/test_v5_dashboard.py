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

    def test_expansion_labels_data_and_validation_candidates(self):
        original = self.render()
        self.report["expansion"] = {
            "first_date": "2010-01-04",
            "bars": 1_345_678,
            "equities": 502,
            "final_examples": 500_000,
            "baseline_examples": 50_000,
            "features": 33,
            "first_signal": "2011-01-04",
            "last_exit": "2026-12-09",
            "recipe": "<b>daily</b>",
            "sessions": 3_234,
            "context_bars": 16_123,
        }
        self.report["costs"] = [
            {**self.report["test"], "bps": 5, "same_weights_spy": 0.0}
        ]
        self.report["paired_vs_v5"] = {"return_gap": [-0.1, 0.2]}
        with (self.folder / "validation.csv").open("a") as stream:
            stream.write("control,0.1,0.09,-0.1,0.48,20\n")
        page = self.render()
        for text in (
            "StockPulse V5.1+",
            '<span class="v5">V5.1</span>',
            "V5.1+ minus V5.1",
            "V5.1+ drawdown",
            "500,000",
            "10.0× V5.1 (50,000)",
            "16,123 ETF bars",
            "3,234",
            "2011-01-04 to 2026-12-09",
            "&lt;b&gt;daily&lt;/b&gt;",
            "<td>control</td>",
            "<td>test</td>",
            "<details open><summary>Validation candidates",
        ):
            self.assertIn(text, page)
        self.assertNotIn("<b>daily</b>", page)
        self.assertNotIn(">V5<", page)
        self.assertNotIn("V5.1+", original)
        self.assertNotIn("Training data", original)
        del self.report["expansion"]
        self.assertIn('<span class="v5">V5</span>', self.render())
