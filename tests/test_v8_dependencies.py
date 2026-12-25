"""Offline checks for the two optional, independently locked environments."""

import re
import shutil
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]


class DependencyTests(unittest.TestCase):
    def test_optional_locks_require_exact_versions_and_wheel_hashes(self):
        for prefix, version in [("", "3.13"), ("deploy/", "3.12")]:
            with self.subTest(prefix=prefix):
                lock = (ROOT / (prefix + "requirements.lock")).read_text()
                self.assertIn(f"--python-version {version}", lock)
                pins = set()
                for row in lock.replace("\\\n", " ").splitlines():
                    if not row or row.startswith("#"):
                        continue
                    requirement, *hashes = row.split()
                    self.assertRegex(requirement, r"^[a-z0-9-]+==[a-z0-9.]+$")
                    name = requirement.split("==")[0]
                    self.assertNotIn(name, pins)
                    pins.add(name)
                    self.assertTrue(hashes)
                    for digest in hashes:
                        self.assertRegex(digest, r"^--hash=sha256:[a-f0-9]{64}$")
                sources = [ROOT / (prefix + "requirements.txt")]
                if prefix:
                    sources.append(ROOT / "requirements-forecast.txt")
                for source in sources:
                    for name in re.findall(
                        r"^([a-z][a-z0-9-]*)", source.read_text(), re.MULTILINE
                    ):
                        self.assertIn(name, pins)
                self.assertFalse(pins.intersection({"lightgbm", "pillow"}))
                if not prefix:
                    self.assertTrue(
                        {"a2a-sdk", "mcp", "google-cloud-agentidentitycredentials"}
                        <= pins
                    )

    def test_worker_installs_only_the_hashed_lock_and_runs_unprivileged(self):
        recipe = (ROOT / "deploy/Dockerfile").read_text()
        self.assertIn("FROM python:3.12-", recipe)
        self.assertIn("COPY requirements.lock .", recipe)
        self.assertIn(
            "--only-binary=:all: --require-hashes -r requirements.lock", recipe
        )
        self.assertIn("python -m pip check", recipe)
        self.assertIn("USER 65532:65532", recipe)


@unittest.skipUnless(shutil.which("bash"), "The optional Cloud Run setup uses Bash")
class StagingTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / "uploaded"
        self.files = [
            "deploy/Dockerfile",
            "deploy/requirements.lock",
            "deploy/refresh.py",
            "download_history.py",
            "v3/web/app.js",
            "v3/web/style.css",
            "v3/web/index.html",
            "v3/__init__.py",
            "v3/__main__.py",
            "v3/model.py",
            "v3/portfolio.py",
            "v3/site.py",
            "v3/universe.py",
            "forecast/__init__.py",
            "forecast/__main__.py",
            "forecast/features.py",
            "forecast/metrics.py",
            "forecast/models.py",
            "forecast/opening.py",
        ]
        for name in [*self.files, "deploy/setup.sh"]:
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, self.root / name)
        for name in ["forecast/debug.py", "v3/web/.env", "v3/web/backup.csv"]:
            (self.root / name).write_text("local fixture")

    def stage(self):
        # No real cloud executable, inherited credentials or network access.
        tools = self.root / "bin"
        tools.mkdir()
        for name in ["dirname", "mktemp", "mkdir", "cp", "rm"]:
            (tools / name).symlink_to(shutil.which(name))
        stub = tools / "gcloud"
        stub.write_text("""#!/bin/sh
case "$2 $3" in
    "billing projects") echo True ;;
    "builds submit") cp -R "$4" "$OUTPUT" && exit 73 ;;
esac
""")
        stub.chmod(0o700)
        return subprocess.run(
            [shutil.which("bash"), "deploy/setup.sh", "provision"],
            check=False,
            cwd=self.root,
            env={
                "PATH": str(tools),
                "TMPDIR": str(self.root),
                "OUTPUT": str(self.output),
                "PROJECT_ID": "offline-fixture",
                "ACCEPT_COSTS_FOR": "offline-fixture",
            },
            capture_output=True,
            text=True,
            timeout=10,
        )

    def test_build_context_contains_only_required_sources_and_lock(self):
        result = self.stage()
        self.assertEqual(result.returncode, 73, result.stderr)
        actual = {
            str(p.relative_to(self.output))
            for p in self.output.rglob("*")
            if p.is_file()
        }
        self.assertEqual(actual, {name.removeprefix("deploy/") for name in self.files})
        self.assertEqual(
            (self.output / "requirements.lock").read_bytes(),
            (ROOT / "deploy/requirements.lock").read_bytes(),
        )

    def test_linked_sources_stop_before_upload(self):
        asset = self.root / "v3/web/app.js"
        asset.unlink()
        asset.symlink_to(".env")
        result = self.stage()
        self.assertIn("v3/web/app.js", result.stderr)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.output.exists())
