"""Cloud Run Job entry point. Publish only complete dashboard snapshots."""

import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from google.cloud import storage


def publish(folder, bucket):
    # Upload the HTML last. An incomplete upload never advertises a dashboard.
    page = folder / "index.html"
    if not page.is_file() or not (folder / "data.json").is_file():
        raise RuntimeError("Missing dashboard files")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    prefix = f"snapshots/{stamp}-{uuid4().hex}"
    files = sorted(p for p in folder.rglob("*") if p.is_file() and p != page)
    for path in [*files, page]:
        blob = bucket.blob(f"{prefix}/{path.relative_to(folder)}")
        blob.upload_from_filename(str(path), if_generation_match=0)
    print(f"Saved gs://{bucket.name}/{prefix}/")


def main():
    bucket = storage.Client().bucket(os.environ["RESULT_BUCKET"])
    subprocess.run(
        [
            sys.executable,
            "-m",
            "v3.universe",
            "--output",
            "history.csv",
            "--cache",
            "/tmp/bars",
            "--start",
            "2015-01-01",
        ],
        check=True,
    )
    folder = Path("results/v3")
    subprocess.run(
        [sys.executable, "-m", "v3", "history.csv", "--record", "--output", str(folder)],
        check=True,
    )
    publish(folder, bucket)


if __name__ == "__main__":
    main()
