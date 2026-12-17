import unittest
from types import SimpleNamespace

import numpy as np
import pandas as pd

from v7.selection import screen


class SelectionTests(unittest.TestCase):
    def setUp(self):
        days = pd.bdate_range("2024-01-02", periods=12)
        self.panel = SimpleNamespace(
            dates=days,
            names=np.array(list("ABCDE")),
            sector=np.array(list("XXXXY")),
            size=np.full((12, 5), 0.25),
            eligible=np.ones((12, 5), bool),
            factors={"growth": np.tile([1, 0.9, 0.8, 0.7, 0.6], (12, 1))},
            reports={k: np.ones((12, 5)) for k in ["roa", "growth"]},
        )
        self.f = SimpleNamespace(
            **{
                k: np.full((12, 5), v)
                for k, v in [
                    ("net", 0.02),
                    ("win", 0.52),
                    ("excess", 0.01),
                    ("beat", 0.51),
                ]
            }
        )
        self.anchors = pd.DataFrame(
            {"date": days[[0, 1, 10]], "ticker": ["A", "C", "A"], "weight": 0.25}
        )

    def test_keep_on_tie_and_small_gain(self):
        self.f.excess[:, 1] = 0.014
        self.f.excess[:, 4] = 0.2
        log = screen(self.panel, self.anchors, self.f)
        self.assertEqual(list(log.action), ["kept"] * 3)
        self.assertEqual(list(log.ticker), ["A", "C", "A"])
        self.assertEqual(list(log.weight), [0.25] * 3)

    def test_better_same_sector_pick_and_independent_cooldown(self):
        self.f.excess[:, 1] = 0.025
        self.f.net[:, 1] = 0.04
        self.f.excess[:, 4] = 0.2
        self.f.net[:, 4] = 0.3
        log = screen(self.panel, self.anchors, self.f)
        self.assertEqual(list(log.ticker), ["B", "C", "B"])
        self.assertEqual(list(log.action), ["replaced", "kept", "replaced"])
        self.assertEqual(log.iloc[0].anchor, "A")
        self.assertAlmostEqual(log.iloc[0].excess, 0.025)

    def test_preserve_budget_and_use_expected_dollars(self):
        self.panel.size[:, 1] = 0.05
        self.f.excess[:, 1] = 0.03
        self.f.net[:, 1] = 0.04
        self.assertEqual(screen(self.panel, self.anchors, self.f).iloc[0].ticker, "A")
        self.panel.size[:, 1] = 0.33
        row = screen(self.panel, self.anchors, self.f).iloc[0]
        self.assertEqual(row.ticker, "B")
        self.assertAlmostEqual(row.weight, 0.25)

    def test_reject_marginal_nonfinite_and_unavailable_candidates(self):
        for field, value in (
            ("win", 0.49),
            ("beat", 0.49),
            ("net", 0.004),
            ("excess", 0.002),
            ("excess", np.nan),
        ):
            with self.subTest(field=field):
                arr = getattr(self.f, field)
                old = arr.copy()
                arr[:] = value
                log = screen(self.panel, self.anchors, self.f)
                self.assertTrue(log.action.eq("rejected").all())
                self.assertEqual(log.weight.sum(), 0)
                self.assertTrue(log.ticker.isna().all())
                arr[:] = old
        self.panel.reports["growth"][:, :2] = np.nan
        self.panel.eligible[:, 2:] = False
        self.assertTrue(
            screen(self.panel, self.anchors, self.f).action.eq("rejected").all()
        )

    def test_future_data_does_not_change_previous_picks(self):
        before = screen(self.panel, self.anchors, self.f)
        self.f.net[10:] = 0
        after = screen(self.panel, self.anchors, self.f)
        pd.testing.assert_frame_equal(before.iloc[:2], after.iloc[:2])
        self.assertEqual(after.iloc[2].action, "rejected")
