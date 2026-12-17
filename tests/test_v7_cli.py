import io
import json
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import pandas as pd

from tests.test_v6_strategy import history
from v7.__main__ import main
from v61.journal import SESSION


class CliTests(unittest.TestCase):
    def test_portable_snapshot_decision_and_protected_inputs(self):
        with TemporaryDirectory() as name, redirect_stdout(io.StringIO()):
            folder = Path(name)
            p, f = history("2025-08-15")
            market = pd.date_range(p.date.min(), p.date.max(), freq=SESSION)
            p[p.date.isin(market)].to_csv(folder / "us.csv", index=False)
            f.to_csv(folder / "filings.csv", index=False)
            args = ["--snapshot", name, "--output", str(folder / "v7")]
            main(args)
            with ZipFile(folder / "v7.zip") as z:
                self.assertIsNone(z.testzip())
                report = json.loads(z.read("report.json"))
                policy = json.loads(z.read("policy.json"))
                self.assertEqual(report["gate"]["key"], policy["key"])
                self.assertEqual(report["end"], policy["asof"])
                self.assertEqual(policy["key"], "v6")  # insufficient independent blocks
                self.assertIn("dashboard.html", z.namelist())
                self.assertIn("screen.csv", z.namelist())
                self.assertEqual(
                    report["fixed_half_costs"][0]["total_return"],
                    report["diagnostics"]["fixed_50"]["total_return"],
                )
                plan = pd.read_csv(io.BytesIO(z.read("allocation.csv")))
                self.assertTrue(
                    (plan[["stocks", "spy", "cash"]].sum(axis=1) - 1)
                    .abs()
                    .lt(1e-10)
                    .all()
                )
                self.assertFalse((plan[["stocks", "spy", "cash"]] < -1e-10).any().any())
                self.assertTrue(plan.date.ge("2025-01-01").all())
                self.assertIn("beat", pd.read_csv(io.BytesIO(z.read("latest.csv"))))
            with self.assertRaises(FileExistsError):
                main(args)
            missing = market[-25]
            p[p.date.isin(market) & (p.date != missing)].to_csv(
                folder / "us.csv", index=False
            )
            with self.assertRaisesRegex(ValueError, "SPY"):
                main(args[:-1] + [str(folder / "gap")])
            self.assertFalse((folder / "gap.zip").exists())
            (folder / "restored.json").write_text("{}")
            with self.assertRaisesRegex(ValueError, "historical"):
                main(args[:-1] + [str(folder / "wrong")])
