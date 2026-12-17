"""Verify the public bundle, first recorded decisions and reproducible benchmarks."""

import contextlib
import io
import json
import sys
import unittest
from unittest.mock import patch

from v8 import __main__ as cli
from v8.history import history
from v8.paper import SEED

PUBLIC = cli.ROOT / "public"


class ReleaseTests(unittest.TestCase):
    def test_report_curves_track_both_published_cases(self):
        saved = json.loads((PUBLIC / "history.json").read_text())
        self.assertEqual(saved, history())
        for cohort in saved.values():
            self.assertEqual(len(cohort["dates"]), 488)
            case = cohort["costs"][0]
            self.assertEqual(case["bps"], 5)
            for name in ["spy", "v6", "v7"]:
                self.assertEqual(len(cohort[name]), len(cohort["dates"]))
                net = case[name] if name == "spy" else case[name]["total_return"]
                self.assertAlmostEqual(cohort[name][-1] / 10_000 - 1, net, places=6)

    def test_fallback_is_a_valid_dated_close(self):
        close = json.loads((PUBLIC / "data.json").read_text())
        self.assertEqual(close["asof"], close["dates"][-1])
        self.assertEqual(close["paper"]["asof"], close["asof"])
        self.assertEqual(len(close["dates"]), 253)
        self.assertEqual(len({s["ticker"] for s in close["stocks"]}), 503)
        for s in close["stocks"]:
            self.assertEqual(len(s["prices"]), 253)
            self.assertGreater(s["prices"][-1], 0)
        seed = json.loads(SEED.read_text())
        initial = [s for s in close["paper"]["signals"] if s["date"] == seed["date"]]
        self.assertEqual(
            [{k: s[k] for k in seed["v6"][0]} for s in initial], seed["v6"]
        )
        if close["asof"] == seed["date"]:
            self.assertIsNone(close["paper"]["winRate"])
            self.assertEqual(close["paper"]["closed"], 0)
            self.assertEqual(close["paper"]["pending"], 3)

    def test_refuse_to_overwrite_source_or_journal(self):
        for path in [
            "results/v8-journal/test.json",
            "results/v8-inputs/us.csv",
            "results/v8-inputs/filings.csv",
        ]:
            with (
                patch.object(sys, "argv", ["v8", "--output", path]),
                contextlib.redirect_stderr(io.StringIO()),
                self.assertRaises(SystemExit) as raised,
            ):
                cli.main()
            self.assertEqual(raised.exception.code, 2)
