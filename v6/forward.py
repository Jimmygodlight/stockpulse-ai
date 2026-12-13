"""Freeze paired V4/V6 paper signals and score only complete 40-session holdings."""

import hashlib
import json
import os
import re
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory

import pandas as pd

from v3.portfolio import _orders, simulate
from v5.models import BPS, H


def _freeze(orders, today):
    if orders.empty:
        return []
    if "weight" not in orders:
        raise ValueError("Forward picks require explicit weights")
    grouped = _orders(orders, pd.DatetimeIndex([today]))
    return [
        {"ticker": str(ticker), "weight": float(weight)}
        for ticker, weight in grouped[today]
        if weight > 0
    ]


def _score(history, log, strategy, sessions):
    picks = pd.DataFrame(
        [
            (day, pick["ticker"], pick["weight"])
            for day, snapshot in log.items()
            for pick in snapshot[strategy]
        ],
        columns=["date", "ticker", "weight"],
    )
    # Closing a partial cohort at today's mark would count a different horizon.
    pending = picks.date.isin(sessions[-H:])
    mature = picks.loc[~pending]
    stats = {
        "latest_picks": log[sessions[-1]][strategy],
        "pending": int(pending.sum()),
        "trades": 0,
        "wins": 0,
        "unfilled": 0,
        "skipped": 0,
        "halted": False,
        "halt_date": None,
        "total_return": None,
        "drawdown": None,
        "win_rate": None,
        "if_closed_today": None,
    }
    if len(sessions) >= 2:
        # Show exposure to unfinished trades separately, even before the
        # first full 40-session holding matures. Charge both sides.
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
    if len(sessions) <= H:
        return stats, None
    run = simulate(mature, history, H, bps=BPS)
    metrics = run["metrics"]
    for field in (
        "trades",
        "unfilled",
        "skipped",
        "halted",
        "halt_date",
        "total_return",
        "drawdown",
        "win_rate",
    ):
        stats[field] = metrics[field]
    stats["wins"] = sum(t["pnl"] > 0 for t in run["trades"])
    if metrics["halted"]:
        # Signals on and after a closing halt cannot enter on the following open.
        blocked = int((pending & (picks.date >= metrics["halt_date"])).sum())
        stats["pending"] -= blocked
        stats["skipped"] += blocked
    return stats, metrics["spy_return"]


def record(folder, fingerprint, asof, prices, v4, v6):
    """Log only the latest supplied close. Repeats keep the original pair.

    Supply a dedicated single-writer folder and the entire price history since
    the first observation. Reprice both books from those bars on each call.
    Gaps keep cash idle. Results are fractions over the same SPY calendar.
    """
    if not re.fullmatch(r"[0-9a-f]{64}", fingerprint):
        raise ValueError("Expected SHA-256 of the locked policy")
    dates = prices.loc[prices.ticker == "SPY", "date"].sort_values()
    if dates.empty or dates.duplicated().any() or dates.iloc[-1] != prices.date.max():
        raise ValueError("Invalid SPY calendar")
    close = dates.iloc[-1]
    today = close.date().isoformat()
    if close.date() <= date.fromisoformat(asof):
        raise ValueError("Forward signals must be after the locked research period")

    folder = Path(folder)
    folder.mkdir(exist_ok=True, parents=True)
    identity = {"fingerprint": fingerprint, "asof": asof, "horizon": H, "bps": BPS}
    log = {}
    for path in sorted(folder.glob("*.json")):
        point = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(point, dict) or any(
            point.get(k) != v for k, v in identity.items()
        ):
            raise ValueError("Use a separate forward folder for each locked policy")
        if path.stem != point.get("date") or not asof < path.stem <= today:
            raise ValueError("Invalid forward observation or attempted backfill")
        log[path.stem] = point

    first = next(iter(log), today)
    sessions = dates[dates >= first].dt.strftime("%Y-%m-%d").tolist()
    if not log.keys() <= set(sessions):
        raise ValueError("Missing SPY session for a recorded date")
    # Save the session sequence only as a digest. Calendar revisions can
    # otherwise silently change a holding period even on unlogged dates.
    calendar = hashlib.sha256()
    for day in sessions:
        calendar.update(day.encode("ascii"))
        if day in log and log[day].get("calendar") != calendar.hexdigest():
            raise ValueError("SPY calendar changed during the forward period")

    new = today not in log
    if new:
        log[today] = {
            **identity,
            "date": today,
            "calendar": calendar.hexdigest(),
            "v4": _freeze(v4, close),
            "v6": _freeze(v6, close),
        }
    history = prices.loc[prices.date >= first]
    baseline, spy = _score(history, log, "v4", sessions)
    candidate, _ = _score(history, log, "v6", sessions)

    if new:
        with TemporaryDirectory(dir=folder) as tmp:
            entry = Path(tmp) / "pair.json"
            entry.write_text(
                json.dumps(log[today], allow_nan=False, indent=2), encoding="utf-8"
            )
            os.link(entry, folder / f"{today}.json")

    missing = len(sessions) - len(log)
    warnings = []
    if missing:
        warnings.append(
            f"{missing} unrecorded SPY sessions since the first signal. No backfill."
        )
    if spy is None:
        warnings.append("Waiting for 40 SPY sessions after the first observation.")
    if baseline["unfilled"] or candidate["unfilled"]:
        warnings.append("Orders missing their next opening quote stayed in cash.")
    for name, book in (("V4", baseline), ("V6", candidate)):
        marked = book["if_closed_today"]
        if marked and marked["halted"] and not book["halted"]:
            warnings.append(
                f"{name} reached the drawdown halt including open positions."
            )
        if book["halted"]:
            warnings.append(
                f"{name} halted on {book['halt_date']}. Later picks are signals only."
            )
    return {
        "start": first,
        "latest": today,
        "logged_days": len(log),
        "missing_sessions": missing,
        "warnings": warnings,
        "spy_return": spy,
        "v4": baseline,
        "v6": candidate,
    }
