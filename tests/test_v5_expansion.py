"""Maturity, overlap weights, reproducibility and backward compatibility."""

import io
import json
import unittest
from contextlib import redirect_stdout
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import pandas as pd

from v5 import expansion as exp
from v5.__main__ import score
from v5.artifacts import digest
from v5.models import EXTENDED, H, eligible, samples


def panel_fixture(n=1500, stocks=12):
    shape = (n, stocks)
    panel = SimpleNamespace(
        dates=pd.bdate_range("2015-01-01", periods=n),
        close=np.full(shape, 100.0),
        opening=np.full(shape, 100.0),
        eligible=np.ones(shape, bool),
        reports={"roa": np.ones(shape), "growth": np.ones(shape)},
        names=np.arange(stocks),
        sector=np.arange(stocks),
        size=np.full(shape, 0.3),
        factors={"growth": np.full(shape, 0.8)},
    )
    panel.close[:, ::2] = 101.0
    x = np.random.default_rng(9).normal(size=(*shape, len(EXTENDED))).astype("float32")
    return panel, x


class ExpansionTests(unittest.TestCase):
    def test_weighted_history_and_final_refit(self):
        panel, x = panel_fixture(2520)
        log = []
        _, y, w = samples(
            panel, x, 2520, window=None, stride=1, weighted=True, audit=log, wins=True
        )
        self.assertEqual(log[0]["sessions"], 2520 - H)
        self.assertIsNone(log[0]["first_signal"])
        self.assertEqual(log[0]["last_exit"], str(panel.dates[-1].date()))
        self.assertAlmostEqual(w[0], 0.05)
        self.assertAlmostEqual(w[-1], 0.1)
        np.testing.assert_equal(y.reshape(-1, 12)[0], np.tile([0.5, -0.5], 6))
        _, old = samples(panel, x, 2520)
        _, daily = samples(panel, x, 2520, stride=1)
        self.assertEqual(len(daily), len(old) * 10)
        self.assertGreater(len(y), len(daily))

    def test_forward_change_cannot_leak_into_dense_targets_or_weights(self):
        panel, x = panel_fixture()
        panel.reports["growth"][:, 0] = np.nan

        def sample():
            return samples(
                panel,
                x,
                1400,
                universe=eligible(panel),
                window=None,
                stride=1,
                weighted=True,
            )

        before = sample()
        panel.close[1400:] = 1000
        panel.opening[1400:] = 500
        x[1400:] = 30
        after = sample()
        self.assertEqual(len(before[1]), (1400 - H) * 11)
        for a, b in zip(before, after):
            np.testing.assert_equal(a, b)
        with self.assertRaises(ValueError):
            samples(panel, x, 1501)

    def test_no_implicit_etf_fallback(self):
        p, x = panel_fixture()
        self.assertEqual(
            [len(exp.names(n)) for n in (exp.CONTROL, exp.FACTORS, exp.CONTEXT)],
            [21, 28, 33],
        )
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            exp.train(p, x, exp.CONTEXT, 1300, 1, [])
        with self.assertRaisesRegex(ValueError, "Unknown"):
            exp.names("best")
        with self.assertRaisesRegex(ValueError, "ETF data"):
            exp.augment(p, None, x, exp.CONTEXT, None)

    def test_cutoff_is_saved_before_replay_and_control_kept_separate(self):
        with TemporaryDirectory() as td:
            folder = Path(td)
            p, x = panel_fixture()
            leader = {"id": exp.DAILY, "cutoff": 0.65, "objective": 0.6}
            reference = {"id": exp.CONTROL, "cutoff": 0.67, "objective": 0.7}

            def verify(*args):
                self.assertEqual(
                    json.loads((folder / "selection.json").read_text()), leader
                )
                self.assertEqual(args[3], 1300)

            audit = {exp.DAILY: [], exp.CONTROL: []}
            output = {exp.DAILY: None, exp.CONTROL: None}
            result = ([reference, leader], leader, 1300, output, audit)
            with (
                patch.object(exp, "compare", return_value=result),
                patch.object(exp, "predict_years", side_effect=verify) as predict,
                redirect_stdout(io.StringIO()),
            ):
                exp.experiment(p, None, x, None, folder, 1)
            self.assertEqual(predict.call_count, 2)

    @unittest.skipUnless(find_spec("xgboost"), "install requirements-v5")
    def test_refit_and_loaded_watchlist(self):
        p, x = panel_fixture()
        screen = (np.full(p.close.shape, 0.1), np.full(p.close.shape, 0.65))
        with TemporaryDirectory() as td:
            root = Path(td)
            path = root / "xgb.ubj"
            model, summary = exp.refit(p, x, exp.DAILY_WINS, 1, p.close, False)
            model.save_model(str(path))
            manifest = {
                "version": "5.1+",
                "features": EXTENDED,
                "choice": {**exp.POLICY, "id": exp.DAILY_WINS, "cutoff": 0.7},
                "horizon": H,
                "bps": 5,
                "asof": str(p.dates[-1].date()),
                "hashes": {"xgb": digest(path)},
            }
            self.assertEqual(
                summary["final_examples"], 10 * summary["baseline_examples"]
            )
            ranks = score(p, x, root, manifest, screen)
            np.testing.assert_allclose(
                ranks.forecast, model.predict(x[-1])[ranks.ticker]
            )
            manifest["choice"]["mix"] = 0.5
            with self.assertRaisesRegex(ValueError, "Unsupported"):
                score(p, x, root, manifest, screen)


class RefreshTests(unittest.TestCase):
    def test_expanded_refresh_uses_long_prices_and_matching_context(self):
        from contextlib import chdir
        from datetime import date

        from v5.__main__ import main

        with TemporaryDirectory() as tmp, chdir(tmp):

            def fake_download(fresh, folder, *, start):
                self.assertTrue(fresh)
                self.assertEqual(start, "2010-01-01")
                bars, reports = folder / "us.csv", folder / "filings.csv"
                bars.write_text("date\n2010-01-04\n2026-12-10\n")
                reports.write_text("filing")
                return bars, reports

            with (
                patch("sys.argv", ["v5", "--expand", "--refresh"]),
                patch("v4.run.collect", side_effect=fake_download),
                patch(
                    "v5.context.collect_context", side_effect=OSError("offline")
                ) as download,
                self.assertRaisesRegex(OSError, "offline"),
                redirect_stdout(io.StringIO()),
            ):
                main()
            self.assertEqual(
                download.call_args.args[1:], (date(2010, 1, 4), date(2026, 12, 11))
            )
            self.assertFalse(Path("us.csv").exists())

    def test_resume_snapshot_without_downloading(self):
        from v5.__main__ import main

        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            paths = [root / name for name in ("us.csv", "filings.csv", "etfs.csv")]
            for path in paths:
                path.touch()
            argv = ["v5", "--expand", "--snapshot", tmp, "--jobs", "6"]
            with (
                patch("sys.argv", argv),
                patch("v4.run.collect") as download,
                patch("v5.__main__.digest", return_value="abc") as hashed,
                patch(
                    "v5.__main__.read_panel", side_effect=ValueError("read local")
                ) as read,
                self.assertRaisesRegex(ValueError, "read local"),
                redirect_stdout(io.StringIO()),
            ):
                main()
            download.assert_not_called()
            read.assert_called_once_with(*paths[:2])
            self.assertEqual([c.args[0] for c in hashed.call_args_list], paths)
