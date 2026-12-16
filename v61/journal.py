"""Freeze three paper portfolios before the next open, then score later closes.

Use a dedicated, single-writer directory per policy. The capture clock must be
trusted. Linked checksums catch accidental edits, not deliberate rewrites.
Adjusted prices are re-read on each call, so revisions can change valuations.
"""

import hashlib
import json
import os
import re
from datetime import UTC, date, datetime, time
from math import isfinite
from pathlib import Path
from tempfile import TemporaryDirectory

import pandas as pd
from pandas.tseries.holiday import (
    AbstractHolidayCalendar,
    GoodFriday,
    Holiday,
    USLaborDay,
    USMartinLutherKingJr,
    USMemorialDay,
    USPresidentsDay,
    USThanksgivingDay,
    nearest_workday,
    sunday_to_monday,
)

from v3.portfolio import simulate
from v5.models import BPS, H
from v6.forward import _freeze
from v6.rates import NY

BOOKS = ("v4", "v6", "v61")


class _NYSE(AbstractHolidayCalendar):
    """Scheduled US equity closures from https://www.nyse.com/markets/hours-calendars.

    Unexpected exchange closures require an explicit calendar update. Early
    closes use the conservative 16:00 cutoff, leaving the next open unchanged.
    """

    rules = (
        Holiday("New Year", month=1, day=1, observance=sunday_to_monday),
        USMartinLutherKingJr,
        USPresidentsDay,
        GoodFriday,
        USMemorialDay,
        Holiday(
            "Juneteenth",
            month=6,
            day=19,
            observance=nearest_workday,
            start_date=pd.Timestamp("2022-01-01"),
        ),
        Holiday("Independence Day", month=7, day=4, observance=nearest_workday),
        USLaborDay,
        USThanksgivingDay,
        Holiday("Christmas", month=12, day=25, observance=nearest_workday),
        Holiday("Carter memorial", year=2025, month=1, day=9),
    )


SESSION = pd.offsets.CustomBusinessDay(calendar=_NYSE())


def _capture(close, now):
    if not SESSION.is_on_offset(close):
        raise ValueError("Latest SPY date is not a scheduled NYSE session")
    stamp = datetime.now(UTC) if now is None else now
    if stamp.utcoffset() is None:
        raise ValueError("Capture time requires an explicit time zone")
    ready = datetime.combine(close.date(), time(16), NY)
    deadline = datetime.combine((close + SESSION).date(), time(9, 30), NY)
    if not ready <= stamp < deadline:
        raise ValueError(
            f"Record between {ready.isoformat()} and the next open "
            f"{deadline.isoformat()} (exclusive). Check for stale or unfinished bars."
        )
    return stamp.astimezone(UTC).isoformat()


def _snapshot(frame, close, symbols):
    picks = _freeze(frame, close)
    if not picks:
        return []
    if not {"probability", "score"}.issubset(frame):
        raise ValueError("Supply a probability and score for each paper pick")
    rows = frame.set_index("ticker")
    for pick in picks:
        if pick["ticker"] not in symbols:
            raise ValueError("Missing signal-day price for a proposed stock")
        row = rows.loc[pick["ticker"]]
        for field in ("score", "probability", "calibrated"):
            if field in row:
                value = float(row[field])
                if not isfinite(value) or (field != "score" and not 0 <= value <= 1):
                    raise ValueError(f"Invalid paper forecast {field}")
                pick[field] = value
    return picks


def _digest(point):
    payload = json.dumps(point, sort_keys=True, allow_nan=False).encode()
    return hashlib.sha256(payload).hexdigest()


def _load(folder, identity, today):
    log = {}
    previous = None
    for path in sorted(folder.glob("*.json")):
        point = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(point, dict) or any(
            point.get(k) != v for k, v in identity.items()
        ):
            raise ValueError("Use a separate journal directory for each locked policy")
        if not identity["asof"] < path.stem <= today or point.get("date") != path.stem:
            raise ValueError("Invalid paper date or attempted backfill")
        digest = point.pop("sha256", None)
        if point.get("previous") != previous or digest != _digest(point):
            raise ValueError(f"Missing or modified paper observation near {path.stem}")
        previous = digest
        log[path.stem] = point
    return log, previous


