"""Plan a single pre-open retry of missing public feeds, without provider I/O."""

import json
from datetime import datetime, time
from pathlib import Path

from .publication import _read
from .refresh import NY, _close


def _snapshot(path):
    try:
        value = json.loads(_read(path))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def pending(published, now):
    """Check the same dated files the publisher accepts, never fill a past gap."""
    if now.utcoffset() is None:
        raise ValueError("Expected a timezone-aware recovery timestamp")
    if now.astimezone(NY).time() >= time(9, 30):
        # A delayed run must not roll into a later session or a new close.
        return False, False
    day = _close(now).isoformat()
    market = _snapshot(published / "market.json")
    model = _snapshot(published / "data.json")
    paper = model.get("paper")
    recorded = (
        model.get("asof") == day
        and isinstance(paper, dict)
        and paper.get("asof") == day
        and paper.get("recorded") is True
        and (published / "journal" / f"{day}.json").is_file()
    )
    return market.get("asof") != day, not recorded


if __name__ == "__main__":
    market, model = pending(Path("published"), datetime.now(NY))
    # Only fixed boolean values go into GITHUB_OUTPUT.
    print(f"market={str(market).lower()}")
    print(f"model={str(model).lower()}")
