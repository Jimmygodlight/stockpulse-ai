import unittest
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

import numpy as np

from v5.__main__ import score
from v5.models import ENGINES, FEATURES, SUFFIX, fit, predict, reload_model, samples
from v5.research import select


class ResearchTests(unittest.TestCase):
    def test_maturity(self):
        x = np.random.default_rng(9).random((220, 120, 3))
        p = SimpleNamespace(
            close=x[:, :, 0].copy() + 1,
            opening=x[:, :, 1].copy() + 1,
            eligible=np.ones(x.shape[:2], bool),
        )
        before = samples(p, x, 160)
        p.close[160:] = 99
        p.opening[160:] = 42
        x[160:] = 55
        after = samples(p, x, 160)
        for a, b in zip(before, after):
            np.testing.assert_array_equal(a, b)
        self.assertEqual(len(after[1]), 1440)

    def test_risk_gates(self):
        ok = {
            "id": "a",
            "trades": 250,
            "drawdown": -0.19,
            "halted": False,
            "total_return": 0.1,
            "objective": 1,
        }
        rejected = [
            dict(ok, objective=2, **change)
            for change in [
                {"trades": 249},
                {"drawdown": -0.20},
                {"halted": True},
                {"total_return": 0},
            ]
        ]
        self.assertEqual(select(rejected + [ok]), ok)
        with self.assertRaises(ValueError):
            select(rejected)

    def test_hash_before_load(self):
        import pandas as pd

        panel = SimpleNamespace(dates=pd.date_range("2026-01-01", periods=1))
        with TemporaryDirectory() as tmp:
            (Path(tmp) / "cat.cbm").write_bytes(b"broken")
            with self.assertRaisesRegex(ValueError, "hash mismatch"):
                score(
                    panel,
                    None,
                    Path(tmp),
                    {
                        "choice": {
                            "engine": "cat",
                            "depth": 5,
                            "mix": 0.5,
                            "cutoff": 0.7,
                        },
                        "features": FEATURES,
                        "asof": "2026-01-01",
                        "hashes": {"cat": "invalid"},
                    },
                )

    @unittest.skipUnless(
        all(find_spec(pkg) for pkg in ("lightgbm", "xgboost", "catboost")),
        "install requirements-v5",
    )
    def test_native_roundtrip(self):
        x = np.random.default_rng(42).random((1100, 4))
        with TemporaryDirectory() as tmp:
            for engine in ENGINES:
                with self.subTest(engine=engine):
                    path = Path(tmp) / ("model." + SUFFIX[engine])
                    before = fit(engine, 3, (x, x[:, 1]), x[:10], path)
                    np.testing.assert_allclose(
                        before,
                        predict(engine, reload_model(engine, 3, path), x[:10]),
                        atol=1e-7,
                    )
