"""Convert reported earnings, changes in EPS forecasts and dated scores to V6 events."""

import argparse
import hashlib
import json
import os
import re
import time
from datetime import date, datetime, timedelta
from io import BytesIO, StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from v6.events import _read

NY = ZoneInfo("America/New_York")
CALENDAR = "https://api.nasdaq.com/api/calendar/earnings?date="
FIELDS = ["available_at", "ticker", "kind", "signal"]


def _score(frame, base, value, kind, scale):
    """Scale changes using the magnitude of the prior forecast, even for losses."""
    if (
        set(frame) != {"available_at", "ticker", base, value}
        or frame.empty
        or not isinstance(frame.index, pd.RangeIndex)
    ):
        raise ValueError(
            f"Expected nonempty CSV with available_at,ticker,{base},{value}"
        )
    old = pd.to_numeric(frame[base], errors="raise").astype(float)
    new = pd.to_numeric(frame[value], errors="raise").astype(float)
    if not (np.isfinite(old) & np.isfinite(new)).all():
        raise ValueError("EPS must be finite")
    signal = ((new - old) / old.abs().clip(lower=0.25) / scale).clip(-1, 1)
    return frame[["available_at", "ticker"]].assign(kind=kind, signal=signal)


# (snapshot, public release) by exact archive contents. See CONSENSUS.md.
TRENDS = {
    "81f364ee7826b48a56c6218f77aa494bc12f466ada7be450285cdd855d31ab41": (
        "2023-09-07",
        "2023-09-07T22:23:53Z",
    ),
    "adc17a329acc7c092336e09b718f7a0f41cde2fc22b45efbcdd53f26bc992a16": (
        "2024-02-26",
        "2024-02-27T13:30:37Z",
    ),
    "a510438cf4e405fb2c9d69c88817c216b03a1e3178a000a679a9cf791f92eb91": (
        "2024-03-11",
        "2024-03-12T06:38:55Z",
    ),
}


def _trend_snapshot(data, stamp, published):
    """Compare two estimates attributed to the same quarter in one dated snapshot."""
    rows = data.loc[data.date == stamp].copy()
    quarter = pd.to_datetime(rows.current_qtr, format="%b %Y", errors="raise")
    old, new = "30_days_ago_current_qtr", "current_estimate_current_qtr"
    # Zeros are indistinguishable from missing-value sentinels in these files.
    valid = quarter.dt.to_period("M") >= pd.Period(stamp, freq="M")
    valid &= rows[[old, new]].notna().all(axis=1) & rows[[old, new]].ne(0).all(axis=1)
    rows = rows.loc[valid].reset_index(drop=True)
    public = pd.Timestamp(published).tz_convert(NY).date()
    day = max(public, date.fromisoformat(stamp) + timedelta(days=1))
    rows["available_at"] = datetime.combine(
        day, datetime.max.time().replace(microsecond=0), tzinfo=NY
    ).isoformat()
    rows["ticker"] = rows.symbol.str.replace(".", "-", regex=False)
    return _score(
        rows[["available_at", "ticker", old, new]], old, new, "analyst_revision", 0.10
    )


def _trends(path):
    data = path.read_bytes()
    key = hashlib.sha256(data).hexdigest()
    if key not in TRENDS:
        raise ValueError(
            "Unrecognized trend snapshot. Use the files pinned in v61/CONSENSUS.md"
        )
    try:
        frame = pd.read_parquet(BytesIO(data))
    except ImportError as exc:
        raise ValueError(
            "Install pyarrow to import the optional Parquet archives"
        ) from exc
    return _trend_snapshot(frame, *TRENDS[key])


def _eps(text):
    """Read Nasdaq dollars, including accounting notation for a loss."""
    if text in (None, "", "N/A", "--"):
        return None
    if not isinstance(text, str) or not re.fullmatch(
        r"\$\d+(?:\.\d+)?|\(\$\d+(?:\.\d+)?\)", text
    ):
        raise ValueError(f"Unrecognized Nasdaq EPS amount {text!r}")
    return float(text[1:]) if text.startswith("$") else -float(text[2:-1])


def _calendar_rows(day, cache):
    path = cache / f"{day}.json"
    if path.exists():
        raw = path.read_bytes()
    else:
        time.sleep(0.30)
        request = Request(
            CALENDAR + day.isoformat(),
            headers={"User-Agent": "StockPulse-AI/1.0 (personal research)"},
        )
        with urlopen(request, timeout=30) as response:
            raw = response.read()
    payload = json.loads(raw)
    data = payload.get("data") if isinstance(payload, dict) else None
    if (
        not isinstance(data, dict)
        or not isinstance(data.get("asOf"), str)
        or "rows" not in data
    ):
        raise ValueError(f"Invalid Nasdaq response on {day}")
    if datetime.strptime(data["asOf"], "%a, %b %d, %Y").date() != day:
        raise ValueError(f"Calendar date mismatch on {day}")
    rows = data["rows"]
    if rows is not None and (
        not isinstance(rows, list)
        or not all(
            isinstance(r, dict)
            and {"symbol", "epsForecast", "noOfEsts"} <= r.keys()
            and isinstance(r["symbol"], str)
            and ("eps" in r or "lastYearEPS" in r)
            for r in rows
        )
    ):
        raise ValueError(f"Invalid Nasdaq earnings table on {day}")
    if not path.exists():
        with TemporaryDirectory(dir=cache) as tmp:
            saved = Path(tmp) / "response"
            saved.write_bytes(raw)
            os.link(saved, path)
    return rows or []


