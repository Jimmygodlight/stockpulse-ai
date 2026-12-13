"""The offline V6 report should be safe to view with user-supplied inputs."""

import tempfile
import unittest
from pathlib import Path

from v6.dashboard import dashboard


class DashboardTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        (self.folder / "curve.csv").write_text(
            "date,v4,v6,spy\n2025-01-02,100,100,100\n"
            "2025-01-03,98,94,90\n2025-01-06,107,112,110\n"
        )
        (self.folder / "latest.csv").write_text(
            "ticker,sector,weight,score,win_estimate,growth,roa,signal_date\n"
            "NA,<img onerror=bad>,0.4,0.78,0.56,0.1234,,2025-01-07\n"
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
            "policy": "Momentum & quality",
            "v4": baseline,
            "v6": dict(baseline, total_return=0.12, drawdown=-0.06, win_rate=0.58),
            "intervals": {"return_gap": [-0.03, 0.09], "win_gap": [-0.05, 0.1]},
            "costs": [{"bps": 10, "v4": 0.06, "v6": 0.11, "spy": 0.099}],
            "candidates": [dict(baseline, label="<script>", qualified=True)],
            "events": {"matched_events": 21, "covered_stock_days": 2012},
            "regime": "Risk <on>",
            "liquidation_return": {"v6": 0.1543, "v4": 0.18},
        }

    def render(self):
        dashboard(self.folder, self.report)
        return (self.folder / "dashboard.html").read_text(encoding="utf-8")

    def test_offline_comparison_and_escaped_inputs(self):
        html = self.render()
        self.assertEqual(html.count("<polyline"), 6)
        self.assertIn('for="dd"', html)
        self.assertIn("−10.00%", html)  # SPY drawdown
        self.assertIn("+2.00 pp vs SPY", html)
        self.assertIn("+5.00 pp", html)
        self.assertIn("+8.00 pp", html)
        self.assertIn("−3.00 pp to +9.00 pp", html)
        self.assertIn("10 bp", html)
        self.assertIn("63.64%", html)
        self.assertIn("15.43% for V6", html)
        self.assertIn("2022–24", html)
        self.assertIn("survivorship bias", html)
        self.assertIn("21 events matched across 2,012 stock days", html)
        self.assertIn("2025-01-07", html)
        self.assertIn(">NA</th>", html)
        self.assertIn("12.34%", html)
        self.assertIn("Momentum &amp; quality", html)
        self.assertIn("Risk &lt;on&gt;", html)
        self.assertIn("&lt;script&gt;", html)
        self.assertIn("&lt;img onerror=bad&gt;", html)
        for forbidden in ("<script", "<img", "https://", "http://"):
            self.assertNotIn(forbidden, html)

    def test_liquidation_reverses_comparison(self):
        self.report["liquidation_return"] = {"v6": 0.07, "v4": 0.06}
        self.report["v6"].update(
            exceptional_start="2025-01-03", exceptional_end="2025-01-05"
        )
        html = self.render()
        self.assertLess(html.index("SPY beat both"), html.index("Portfolio history"))
        self.assertIn("V6 vs SPY &nbsp; −3.00 pp", html)
        self.assertIn("2025-01-05", html)

    def test_missing_estimates_empty_signals_and_flat_equity(self):
        (self.folder / "latest.csv").write_text("")
        (self.folder / "curve.csv").write_text(
            "date,v4,v6,spy\n2025-01-02,100,100,100\n2025-01-03,100,100,100\n"
        )
        self.report.update(intervals=None, events=None)
        self.report["v6"].update(halted=True, win_rate=None, sharpe=None, trades=0)
        html = self.render()
        self.assertIn("No qualifying stocks", html)
        self.assertIn("No external event data", html)
        self.assertIn("V6 stopped opening", html)
        self.assertIn(">—</td>", html)
        self.assertNotIn("None", html)
        self.assertNotIn("nan%", html)
