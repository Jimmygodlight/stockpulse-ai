"""Exercise the isolated daily publication boundary without network access."""

import hashlib
import json
import shutil
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from v8 import publication as pub

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "v8/public"


def observation(day, picks, previous=None):
    point = {
        "version": "8",
        "asof": "2026-12-16",
        "policy": "V6 volatility",
        "seed": "ae868ca6be98d39d3f6eb98499fdc7dc669d3d6f68b0072bfac2ad9558ae200e",
        "horizon": 40,
        "bps": 5,
        "date": day,
        "previous": previous,
        "captured_at": day + "T22:00:00+00:00",
        "v6": picks,
    }
    encoded = json.dumps(point, sort_keys=True).encode()
    return {**point, "sha256": hashlib.sha256(encoded).hexdigest()}


class WorkflowTests(unittest.TestCase):
    def test_write_permission_and_provider_access_are_separate(self):
        workflow = (ROOT / ".github/workflows/stockpulse.yml").read_text()
        prepare, publish = workflow.split("\n  publish:\n")
        self.assertIn("contents: read", prepare)
        self.assertNotIn("contents: write", prepare)
        self.assertNotIn("git push", prepare)
        self.assertIn("contents: write", publish)
        self.assertNotIn("secrets.", publish)
        self.assertNotIn("pip install", publish)
        self.assertRegex(
            prepare,
            r"run: \|\n\s*python -m pip install --only-binary=:all: --require-hashes",
        )
        self.assertIn("digest-mismatch: error", publish)
        self.assertIn(
            "steps.current.outputs.commit != needs.prepare.outputs.base", publish
        )
        self.assertIn("push origin HEAD:refs/heads/v8-data", publish)
        self.assertEqual(workflow.count("persist-credentials: false"), 4)
        self.assertEqual(workflow.count("github.token"), 1)


@unittest.skipUnless(shutil.which("node"), "The dashboard validators require Node.js")
class PublicationTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.dest, self.src, self.bundle = (root / d for d in ("dest", "src", "bundle"))
        self.dest.mkdir()
        self.src.mkdir()
        for name in ("market.json", "data.json"):
            shutil.copyfile(PUBLIC / name, self.src / name)
        self.feed = json.loads((self.src / "data.json").read_text())
        self.day = self.feed["asof"]
        self.journal = self.dest / "journal"
        self.journal.mkdir()
        previous = observation("2026-12-17", [])
        (self.journal / "2026-12-17.json").write_text(json.dumps(previous))
        self.decision = observation(self.day, self.feed["picks"], previous["sha256"])
        (self.src / "journal").mkdir()
        self.candidate = self.src / "journal" / f"{self.day}.json"
        self.candidate.write_text(json.dumps(self.decision))
        # Simulate a fresh checkout of the data branch with an older snapshot.
        for name in ("market.json", "data.json"):
            data = json.loads((self.src / name).read_text())
            data["asof"] = "2026-12-17"
            (self.dest / name).write_text(json.dumps(data))
        self.git("init", "-q")
        self.git("add", ".")
        self.git(
            "-c",
            "user.email=test@example.com",
            "-c",
            "user.name=test",
            "commit",
            "-qm",
            "Fixture",
        )

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.dest, text=True).strip()

    def staged(self):
        return self.git("diff", "--cached", "--name-only").splitlines()

    def test_only_expected_files_transfer_and_same_day_rerun_is_idempotent(self):
        (self.src / "journal" / "other.json").write_text("{}")
        (self.src / "unrelated").write_text("local file")
        for kind in ("market", "model"):
            pub.collect(kind, self.src, self.bundle)
        self.assertEqual(
            {p.name for p in self.bundle.iterdir()},
            {"market.json", "data.json", "decision.json"},
        )
        (self.bundle / "extra.txt").write_text("extra")
        for kind in ("market", "model", "model"):
            pub.stage(kind, self.bundle, self.dest)
        self.assertEqual(
            self.staged(), ["data.json", f"journal/{self.day}.json", "market.json"]
        )
        self.assertFalse((self.dest / "extra.txt").exists())

    def test_bad_model_does_not_prevent_independent_market_publication(self):
        self.candidate.write_text(json.dumps({**self.decision, "previous": None}))
        for kind in ("model", "market"):
            pub.collect(kind, self.src, self.bundle)
        with self.assertRaises(ValueError):
            pub.stage("model", self.bundle, self.dest)
        pub.stage("market", self.bundle, self.dest)
        self.assertEqual(self.staged(), ["market.json"])
        self.assertFalse((self.journal / self.candidate.name).exists())

    def test_existing_decision_must_be_byte_for_byte_unchanged(self):
        pub.collect("model", self.src, self.bundle)
        frozen = self.journal / self.candidate.name
        original = json.dumps(self.decision, indent=2)
        frozen.write_text(original)
        with self.assertRaises(ValueError):
            pub.stage("model", self.bundle, self.dest)
        self.assertEqual(frozen.read_text(), original)
        self.assertEqual(self.staged(), [])

    def test_stale_or_incomplete_market_never_replaces_published_data(self):
        pub.collect("market", self.src, self.bundle)
        path = self.bundle / "market.json"
        original = (self.dest / path.name).read_bytes()
        data = json.loads(path.read_text())
        for edit in ({"asof": "2026-12-16"}, {"stocks": []}):
            path.write_text(json.dumps({**data, **edit}))
            with self.assertRaises(ValueError):
                pub.stage("market", self.bundle, self.dest)
            self.assertEqual((self.dest / path.name).read_bytes(), original)
        self.assertEqual(self.staged(), [])

    def test_reject_undeclared_output_before_upload(self):
        path = self.src / "data.json"
        path.write_text(json.dumps({**self.feed, "internal": "not a public field"}))
        with self.assertRaises(ValueError):
            pub.collect("model", self.src, self.bundle)
        self.assertFalse((self.bundle / "data.json").exists())

    def test_model_still_publishes_when_market_validation_fails(self):
        for kind in ("model", "market"):
            pub.collect(kind, self.src, self.bundle)
        (self.bundle / "market.json").write_text("unavailable")
        with self.assertRaises(ValueError):
            pub.stage("market", self.bundle, self.dest)
        pub.stage("model", self.bundle, self.dest)
        self.assertEqual(self.staged(), ["data.json", f"journal/{self.day}.json"])

    def test_symlinks_and_over_limit_files_are_refused(self):
        pub.collect("market", self.src, self.bundle)
        path = self.bundle / "market.json"
        path.unlink()
        path.symlink_to(self.src / path.name)
        with self.assertRaises(ValueError):
            pub.stage("market", self.bundle, self.dest)
        path.unlink()
        with path.open("wb") as out:
            out.truncate(64 * 1024 * 1024)
        with self.assertRaises(ValueError):
            pub.stage("market", self.bundle, self.dest)
        self.assertEqual(self.staged(), [])
