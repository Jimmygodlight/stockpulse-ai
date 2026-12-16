"""Point-in-time invariants for the V6.1 forecast and portfolio limits."""

import unittest

import numpy as np
import pandas as pd

from tests.test_v6_strategy import history
from v4.signals import prepare
from v6.strategy import market


class SelectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.prices, cls.filings = history("2025-08-01")
        cls.panel = prepare(cls.prices, cls.filings)

    def test_historical_removal_precedes_ranking(self):
        # The removed name can have both bars and financials in the snapshot.
        mask = np.ones_like(self.panel.eligible)
        mask[-100:, 0] = False
        changed = prepare(self.prices, self.filings, members=mask)
        self.assertTrue(changed.eligible[-101, 0])
        self.assertFalse(changed.eligible[-100, 0])
        self.assertEqual(changed.factors["growth"][-1, 0], 0)
        self.assertFalse(
            np.array_equal(changed.accounts[-1, 1:], self.panel.accounts[-1, 1:])
        )
        with self.assertRaises(ValueError):
            prepare(self.prices, self.filings, members=mask[1:])

    def test_calibration_only_learns_from_expired_holdings(self):
        from v61.selection import calibrate

        raw = np.full((100, 5), 0.57)
        ret = np.full_like(raw, -0.10)
        ret[0] = 0.1
        eligible = np.ones_like(raw, dtype=bool)
        eligible[1] = False
        calibrated = calibrate(raw, ret, eligible)
        np.testing.assert_equal(calibrated[:40], raw[:40])
        self.assertGreater(calibrated[40, 0], 0.57)
        self.assertEqual(calibrated[40, 0], calibrated[41, 0])
        self.assertLess(calibrated[-1, 0], 0.57)
        ret[60:] = 0.50
        np.testing.assert_equal(calibrated, calibrate(raw, ret, eligible))

    def test_allocation_caps_cover_overlapping_cohorts(self):
        from v61.selection import allocate

        p = self.panel
        prob = np.full_like(p.close, 0.62)
        scores = np.broadcast_to(np.arange(len(p.names)), prob.shape)
        picks = allocate(
            p, scores, np.ones_like(p.eligible), prob, prob, np.full_like(prob, 1 / 3)
        )
        self.assertGreater(len(picks), 500)
        picks["sector"] = picks.ticker.map(dict(zip(p.names, p.sector)))
        self.assertEqual(len(picks), len(picks.drop_duplicates(["date", "sector"])))
        self.assertLessEqual(picks.groupby("date").size().max(), 3)
        for field, limit in [("ticker", 0.025), ("sector", 0.20)]:
            aggregate = picks.pivot_table(
                index="date", columns=field, values="weight", aggfunc="sum"
            )
            weights = aggregate.reindex(p.dates).fillna(0).rolling(40).sum() / 40
            self.assertLessEqual(weights.max().max(), limit + 1e-9)

    def test_append_only_forecasts_and_control_match(self):
        from v6.strategy import baskets
        from v61.selection import generate

        short = self.prices[self.prices.date < "2025-01-01"]
        short_panel = prepare(short, self.filings)
        base, _ = generate(short_panel, short)
        all_picks, _ = generate(self.panel, self.prices)
        controls, _ = baskets(
            self.panel,
            self.prices,
            market(self.panel, self.prices),
            locked="volatility",
        )
        for k, ref in [("v4", "v4"), ("v6", "volatility")]:
            pd.testing.assert_frame_equal(all_picks[k], controls[ref])
        for key, orders in all_picks.items():
            pd.testing.assert_frame_equal(
                orders.loc[orders.date < "2025-01-01"], base[key], obj=key
            )
        self.assertTrue(
            any(not frame.ticker.equals(base["v6"].ticker) for frame in base.values())
        )

    def test_post_validation_only_signals_cannot_add_policy(self):
        from v61.selection import generate

        a = np.ones_like(self.panel.close) * 0.06
        a[self.panel.dates < "2025-01-01"] = 0
        books, _ = generate(self.panel, self.prices, extras={"events": a})
        self.assertNotIn("events", books)

    def test_rankings_compete_under_both_position_rules(self):
        from v61.selection import generate

        picks, _ = generate(self.panel, self.prices)
        self.assertIn("sector_base", picks)
        for key in (
            "edge_base",
            "sector_base",
            "confidence_base",
            "trend_base",
            "limits",
        ):
            fixed, _ = generate(self.panel, self.prices, locked=key)
            pd.testing.assert_frame_equal(picks[key], fixed[key])
            self.assertEqual(set(fixed), {"v4", "v6", key})

    def test_paper_reuses_frozen_cooldown_and_skips_missed_sessions(self):
        from v61.selection import allocate

        p = self.panel
        n = p.names[-1]
        scores = np.broadcast_to(np.arange(len(p.names)), p.close.shape)
        valid = np.ones_like(p.eligible)
        raw = np.full_like(p.close, 0.6)

        def latest(days):
            log = {
                p.dates[-1 - offset].date().isoformat(): [
                    {"ticker": n, "weight": 1 / 3}
                ]
                for offset in days
            }
            df = allocate(p, scores, valid, raw, raw, p.size, prior=log)
            return set(df.ticker)

        self.assertIn(n, latest([]))
        self.assertNotIn(n, latest([1]))
        self.assertNotIn(n, latest([10, 20, 30]))
        self.assertIn(n, latest([10, 20, 40]))

    def test_locked_event_policy_rejects_expired_scores(self):
        from v61.selection import generate

        a = np.ones_like(self.panel.close) * 0.01
        a[-1] = 0
        with self.assertRaisesRegex(ValueError, "active"):
            generate(
                self.panel,
                self.prices,
                extras={"events": a},
                locked="events_base",
                prior={k: {} for k in ["v4", "v6", "v61"]},
            )
