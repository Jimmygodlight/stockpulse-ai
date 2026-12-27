"""Move only dated public data between the read-only and publishing jobs.

The publisher uses the Python standard library and the repository's own
browser validators. Never import code from a downloaded feed or cache.
"""

import argparse
import hashlib
import json
import subprocess
from datetime import UTC, date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SNAPSHOTS = {"model": "data.json", "market": "market.json"}
PUBLIC_FIELDS = {
    "model": {"asof", "filingsAsOf", "dates", "market", "stocks", "picks", "paper"},
    "market": {"asof", "dates", "stocks", "provider", "metadataAsOf", "benchmark"},
    "decision": {
        "version",
        "policy",
        "asof",
        "seed",
        "horizon",
        "bps",
        "date",
        "previous",
        "captured_at",
        "v6",
        "sha256",
    },
}
DECISION_LIMIT = 16 * 1024
FEED_LIMIT = 32 * 1024 * 1024
VALIDATE = """
import { readFileSync } from 'node:fs'
import { validModel } from './v8/public/feed-validation.js'
import { validMarket } from './v8/public/market.js'
import { session } from './v8/public/session.js'
import { nextClose } from './v8/public/freshness.js'

function validCapture({ day, capturedMs }) {
  const market = session(Date.parse(day + 'T17:00:00Z'))
  if (!market?.tradingDay || market.day !== day) return false
  // v61.journal._capture always waits for 16:00 ET, even on half days.
  const ready = market.opens + 390 * 60_000
  const next = nextClose(market.closes)
  return next && ready <= capturedMs && capturedMs < next.opens
}

const validators = { market: validMarket, model: validModel, decision: validCapture }
if (!validators[process.argv[1]](JSON.parse(readFileSync(0, 'utf8')))) process.exit(1)
"""


def _read(path, limit=FEED_LIMIT):
    if (
        path.parent.is_symlink()
        or path.is_symlink()
        or not path.is_file()
        or path.stat().st_size > limit
    ):
        raise ValueError("Expected a bounded regular file")
    return path.read_bytes()


def _payload(kind, content):
    payload = json.loads(content)
    if not isinstance(payload, dict) or payload.keys() - PUBLIC_FIELDS[kind]:
        raise ValueError("Unexpected public payload")
    return payload


def _day(feed):
    value = feed["asof"]
    parsed = date.fromisoformat(value)
    if parsed.isoformat() != value or parsed > date.today():
        raise ValueError("Invalid snapshot date")
    return value


def _valid(kind, content):
    check = subprocess.run(
        ["node", "--input-type=module", "-e", VALIDATE, kind],
        cwd=ROOT,
        check=False,
        input=content,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=30,
    )
    return check.returncode == 0


def _check_capture(day, captured):
    # Use the dashboard's NYSE calendar instead of installing pandas on the
    # writer. The capture must have happened already, but publication can lag.
    stamp = json.dumps({"day": day, "capturedMs": captured.timestamp() * 1000})
    if captured > datetime.now(UTC) or not _valid("decision", stamp.encode()):
        raise ValueError("Invalid decision capture window")


def collect(kind, source, outgoing):
    """Transfer the selected snapshot and at most one journal observation."""
    name = SNAPSHOTS[kind]
    content = _read(source / name)
    day = _day(_payload(kind, content))
    outgoing.mkdir(exist_ok=True)
    if kind == "model":
        decision = _read(source / "journal" / f"{day}.json", DECISION_LIMIT)
        _payload("decision", decision)
        (outgoing / "decision.json").write_bytes(decision)
    (outgoing / name).write_bytes(content)


def _journal(feed, incoming, published):
    day = _day(feed)
    paper = feed["paper"]
    journal = published / "journal"
    if journal.is_symlink() or not journal.is_dir() or not paper["recorded"]:
        raise ValueError("A recorded decision and prior journal are required")
    target = journal / f"{day}.json"
    content = _read(incoming / "decision.json", DECISION_LIMIT)
    if target.is_symlink() or (
        target.exists() and _read(target, DECISION_LIMIT) != content
    ):
        raise ValueError("Refusing to change a frozen observation")
    prior = sorted(path for path in journal.glob("*.json") if path != target)
    if len(prior) + 2 != paper["loggedDays"] or (prior and prior[-1].stem >= day):
        raise ValueError("Unexpected journal length or attempted backfill")

    point = _payload("decision", content)
    digest = point.pop("sha256")
    # Match v61.journal._digest without importing model libraries in the writer.
    encoded = json.dumps(point, sort_keys=True, allow_nan=False).encode()
    previous = json.loads(_read(prior[-1], DECISION_LIMIT))["sha256"] if prior else None
    seed = json.loads((ROOT / "evaluation/v6.1/paper/2026-12-16.json").read_text())
    captured = datetime.fromisoformat(point["captured_at"])
    if (
        digest != hashlib.sha256(encoded).hexdigest()
        or point["previous"] != previous
        or point["date"] != day
        or point["v6"] != feed["picks"]
        or captured.utcoffset() is None
        or point["asof"] != paper["start"]
        or point["asof"] != seed["date"]
        or day <= seed["date"]
        or point["version"] != "8"
        or point["policy"] != "V6 volatility"
        or point["horizon"] != 40
        or point["bps"] != 5
        or point["seed"] != seed["sha256"]
    ):
        raise ValueError("Inconsistent paper observation")
    if not target.exists():
        _check_capture(day, captured)
    return target, content


def stage(kind, incoming, published):
    """Revalidate on a fresh runner, then stage exactly the accepted paths."""
    name = SNAPSHOTS[kind]
    target = published / name
    content = _read(incoming / name)
    feed = _payload(kind, content)
    prior = json.loads(_read(target))
    if _day(feed) < _day(prior):
        raise ValueError("Snapshot predates the last published feed")
    # Nasdaq has no top-level provider. Its optional SPY benchmark can use
    # Yahoo independently of which provider supplied the equity close.
    if (
        kind == "market"
        and feed["asof"] == prior["asof"]
        and feed.get("provider") == "yahoo"
        and prior.get("provider") is None
    ):
        raise ValueError("Refusing to downgrade the same Nasdaq close")
    if not _valid(kind, content):
        raise ValueError("Dashboard rejected the snapshot")
    paths = [name]
    if kind == "model":
        decision, raw = _journal(feed, incoming, published)
        if not decision.exists():
            with decision.open("xb") as out:
                out.write(raw)
        paths.append(decision.relative_to(published).as_posix())
    target.write_bytes(content)
    subprocess.run(["git", "add", "--", *paths], cwd=published, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("collect", "stage"))
    parser.add_argument("feed", choices=SNAPSHOTS)
    args = parser.parse_args()
    try:
        if args.operation == "collect":
            collect(args.feed, Path("published"), Path("outgoing"))
        else:
            stage(args.feed, Path("incoming"), Path("published"))
    except (
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        OSError,
        subprocess.SubprocessError,
    ):
        # Do not include provider payloads or arbitrary input in workflow logs.
        parser.exit(1, f"Could not {args.operation} the {args.feed} feed safely.\n")


if __name__ == "__main__":
    main()
