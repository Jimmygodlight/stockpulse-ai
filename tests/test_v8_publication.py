"""Exercise the isolated daily publication boundary without network access."""

import hashlib
import json
import shutil
import subprocess
import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from v8 import publication as pub

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "v8/public"


def observation(day, picks, previous=None, *, captured_at=None, start="2026-12-16"):
    point = {
        "version": "8",
        "asof": start,
        "policy": "V6 volatility",
        "seed": "ae868ca6be98d39d3f6eb98499fdc7dc669d3d6f68b0072bfac2ad9558ae200e",
        "horizon": 40,
        "bps": 5,
        "date": day,
        "previous": previous,
        "captured_at": captured_at or day + "T22:00:00+00:00",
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

    def test_redigested_decision_must_still_be_captured_in_its_session(self):
        pub.collect("model", self.src, self.bundle)
        path = self.bundle / "decision.json"
        original = (self.dest / "data.json").read_bytes()
        for stamp in (
            "2026-12-18T15:59:59.999999-05:00",
            "2026-12-18T23:00:00",
            "2026-12-21T14:30:00Z",
        ):
            with self.subTest(stamp=stamp):
                point = observation(
                    self.day,
                    self.feed["picks"],
                    self.decision["previous"],
                    captured_at=stamp,
                )
                path.write_text(json.dumps(point))
                with self.assertRaises(ValueError):
                    pub.stage("model", self.bundle, self.dest)
                self.assertEqual((self.dest / "data.json").read_bytes(), original)
                self.assertFalse((self.journal / self.candidate.name).exists())
                self.assertEqual(self.staged(), [])

        # The capture timestamp controls admission, even when published later.
        point = observation(
            self.day,
            self.feed["picks"],
            self.decision["previous"],
            captured_at="2026-12-21T09:29:59.999999-05:00",
        )
        path.write_text(json.dumps(point))
        pub.stage("model", self.bundle, self.dest)
        frozen = self.journal / self.candidate.name
        with patch.object(pub, "_check_capture", side_effect=AssertionError):
            pub.stage("model", self.bundle, self.dest)
        self.assertEqual(frozen.read_bytes(), path.read_bytes())

    def test_capture_calendar_uses_conservative_cutoff_early_closes_and_dst(self):
        for day, stamp, allowed in (
            ("2026-03-06", "2026-03-06T21:00:00Z", True),
            ("2026-03-06", "2026-03-09T13:30:00Z", False),
            ("2026-10-30", "2026-11-02T14:29:59Z", True),
            ("2026-10-30", "2026-11-02T14:30:00Z", False),
            ("2026-11-26", "2026-11-26T22:00:00Z", False),
            ("2026-11-27", "2026-11-27T18:00:00Z", False),
            ("2026-11-27", "2026-11-27T21:00:00Z", True),
            ("2026-11-28", "2026-11-28T22:00:00Z", False),
            ("2026-07-02", "2026-07-06T13:29:59Z", True),
            ("2026-07-02", "2026-07-06T13:30:00Z", False),
        ):
            with self.subTest(day=day, stamp=stamp):
                captured = datetime.fromisoformat(stamp)
                if allowed:
                    pub._check_capture(day, captured)
                else:
                    with self.assertRaises(ValueError):
                        pub._check_capture(day, captured)

    def test_future_capture_rejected_even_inside_nominal_window(self):
        stamp = datetime.fromisoformat("2026-12-18T22:00:00Z")
        with patch.object(pub, "datetime", wraps=datetime) as clock:
            clock.now.return_value = datetime.fromisoformat("2026-12-18T21:59:59Z")
            with self.assertRaises(ValueError):
                pub._check_capture(self.day, stamp)

    def test_seed_date_cannot_be_rewritten_in_both_feed_and_decision(self):
        start = "2026-12-15"
        self.feed["paper"]["start"] = start
        (self.src / "data.json").write_text(json.dumps(self.feed))
        point = observation(
            self.day, self.feed["picks"], self.decision["previous"], start=start
        )
        self.candidate.write_text(json.dumps(point))
        pub.collect("model", self.src, self.bundle)
        with self.assertRaises(ValueError):
            pub.stage("model", self.bundle, self.dest)
        self.assertEqual(self.staged(), [])

    def test_same_close_can_upgrade_to_nasdaq_but_never_revert_to_yahoo(self):
        pub.collect("market", self.src, self.bundle)
        path = self.bundle / "market.json"
        backup = path.read_bytes()
        data = json.loads(backup)
        self.assertEqual(data.pop("provider"), "yahoo")
        del data["metadataAsOf"]
        data["stocks"] = [
            s for s in data["stocks"] if s["day"] is not None and "asof" not in s
        ]
        # A newer Yahoo fallback is acceptable, as is a rerun for that close.
        pub.stage("market", self.bundle, self.dest)
        pub.stage("market", self.bundle, self.dest)
        path.write_text(json.dumps(data))
        pub.stage("market", self.bundle, self.dest)
        official = self.dest / path.name
        self.assertEqual(official.read_bytes(), path.read_bytes())
        # An independent SPY quote must not turn Nasdaq equities into a fallback.
        data["benchmark"] = {
            "ticker": "SPY",
            "provider": "yahoo",
            "asof": data["asof"],
            "dates": data["dates"],
            "prices": [500] * len(data["dates"]),
        }
        path.write_text(json.dumps(data))
        pub.stage("market", self.bundle, self.dest)
        self.assertEqual(official.read_bytes(), path.read_bytes())
        staged = self.git("rev-parse", ":market.json")
        path.write_bytes(backup)
        with self.assertRaises(ValueError):
            pub.stage("market", self.bundle, self.dest)
        self.assertEqual(official.read_text(), json.dumps(data))
        self.assertEqual(self.git("rev-parse", ":market.json"), staged)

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
