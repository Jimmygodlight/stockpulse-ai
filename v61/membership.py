"""Effective-dated membership for stock selection and coverage audits."""

from pathlib import Path

import numpy as np
import pandas as pd

BUNDLED = Path(__file__).with_name("membership.csv")


def _read(path):
    table = pd.read_csv(path, dtype=str, keep_default_na=False)
    if (
        table.empty
        or set(table) != {"ticker", "start", "end"}
        or not isinstance(table.index, pd.RangeIndex)
    ):
        raise ValueError("Expected membership columns ticker,start,end")
    table.ticker = table.ticker.str.replace(".", "-", regex=False)
    if (
        not table.ticker.str.fullmatch(r"[A-Z][A-Z0-9-]{0,10}").all()
        or table.ticker.eq("SPY").any()
    ):
        raise ValueError("Invalid equity symbol in membership")
    for field in ("start", "end"):
        values = table[field]
        if field == "end":
            values = values.replace("", "2262-04-11")
        if not values.str.fullmatch(r"\d{4}-\d{2}-\d{2}").all():
            raise ValueError("Expected YYYY-MM-DD membership dates")
        table[field] = pd.to_datetime(values, format="%Y-%m-%d")
    table = table.sort_values(["ticker", "start"])
    if (table.start >= table.end).any() or (
        table.start < table.groupby("ticker").end.shift()
    ).any():
        raise ValueError("Empty, reversed or overlapping membership intervals")
    return table


def _calendar(dates):
    days = pd.DatetimeIndex(dates)
    if (
        days.tz is not None
        or days.hasnans
        or not days.is_unique
        or not days.is_monotonic_increasing
        or not days.equals(days.normalize())
    ):
        raise ValueError("Supply increasing New York session dates without times")
    return days


def _mask(table, days, names):
    columns = {ticker: j for j, ticker in enumerate(names)}
    result = np.zeros((len(days), len(names)), dtype=bool)
    first = days.searchsorted(table.start, side="left")
    stop = days.searchsorted(table.end, side="left")
    for ticker, lo, hi in zip(table.ticker, first, stop, strict=True):
        if ticker in columns:
            result[lo:hi, columns[ticker]] = True
    return result


def membership_mask(dates, names, path=BUNDLED):
    """Return membership at each signal date, before ranks or model fitting."""
    days = _calendar(dates)
    table = _read(path)
    if (
        Path(path).resolve() == BUNDLED.resolve()
        and len(days)
        and (days[0] < table.start.min() or days[-1] >= table.end.max())
    ):
        raise ValueError(
            "Bundled membership is out of range. Supply a complete dated membership CSV."
        )
    return _mask(table, days, names)


def audit(dates, names, path=BUNDLED, start="2022-01-01"):
    """Check symbol presence, not prices on each date or tradability."""
    table = _read(path)
    days = _calendar(dates)
    days = days[days >= pd.Timestamp(start)]
    end = table.end.max()
    stale = bool(len(days) and days[-1] >= end)
    days = days[(days >= table.start.min()) & (days < end)]
    symbols = table.ticker.unique()
    active = _mask(table, days, symbols)
    available = np.isin(symbols, names)
    missing = sorted(symbols[active.any(axis=0) & ~available].tolist())
    snapshots = []
    if len(days):
        points = ~days.year.duplicated()
        points[-1] = True
        for day, members in zip(days[points], active[points], strict=True):
            covered, count = int((members & available).sum()), int(members.sum())
            snapshots.append(
                {
                    "date": day.date().isoformat(),
                    "members": count,
                    "covered": covered,
                    "coverage": covered / count if count else None,
                }
            )
    return {
        "start": snapshots[0]["date"] if snapshots else None,
        "end": snapshots[-1]["date"] if snapshots else None,
        "stale": stale,
        "snapshots": snapshots,
        "latest": snapshots[-1] if snapshots else None,
        "missing_tickers": missing,
        "missing_count": len(missing),
    }
