"""Integrity checks for trusted model runs and portable, no-clobber exports."""

import hashlib
import os
import shutil
from datetime import date, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from v5.models import DEPTHS, ENGINES, SUFFIX


def digest(path):
    """Hash large CSVs or model files without reading them all into memory."""
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _day(value):
    if isinstance(value, datetime):
        value = value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        parsed = date.fromisoformat(value)
        if parsed.isoformat() == value:
            return parsed
    raise ValueError("Expected a YYYY-MM-DD date")


def validate_manifest(manifest, folder, asof, features):
    """Verify the entire ensemble before returning the ordered engines to load.

    A checksum detects damage. It cannot authenticate an untrusted model and
    manifest supplied together.
    """
    choice = manifest.get("choice") if isinstance(manifest, dict) else None
    if not isinstance(choice, dict) or not choice:
        raise ValueError("Missing model choice")
    if manifest.get("features") != list(features):
        raise ValueError("Incompatible model features or feature order")
    if _day(manifest.get("asof")) > _day(asof):
        raise ValueError("Snapshot predates model")

    engine = choice.get("engine")
    if engine not in (*ENGINES, "ensemble"):
        raise ValueError("Unsupported model engine")
    if type(choice.get("depth")) is not int or choice["depth"] not in DEPTHS:
        raise ValueError("Unsupported model depth")
    mix = choice.get("mix")
    if type(mix) not in (float, int) or mix not in (0, 0.5, 0.85):
        raise ValueError("Unsupported model mix")
    cutoff = choice.get("cutoff")
    if type(cutoff) not in (float, int) or not 0 <= cutoff <= 1:
        raise ValueError("Invalid high-score cutoff")

    engines = ENGINES if engine == "ensemble" else (engine,)
    hashes = manifest.get("hashes")
    if not isinstance(hashes, dict) or set(hashes) != set(engines):
        raise ValueError("Expected exactly one model hash per selected engine")
    folder = Path(folder)
    for name in engines:
        path = folder / f"{name}.{SUFFIX[name]}"
        if folder.is_symlink() or path.is_symlink() or not path.is_file():
            raise ValueError(f"Expected a regular model file for {name}")
        if hashes[name] != digest(path):
            raise ValueError(f"Model hash mismatch for {name}")

    return engines


def archive(folder):
    """Publish a complete, reproducible ZIP next to the run, without overwrites."""
    folder = Path(folder).absolute()
    if folder.is_symlink() or not folder.is_dir():
        raise ValueError("Expected a regular run directory")
    target = folder.with_name(folder.name + ".zip")
    # Linking the completed temporary file publishes atomically, even if
    # another export creates the target while we are still compressing.
    with TemporaryDirectory(dir=folder.parent) as tmp:
        staged = Path(tmp) / "archive.zip"
        with ZipFile(staged, "x") as output:
            for path in sorted(folder.rglob("*")):
                if path.is_symlink() or "\\" in path.name:
                    raise ValueError(f"Unsafe archive member {path.name!r}")
                if path.is_dir():
                    continue
                if not path.is_file():
                    raise ValueError(f"Expected a regular file for {path.name!r}")
                # Fixed timestamps ensure equal run contents yield equal ZIPs.
                info = ZipInfo(path.relative_to(folder).as_posix())
                info.compress_type = ZIP_DEFLATED
                info.file_size = path.stat().st_size
                with path.open("rb") as source, output.open(info, "w") as dest:
                    shutil.copyfileobj(source, dest)
        os.link(staged, target)
    return target