def _nasdaq(calendar, cache):
    bars = pd.read_csv(
        calendar, usecols=["ticker", "date"], dtype=str, keep_default_na=False
    )
    names = set(bars.ticker) - {"SPY"}
    days = sorted(
        {date.fromisoformat(d) for d in bars.loc[bars.ticker == "SPY", "date"]}
    )
    today = datetime.now(NY).date()
    days = [d for d in days if date(2021, 11, 1) <= d < today]
    if not days or not names:
        raise ValueError("No completed SPY history or equity symbols")
    cache.mkdir(parents=True, exist_ok=True)
    observations = []
    missing = 0
    for i, day in enumerate(days, 1):
        # A retrospective calendar gives no reliable release time. Wait one
        # additional New York date. The overlay also excludes same-day signals.
        available = datetime.combine(
            day + timedelta(days=1),
            datetime.max.time().replace(microsecond=0),
            tzinfo=NY,
        )
        for row in _calendar_rows(day, cache):
            ticker = row["symbol"].replace(".", "-")
            if ticker not in names:
                continue
            # Some cached calendars only show forecasts and last year's result.
            # Last year's EPS must never stand in for the new actual.
            actual, estimate = _eps(row.get("eps")), _eps(row["epsForecast"])
            count = str(row["noOfEsts"])
            if (
                actual is None
                or estimate is None
                or not count.isdigit()
                or int(count) < 1
            ):
                missing += 1
                continue
            observations.append((available.isoformat(), ticker, actual, estimate))
        if i % 100 == 0 or i == len(days):
            print(
                f"{i}/{len(days)} calendar days | {len(observations):,} paired EPS values | {missing:,} incomplete",
                flush=True,
            )
    return pd.DataFrame(
        observations, columns=["available_at", "ticker", "actual", "consensus"]
    )


def convert(
    output,
    *,
    earnings=None,
    revisions=None,
    trends=(),
    calendar=None,
    cache=Path("results/earnings-cache"),
    merge=(),
):
    """Write one strictly validated event stream without replacing previous exports."""
    if output.exists():
        raise FileExistsError(output)
    if earnings and calendar:
        raise ValueError("Choose one source of EPS surprises")
    streams = [_read(path)[FIELDS] for path in merge]
    for path in trends:
        streams.append(_trends(path))
    if revisions:
        frame = pd.read_csv(revisions, dtype=str, keep_default_na=False)
        if not {"old_period", "new_period"} <= set(frame):
            raise ValueError("EPS revisions require old_period and new_period")
        old, new = frame.pop("old_period"), frame.pop("new_period")
        if (
            not old.eq(new).all()
            or not old.str.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}").all()
        ):
            raise ValueError(
                "Compare EPS estimates for the same YYYY-MM-DD fiscal quarter end"
            )
        pd.to_datetime(old, format="%Y-%m-%d", errors="raise")
        streams.append(_score(frame, "old", "new", "analyst_revision", 0.10))
    if earnings or calendar:
        frame = (
            _nasdaq(calendar, cache)
            if calendar
            else pd.read_csv(earnings, dtype=str, keep_default_na=False)
        )
        streams.append(_score(frame, "consensus", "actual", "earnings_surprise", 0.20))
    if not streams:
        raise ValueError(
            "Supply --earnings, --revisions, --trends, --calendar or --merge"
        )
    # V6 validates zones, numeric bounds and conflicts after UTC conversion.
    for stream in streams:
        if isinstance(stream.available_at.dtype, pd.DatetimeTZDtype):
            stream["available_at"] = stream.available_at.map(pd.Timestamp.isoformat)
    raw = pd.concat(streams, ignore_index=True)
    events = _read(StringIO(raw.to_csv(index=False)))[FIELDS].sort_values(FIELDS[:3])
    events["available_at"] = events.available_at.map(pd.Timestamp.isoformat)
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as tmp:
        path = Path(tmp) / "events.csv"
        events.to_csv(path, index=False)
        os.link(path, output)
    print(
        f"Saved {len(events):,} signals for {events.ticker.nunique():,} symbols to {output}"
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    src = parser.add_mutually_exclusive_group()
    src.add_argument(
        "--calendar",
        type=Path,
        help="Use SPY dates and symbols from us.csv to request Nasdaq earnings",
    )
    src.add_argument(
        "--earnings",
        type=Path,
        help="CSV containing available_at,ticker,actual,consensus",
    )
    parser.add_argument(
        "--revisions",
        type=Path,
        help="CSV containing available_at,ticker,old,new,old_period,new_period for the same fiscal quarter",
    )
    parser.add_argument(
        "--trends",
        type=Path,
        action="append",
        default=[],
        help="Pinned EPS revision archive. Repeat for multiple snapshots.",
    )
    parser.add_argument("--cache", type=Path, default=Path("results/earnings-cache"))
    parser.add_argument(
        "--merge",
        type=Path,
        action="append",
        default=[],
        help="Additional V6 event CSV. Repeat for multiple files.",
    )
    parser.add_argument("--output", type=Path, required=True)
    try:
        convert(**vars(parser.parse_args()))
    except (ValueError, OSError) as exc:
        parser.exit(1, f"Earnings import: {exc}\n")


if __name__ == "__main__":
    main()
