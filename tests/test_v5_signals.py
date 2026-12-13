"""Regression tests for forecasting, point-in-time screens and matched evaluation."""

import io
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import pandas as pd

from v4.run import collect
from v5.diagnostics import paired_gain, rank_metrics
from v5.models import H, direction, eligible, extended_features, samples
from v5.research import basket, watchlist


def panel_fixture(days=220, n=100):
    shape = (days, n)
    rng = np.random.default_rng(123)
    return SimpleNamespace(
        dates=pd.bdate_range("2022-07-01", periods=days),
        close=rng.uniform(0.9, 1.1, shape),
        opening=rng.uniform(0.9, 1.1, shape),
        reports={"roa": np.ones(shape), "growth": np.ones(shape)},
        base=np.ones((*shape, 10)),
        eligible=np.ones(shape, bool),
        size=np.full(shape, 0.2),
        names=np.array([f"S{i}" for i in range(n)]),
        sector=np.arange(n),
        factors={"growth": np.full(shape, 0.8)},
    )


class ResearchSignals(unittest.TestCase):
    def test_training_excludes_missing_fundamentals(self):
        panel = panel_fixture()
        panel.reports["growth"][:, 0] = np.nan
        panel.reports["roa"][:, 1] = np.nan
        x = np.broadcast_to(np.arange(100)[None, :, None], (220, 100, 1))
        a, b = samples(panel, x, 200, universe=eligible(panel))
        self.assertEqual(a.shape, (16 * 98, 1))
        self.assertGreaterEqual(a.min(), 2)
        np.testing.assert_allclose(b.reshape(16, 98).mean(axis=1), 0, atol=1e-12)

    def test_audit_reports_actual_last_matured_exit(self):
        panel = panel_fixture()
        panel.eligible[150:] = False
        log = []
        samples(panel, panel.base, 200, universe=eligible(panel), audit=log)
        self.assertEqual(log[0]["last_exit"], str(panel.dates[140 + H].date()))
        self.assertEqual(log[0]["examples"], 1500)
        self.assertLess(log[0]["last_exit"], log[0]["first_signal"])

    def test_future_prices_cannot_change_past_features_or_direction(self):
        panel = panel_fixture()
        x = extended_features(panel, panel.base)
        before = direction(panel, x)
        self.assertTrue(np.isfinite(before[0][160]).all())
        panel.close[161:] = 10
        panel.opening[161:] = 2
        changed = extended_features(panel, panel.base)
        np.testing.assert_equal(changed[:161], x[:161])
        # Freeze features but move the close on the prediction day as well.
        # No trade maturing that day may enter this ridge fit.
        panel.close[160] = 20
        for first, second in zip(before, direction(panel, x)):
            np.testing.assert_allclose(first[:161], second[:161])

    def test_loaded_policy_parity_and_sector_ties(self):
        p = panel_fixture(11, 9)
        raw = np.ones((11, 9))
        p.sector[1] = p.sector[0]
        net, prob = np.full_like(raw, 0.02), np.full_like(raw, 0.52)
        net[:, 3] = -0.01
        prob[:, 4] = 0.49
        p.reports["growth"][:, 5] = np.nan
        raw[:, 6] = np.inf
        choice = {"mix": 0.85, "cutoff": 0.1, "defensive": False}
        screen = (net, prob)
        w = watchlist(p, raw[-1], choice, screen)
        self.assertEqual(w.ticker.tolist(), ["S0", "S1", "S2", "S7", "S8"])
        self.assertTrue(w.high_score.all())
        picks = basket(p, raw, 0.85, 0, 11, screen)
        self.assertEqual(
            picks.ticker.tolist(), ["S0", "S2", "S7", "S1", "S8", "S0", "S2", "S7"]
        )
        self.assertEqual(picks.date.iloc[-1], p.dates[H // 4])
        self.assertTrue(
            watchlist(p, raw[-1], dict(choice, defensive=True), screen).empty
        )

    def test_rank_comparison_ignores_missing_and_flat(self):
        score = np.array([[1, 2, 3, 4, 5, np.nan], [2] * 6, [1, 2, 3, 4, 5, 6]])
        returns = np.array([[0, 0.1, 0.2, 0.3, 0.4, 1], [0] * 6, [np.nan] * 6])
        stats = rank_metrics(score, returns)
        self.assertAlmostEqual(stats["rank_ic"], 1.0)
        self.assertAlmostEqual(stats["spread"], 0.4)
        self.assertEqual(stats["rank_days"], 1)
        self.assertIsNone(rank_metrics(score[:1], returns[2:])["rank_ic"])

    def test_paired_blocks_match_and_suppress_sparse(self):
        run = {
            "curve": [{"date": i, "value": 10 + i} for i in range(21)],
            "trades": [{"exit_date": i, "pnl": (-1) ** i} for i in range(1, 21)],
        }
        self.assertEqual(
            paired_gain(run, run, 4), {"return_gap": [0, 0], "win_gap": [0, 0]}
        )
        self.assertEqual(paired_gain(run, run)["win_gap"], [None, None])
        with self.assertRaises(ValueError):
            paired_gain(run, dict(run, curve=run["curve"][1:]), 3)

    def test_refresh_uses_separate_destination(self):
        with patch("v4.run.run_module") as call, redirect_stdout(io.StringIO()):
            prices, filings = collect(True, Path("snapshot"))
        self.assertEqual(call.call_args_list[0].args[-2:], ("--output", prices))
        self.assertEqual(call.call_args_list[1].args[-2:], ("--prompt", "--refresh"))
        self.assertEqual(call.call_args_list[2].args[-2:], ("--output", filings))
        self.assertEqual(prices, Path("snapshot/us.csv"))
        self.assertEqual(filings, Path("snapshot/filings.csv"))
