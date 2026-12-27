"""Pre-open recovery is a read-only check of the most recent permitted close."""

import json
import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory

from v8.recovery import pending


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.public = Path(folder.name)
        (self.public / "journal").mkdir()
        self.market = self.public / "market.json"
        self.model = self.public / "data.json"
        self.now = datetime.fromisoformat("2026-12-26T08:17:00+00:00")

    def record(self, day):
        paper = {"recorded": True, "asof": day}
        self.model.write_text(json.dumps({"asof": day, "paper": paper}))
        path = self.public / "journal" / f"{day}.json"
        path.write_text("frozen")
        return path

    def test_retry_only_the_missing_leg_after_christmas(self):
        self.assertEqual(pending(self.public, self.now), (True, True))
        self.market.write_text('{"asof":"2026-12-24","provider":"yahoo"}')
        self.assertEqual(pending(self.public, self.now), (False, True))
        self.record("2026-12-23")
        self.assertEqual(pending(self.public, self.now), (False, True))
        path = self.record("2026-12-24")
        self.assertEqual(pending(self.public, self.now), (False, False))
        for market in ["[]", "?", '{"asof":"2026-12-23"}']:
            self.market.write_text(market)
            self.assertEqual(pending(self.public, self.now), (True, False))
        self.assertEqual(path.read_text(), "frozen")

    def test_preview_or_missing_journal_is_not_a_frozen_decision(self):
        day = "2026-12-24"
        self.model.write_text(
            json.dumps({"asof": day, "paper": {"asof": day, "recorded": True}})
        )
        self.assertTrue(pending(self.public, self.now)[1])
        self.record(day)
        for paper in [
            None,
            {"asof": day, "recorded": False},
            {"asof": "2026-12-23", "recorded": True},
        ]:
            self.model.write_text(json.dumps({"asof": day, "paper": paper}))
            self.assertTrue(pending(self.public, self.now)[1])

    def test_never_retry_after_the_new_york_open_or_in_a_new_session(self):
        for stamp in ["2026-12-28T14:30Z", "2027-06-08T13:30Z", "2027-06-08T22:00Z"]:
            self.assertEqual(
                pending(self.public, datetime.fromisoformat(stamp)), (False, False)
            )
        for stamp in ["2026-12-28T14:29Z", "2027-06-08T13:29Z"]:
            self.assertEqual(
                pending(self.public, datetime.fromisoformat(stamp)), (True, True)
            )
        with self.assertRaises(ValueError):
            pending(self.public, self.now.replace(tzinfo=None))

    def test_recovery_schedule_is_independent_and_does_not_publish_empty_artifacts(
        self,
    ):
        workflow = (
            Path(__file__).resolve().parents[1] / ".github/workflows/stockpulse.yml"
        )
        prepare, publish = workflow.read_text().split("\n  publish:\n")
        self.assertIn("cron: '17 8 * * 2-6'", prepare)
        self.assertIn("if: github.event.schedule == '17 8 * * 2-6'", prepare)
        self.assertIn('python -m v8.recovery >> "$GITHUB_OUTPUT"', prepare)
        self.assertIn("steps.retry.outputs.market != 'false'", prepare)
        self.assertEqual(prepare.count("steps.retry.outputs.model != 'false'"), 2)
        self.assertIn(
            "if: steps.market.outcome == 'success' || steps.model.outcome == 'success'",
            prepare,
        )
        self.assertIn("needs.prepare.outputs.market != 'skipped'", publish)
        self.assertIn("needs.prepare.outputs.model != 'skipped'", publish)
