"""Keep private files out of the index, even when content scans find no key."""

import subprocess
import unittest
from fnmatch import fnmatchcase
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
FORBIDDEN = (
    ".env",
    ".env.*",
    "*.env",
    ".envrc",
    "*.key",
    "*.pem",
    "*.p12",
    "*.pfx",
    ".netrc",
    ".npmrc",
    "id_rsa",
    "id_ed25519",
    "*service-account*.json",
    "*credentials*.json",
    "stockpulse-practice*.json",
    "stockpulse-practice*.csv",
    "stockpulse-screen-*.csv",
    "stockpulse-comparison-*.csv",
)


def private_file(path):
    for part in PurePosixPath(path).parts:
        if part != ".env.example" and any(
            fnmatchcase(part.lower(), pattern) for pattern in FORBIDDEN
        ):
            return True
    return False


class PrivateFileTests(unittest.TestCase):
    def test_private_names_and_templates(self):
        for name in (
            "local/.env",
            ".ENV.prod",
            "dev/test.ENV",
            "tmp/.env.dev/file",
            "data/StockPulse-Practice (1).json",
            "auth/Client-Credentials.json",
        ):
            self.assertTrue(private_file(name))
        for name in ("config/.env.example", "v8/public/data.json", "v8/notes.py"):
            self.assertFalse(private_file(name))

    @unittest.skipUnless((ROOT / ".git").exists(), "requires a Git checkout")
    def test_index_and_ignore_rules(self):
        # git ls-files catches forced additions. Never print a private filename
        # or open its contents, even when a CI run fails.
        files = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT)
        total = sum(
            private_file(path.decode("utf-8", "surrogateescape"))
            for path in files.split(b"\0")
            if path
        )
        self.assertEqual(
            total, 0, "Private files in Git. Check your index before publishing."
        )
        examples = [("local/" + p.replace("*", "test")).encode() for p in FORBIDDEN]
        ignored = subprocess.check_output(
            ["git", "check-ignore", "--no-index", "-z", "--stdin"],
            cwd=ROOT,
            input=b"\0".join(examples) + b"\0",
        )
        self.assertEqual(set(ignored.split(b"\0")[:-1]), set(examples))
