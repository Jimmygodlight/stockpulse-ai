"""The V7 offline comparison always anchors the summary to five basis points."""

import tempfile
import unittest
from pathlib import Path

from v7.dashboard import dashboard


def scenario(bps, reference, candidate):
    def metrics(value, count):
        return {
            "total_return": value,
            "drawdown": -0.11,
            "stock_trades": count,
            "stock_win_rate": 0.56,
            "halted": False,
        }

    return {
        "bps": bps,
        "spy": 0.06,
        "spy_drawdown": -0.08,
        "v6": metrics(reference, 1240),
        "v7": metrics(candidate, 1150),
    }


class DashboardTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)
        self.report = {
            "start": "2025-01-02",
            "end": "2025-01-06",
            "equities": 547,
            "historical": True,
            "challenger": "Selective replacement & cash allocation",
            "costs": [scenario(10, 0.0388, 0.0433), scenario(5, 0.05, 0.07)],
            "gate": {"decision": "Keep V6", "reasons": ["Failed the cost test."]},
            "selection": {"qualified": True},
            "decisions": {"kept": 1110, "replaced": 40, "rejected": 90},
        }
        self.curve = [
            {"date": "2025-01-02", "v7": 100, "v6": 100, "spy": 100},
            {"date": "2025-01-03", "v7": 89, "v6": 89, "spy": 92},
            {"date": "2025-01-06", "v7": 107, "v6": 105, "spy": 106},
        ]

    def render(self):
        dashboard(self.path, self.report, self.curve)
        return (self.path / "dashboard.html").read_text(encoding="utf-8")

    def test_comparison_and_decision_are_distinct(self):
        page = self.render()
        head, costs = page.split("Cost comparison", 1)
        for label in (
            "7.00%",
            "+1.00 pp",
            "+2.00 pp",
            "Keep V6",
            "Failed the cost test.",
            "1,110",
            "Historical membership",
        ):
            self.assertIn(label, head)
        self.assertNotIn("4.33%", head)
        self.assertIn("4.33%", costs)
        self.assertIn("1,150", costs)
        self.assertIn("−8.00%", costs)
        self.assertIn('id="fee-5" checked', costs)
        self.assertIn('for="fee-10"', costs)
        self.assertEqual(page.count("<polyline"), 6)
        self.assertIn('for="dd"', page)
        self.assertIn('type="range"', page)
        self.assertIn("2025-01-03", page)

    def test_no_external_assets_or_markup_from_report_fields(self):
        self.report["gate"]["reasons"] = ["</script><img src=x>"]
        self.report["challenger"] = "Growth & <div>cash"
        self.report["gate"]["decision"] = "<script>bad()</script>"
        page = self.render()
        for forbidden in (
            "https://",
            "http://",
            "<script src",
            "<img",
            "<script>bad()",
        ):
            self.assertNotIn(forbidden, page)
        self.assertIn("&lt;img", page)
        self.assertIn("Growth &amp; &lt;div&gt;cash", page)

    def test_no_stock_trades_flat_curve_and_halt(self):
        self.curve = [dict(row, v7=100, v6=100, spy=100) for row in self.curve]
        self.report["historical"] = False
        self.report["decisions"] = dict.fromkeys(self.report["decisions"], 0)
        self.report["selection"]["qualified"] = False
        self.report["costs"][1]["v7"].update(
            halted=True, stock_win_rate=None, stock_trades=0
        )
        page = self.render()
        for label in ("Snapshot membership", "Halted", "No V6", "—"):
            self.assertIn(label, page)
        self.assertNotIn("None", page)
        self.assertNotIn("nan%", page)

    def test_matched_spy_uses_completed_stocks_and_separate_diagnostics(self):
        summary = {
            "trades": 1100,
            "beat_rate": 0.47,
            "matched_spy_gap": 0.006,
            "exceptional_trades": 64,
            "exceptional_dates": 22,
            "exceptional_rate": 45 / 64,
            "exceptional_gap": -0.062,
        }
        self.report["completed"] = {
            "v6": summary,
            "v7": dict(summary, exceptional_gap=None),
        }
        self.report["diagnostics"] = {"fixed_50": self.report["costs"][1]["v6"]}
        page = self.render()
        for value in (
            "+0.60 pp",
            "−6.20 pp",
            "70.31%",
            "1,100",
            "47.00%",
            "50% of unused cash",
        ):
            self.assertIn(value, page)
        self.assertEqual(page.count("<details"), 2)
        self.assertNotIn("None", page)

    def test_cost_stress_matches_the_benchmark_by_fee(self):
        self.report["fixed_half_costs"] = [
            {"bps": 10, "total_return": 0.041, "drawdown": -0.19, "halted": False}
        ]
        page = self.render()
        self.assertIn("Fixed 50% allocation", page)
        self.assertIn("−1.90 pp", page)

    def test_missing_or_ambiguous_base_cost_is_not_silently_substituted(self):
        costs = self.report["costs"]
        for invalid in ([costs[0]], [costs[1], costs[1]]):
            self.report["costs"] = invalid
            with self.assertRaises(ValueError):
                self.render()