def _score(log, name, history, sessions, *, include_fills=False):
    latest = log.get(sessions[-1], {}).get(name, [])
    stats = {
        "latest_picks": latest,
        "pending": len(latest),
        "trades": 0,
        "wins": 0,
        "total_return": None,
        "drawdown": None,
        "win_rate": None,
        "brier": None,
        "calibrated_brier": None,
        "if_closed_today": None,
    }
    if include_fills:
        stats["fills"] = []
    if len(sessions) < 2:
        return stats
    forecasts = {
        (day, pick["ticker"]): pick
        for day, point in log.items()
        for pick in point[name]
    }
    picks = pd.DataFrame(
        [(day, ticker, pick["weight"]) for (day, ticker), pick in forecasts.items()],
        columns=["date", "ticker", "weight"],
    )
    # Include open positions at today's close with both entry and exit costs.
    closed = simulate(picks, history, H, bps=BPS, liquidate_at_end=True)["metrics"]
    stats["if_closed_today"] = {
        k: closed[k]
        for k in (
            "total_return",
            "drawdown",
            "spy_return",
            "halted",
            "halt_date",
            "unfilled",
        )
    }
    stats["pending"] = closed["trades"] + (0 if closed["halted"] else len(latest))
    if len(sessions) <= H:
        return stats
    # The simulator leaves all incomplete cohorts in cash for this comparison.
    run = simulate(picks, history, H, bps=BPS)
    trades = run["trades"]
    stats["pending"] -= len(trades)
    stats["wins"] = sum(t["pnl"] > 0 for t in trades)
    for key in (
        "trades",
        "total_return",
        "drawdown",
        "win_rate",
        "halted",
        "halt_date",
        "unfilled",
    ):
        stats[key] = run["metrics"][key]
    # Only score realized fills. Require identical samples for paired Brier scores.
    observations = [
        (forecasts[t["signal_date"], t["ticker"]], t["pnl"] > 0) for t in trades
    ]
    if include_fills:
        stats["fills"] = [
            {**trade, "forecast": pick.get("calibrated", pick["probability"])}
            for trade, (pick, _) in zip(trades, observations, strict=True)
        ]
    for field, key in (("probability", "brier"), ("calibrated", "calibrated_brier")):
        if observations and all(field in pick for pick, _ in observations):
            stats[key] = sum(
                (pick[field] - won) ** 2 for pick, won in observations
            ) / len(observations)
    return stats


def _identity(fingerprint, asof):
    return {
        "version": "6.1",
        "fingerprint": fingerprint,
        "asof": asof,
        "horizon": H,
        "bps": BPS,
    }


def prior_decisions(folder, fingerprint, asof, close):
    """Recover the signed-off forecasts used for cooldown and sizing."""
    log, _ = _load(folder, _identity(fingerprint, asof), close.date().isoformat())
    return {k: {day: point[k] for day, point in log.items()} for k in BOOKS}


def record(folder, fingerprint, asof, prices, books, *, now=None):
    """Capture V4, V6 and V6.1 together, after 16:00 NY and before the next open.

    Signal dates are naive SPY session dates. An optional aware datetime makes
    the capture window testable. No CLI clock override is needed for research.
    """
    if not re.fullmatch(r"[0-9a-f]{64}", fingerprint) or set(books) != set(BOOKS):
        raise ValueError(
            "Supply a locked policy SHA-256 and all three paper portfolios"
        )
    dates = pd.DatetimeIndex(prices.loc[prices.ticker == "SPY", "date"]).sort_values()
    if (
        dates.empty
        or dates.hasnans
        or not dates.is_unique
        or dates.tz is not None
        or dates[-1] != prices.date.max()
        or not dates.equals(dates.normalize())
    ):
        raise ValueError("Invalid SPY session calendar")
    close = dates[-1]
    if close.date() <= date.fromisoformat(asof):
        raise ValueError(
            f"Paper signals require a session after the locked cutoff {asof}"
        )
    _capture(close, now)
    today = close.date().isoformat()
    folder = Path(folder)
    identity = _identity(fingerprint, asof)
    log, previous = _load(folder, identity, today)
    first = next(iter(log), today)
    expected = pd.date_range(first, today, freq=SESSION)
    if not dates[dates >= first].as_unit("ns").equals(expected.as_unit("ns")):
        raise ValueError(
            "Missing or unexpected SPY sessions since the first paper decision"
        )
    sessions = expected.strftime("%Y-%m-%d").tolist()
    new = today not in log
    if new:
        quotes = prices.loc[prices.date == close]
        symbols = set(
            quotes.loc[
                quotes.close.between(0, float("inf"), inclusive="neither"), "ticker"
            ]
        )
        if "SPY" not in symbols or quotes.ticker.duplicated().any():
            raise ValueError("Missing SPY close or duplicate signal-day prices")
        log[today] = {
            **identity,
            "date": today,
            "previous": previous,
            **{k: _snapshot(books[k], close, symbols) for k in BOOKS},
        }
    history = prices.loc[prices.date >= first]
    results = {name: _score(log, name, history, sessions) for name in BOOKS}
    if new:
        folder.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=folder) as tmp:
            entry = Path(tmp) / "decision.json"
            point = log[today]
            # Recheck the deadline after valuation, before committing all books.
            point["captured_at"] = _capture(close, now)
            point["sha256"] = _digest(point)
            entry.write_text(
                json.dumps(point, indent=2, allow_nan=False), encoding="utf-8"
            )
            os.link(entry, folder / f"{today}.json")
    missing = len(sessions) - len(log)
    warnings = []
    if missing:
        warnings.append(
            f"{missing} unrecorded SPY sessions since the first signal. No backfill."
        )
    if len(sessions) <= H:
        warnings.append(
            f"Waiting for {H} sessions after the first signal to score complete trades."
        )
    for name, book in results.items():
        closed = book["if_closed_today"]
        if closed and closed["unfilled"]:
            warnings.append(
                f"{name} missed {closed['unfilled']} entries with no opening quote."
            )
        if closed and closed["halted"]:
            warnings.append(
                f"{name} reached the drawdown halt on {closed['halt_date']} including open positions."
            )
    spy = results["v4"]["if_closed_today"]
    return {
        "start": first,
        "latest": today,
        "captured_at": log[today]["captured_at"],
        "logged_days": len(log),
        "missing_sessions": missing,
        "warnings": warnings,
        "spy_return": spy["spy_return"] if len(sessions) > H else None,
        **results,
    }
