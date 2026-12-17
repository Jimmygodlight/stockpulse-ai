"""The incumbent wins ties and insufficient evidence never changes the rule."""

import unittest
from copy import deepcopy

from v7.gate import choose, promotion


def summary(r):
    return {
        "total_return": r,
        "drawdown": -0.15,
        "halted": False,
        "unfilled": 0,
        "stock_trades": 700,
        "years": {"2022": r / 3, "2023": r / 3, "2024": r / 3},
    }


class GateTests(unittest.TestCase):
    def setUp(self):
        self.rows = {
            k: {"5": summary(a), "10": summary(b)}
            for k, a, b in [
                ("v6", 0.20, 0.18),
                ("cash", 0.25, 0.22),
                ("select", 0.29, 0.16),
                ("combined", 0.245, 0.185),
            ]
        }
        self.costs = [
            {"bps": bps, "v7": summary(0.28), "v6": summary(0.2), "spy": 0.22}
            for bps in (5, 10, 20)
        ]
        self.ci = {"v6": [0.01, 0.04], "spy": [0.01, 0.05]}

    def test_stronger_minimum_advantage_wins(self):
        self.assertEqual(choose(self.rows)["key"], "cash")
        self.assertTrue(choose(self.rows)["qualified"])
        self.rows["cash"]["10"]["years"].update({"2022": -0.02, "2023": -0.01})
        self.assertEqual(choose(self.rows)["key"], "combined")

    def test_v6_wins_ties_and_failed_checks(self):
        for change in (
            {"unfilled": 1},
            {"halted": True},
            {"drawdown": -0.20},
            {"stock_trades": 399},
            {"total_return": 0.2},
        ):
            rows = deepcopy(self.rows)
            for key in ("cash", "combined"):
                rows[key]["5"].update(change)
            decision = choose(rows)
            self.assertFalse(decision["qualified"])
            self.assertEqual(decision["key"], "v6")
            self.assertNotEqual(decision["challenger"], "v6")

    def test_missing_control_fills_block_promotion(self):
        winner = choose(self.rows)
        self.costs[0]["v6"]["unfilled"] = 1
        self.assertEqual(promotion(winner, self.costs, self.ci)["key"], "v6")
        self.rows["v6"]["10"]["unfilled"] = 1
        self.assertFalse(choose(self.rows)["qualified"])

    def test_specific_benchmark_failures_and_interval_limits(self):
        for row in self.costs:
            row["spy"] = 0.30
        gate = promotion(
            choose(self.rows), self.costs, {"v6": [-0.01, 0.005], "spy": [None, None]}
        )
        self.assertIn("SPY at 5, 10, 20 bp", " ".join(gate["reasons"]))
        self.assertIn("-1.00 to +0.50 pp", " ".join(gate["reasons"]))
        self.assertEqual(gate["key"], "v6")
        self.assertEqual(len(gate["reasons"]), 3)

    def test_forward_eligibility_requires_validation_cost_stress_and_uncertainty(self):
        winner = choose(self.rows)
        approved = promotion(winner, self.costs, self.ci)
        self.assertEqual(approved["key"], "cash")
        self.assertEqual(approved["decision"], "Eligible for paper testing")
        for change in (
            {"halted": True},
            {"total_return": 0.22},
            {"drawdown": -0.2},
            {"unfilled": 1},
        ):
            costs = deepcopy(self.costs)
            costs[-1]["v7"].update(change)
            self.assertEqual(promotion(winner, costs, self.ci)["key"], "v6")
        for bounds in ([None, None], [0, 0.08], [-0.01, 0.1]):
            for key in ("v6", "spy"):
                self.assertEqual(
                    promotion(winner, self.costs, {**self.ci, key: bounds})["key"], "v6"
                )
        self.assertEqual(
            promotion({**winner, "qualified": False}, self.costs, self.ci)["key"], "v6"
        )
        self.assertEqual(promotion(winner, self.costs[:2], self.ci)["key"], "v6")
