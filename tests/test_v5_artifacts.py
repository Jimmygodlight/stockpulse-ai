import hashlib
import json
import os
import unittest
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from v5.artifacts import archive, digest, validate_manifest
from v5.models import ENGINES, SUFFIX


class ArtifactsTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.run = self.root / "run.1"
        self.run.mkdir()
        self.weights = self.run / "cat.cbm"
        self.weights.write_bytes(b"model")
        self.manifest = {
            "choice": {"engine": "cat", "depth": 5, "mix": 0.85, "cutoff": 0.6},
            "asof": "2026-01-02",
            "features": ["a", "b"],
            "hashes": {"cat": hashlib.sha256(b"model").hexdigest()},
        }

    def verify(self):
        return validate_manifest(self.manifest, self.run, date(2026, 1, 3), ["a", "b"])

    def test_published_model(self):
        folder = Path(__file__).resolve().parents[1] / "evaluation/v5"
        manifest = json.loads((folder / "model.json").read_text(encoding="utf-8"))
        engines = validate_manifest(
            manifest, folder, manifest["asof"], manifest["features"]
        )
        self.assertEqual(engines, ("cat",))

    def test_snapshot_and_schema(self):
        self.assertEqual(self.verify(), ("cat",))
        for change in [
            {"asof": "2026-01-04"},
            {"asof": "2026-02-30"},
            {"features": ["b", "a"]},
            {"choice": None},
            {"hashes": {}},
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                validate_manifest(
                    self.manifest | change, self.run, "2026-01-03", ["a", "b"]
                )
        for key, value in [
            ("engine", "../cat"),
            ("depth", "5"),
            ("mix", False),
            ("mix", 0.9),
            ("cutoff", float("nan")),
            ("cutoff", 1.1),
        ]:
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                choice = self.manifest["choice"] | {key: value}
                validate_manifest(
                    self.manifest | {"choice": choice},
                    self.run,
                    "2026-01-03",
                    ["a", "b"],
                )

    def test_ensemble_checks_every_file(self):
        self.manifest["choice"]["engine"] = "ensemble"
        for name in ENGINES:
            path = self.run / f"{name}.{SUFFIX[name]}"
            path.write_bytes(name.encode())
            self.manifest["hashes"][name] = digest(path)
        self.assertEqual(self.verify(), ENGINES)
        self.weights.write_bytes(b"modified")
        with self.assertRaisesRegex(ValueError, "hash mismatch"):
            self.verify()

    def test_no_clobber_and_reproducible_zip(self):
        copy = self.root / "copy"
        copy.mkdir()
        (copy / "cat.cbm").write_bytes(b"model")
        os.utime(self.weights, (0, 0))
        first = archive(self.run)
        self.assertEqual(first, self.root / "run.1.zip")
        self.assertEqual(digest(first), digest(archive(copy)))
        self.weights.write_bytes(b"changed")
        with self.assertRaises(FileExistsError):
            archive(self.run)
        with ZipFile(first) as exported:
            self.assertEqual(exported.namelist(), ["cat.cbm"])
            self.assertEqual(exported.read("cat.cbm"), b"model")

    def test_reject_symlink_and_cleanup(self):
        other = self.weights.rename(self.root / "secret")
        try:
            self.weights.symlink_to(other)
        except OSError as error:
            self.skipTest(f"Creating symlinks unavailable: {error}")
        with self.assertRaises(ValueError):
            self.verify()
        with self.assertRaises(ValueError):
            archive(self.run)
        self.assertEqual(set(self.root.iterdir()), {other, self.run})
