"""Track V6 forward picks from the published December 16 observation.

Each subsequent file is write-once, in a dedicated single-writer directory.
The linked digests detect accidental edits. Revised adjusted prices can change
the valuation of a frozen decision, never its original score or allocation.
"""

import json
import os
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import pandas as pd

from v3.portfolio import simulate
from v5.models import BPS, H
from v61.journal import SESSION, _capture, _digest, _load, _snapshot
from v61.selection import allocate

ASOF = "2026-12-11"
FIRST = "2026-12-16"
SEED = Path(__file__).resolve().parents[1] / "evaluation/v6.1/paper" / f"{FIRST}.json"
CAPITAL = 10_000
IDENTITY = {
    "version": "8",
    "policy": "V6 volatility",
    "asof": FIRST,
    "seed": "ae868ca6be98d39d3f6eb98499fdc7dc669d3d6f68b0072bfac2ad9558ae200e",
    "horizon": H,
    "bps": BPS,
}


def _read(folder, sessions):
    seed = json.loads(SEED.read_text(encoding="utf-8"))
    if (
        seed["asof"] != ASOF
        or seed.pop("sha256") != IDENTITY["seed"]
        or _digest(seed) != IDENTITY["seed"]
    ):
        raise ValueError("Modified initial V6 decision")
    entries, previous = _load(folder, IDENTITY, sessions[-1])
    decisions = {FIRST: seed["v6"]}
    for day, point in entries.items():
        _capture(pd.Timestamp(day), datetime.fromisoformat(point["captured_at"]))
        decisions[day] = point["v6"]
    return decisions, previous


def _publish(folder, close, picks, previous):
    folder.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=folder) as tmp:
        stamp = _capture(close, None)  # Check the deadline again after valuation.
        point = {
            **IDENTITY,
            "date": close.date().isoformat(),
            "previous": previous,
            "captured_at": stamp,
            "v6": picks,
        }
        point["sha256"] = _digest(point)
        path = Path(tmp) / "decision.json"
        path.write_text(json.dumps(point, allow_nan=False, indent=2), encoding="utf-8")
        os.link(path, folder / f"{point['date']}.json")


def _select(panel, forecast, sizes, prior, history):
    valid = (
        panel.eligible
        & np.isfinite(panel.reports["growth"])
        & np.isfinite(panel.reports["roa"])
        & (forecast.net > 0)
        & (forecast.win >= 0.50)
    )
    # As in v61.selection.generate, real decisions alone seed the cooldown.
    orders = allocate(
        panel,
        panel.factors["growth"],
        valid,
        forecast.win,
        forecast.win,
        sizes,
        capped=False,
        prior=prior,
    ).drop(columns="calibrated")
    close = panel.dates[-1]
    quotes = history.loc[history.date == close]
    symbols = set(quotes.loc[np.isfinite(quotes.close) & (quotes.close > 0), "ticker"])
    return _snapshot(orders, close, symbols)


def _portfolio(history, sessions, decisions):
    """Mark every fill including exit costs, but score only full holding periods."""
    today = sessions[-1]
    curve = [{"date": FIRST, "value": CAPITAL, "spy": CAPITAL}]
    metrics = {"drawdown": 0.0, "halt_date": None}
    fills = {}
    if len(sessions) > 1:
        orders = pd.DataFrame(
            [
                (day, p["ticker"], p["weight"])
                for day, picks in decisions.items()
                for p in picks
            ],
            columns=["date", "ticker", "weight"],
        )
        run = simulate(
            orders, history, H, capital=CAPITAL, bps=BPS, liquidate_at_end=True
        )
        curve, metrics = run["curve"], run["metrics"]
        fills = {(f["signal_date"], f["ticker"]): f for f in run["trades"]}

    signals = []
    halt = metrics["halt_date"]
    for day in reversed(decisions):
        signal = pd.Timestamp(day)
        entry = (signal + SESSION).date().isoformat()
        exit_day = (signal + H * SESSION).date().isoformat()
        for pick in decisions[day]:
            fill = fills.get((day, pick["ticker"]), {})
            if fill:
                status = "closed" if exit_day <= today else "open"
            elif halt and day >= halt:
                status = "halted"
            else:
                status = "pending" if day == today else "unfilled"
            signals.append(
                {
                    **pick,
                    "date": day,
                    "status": status,
                    "entryDate": entry,
                    "exitDate": exit_day,
                    "entryPrice": fill.get("entry_price"),
                    "mark": fill.get("exit_price"),
                    "net": fill.get("net_return"),
                    "pnl": fill.get("pnl"),
                }
            )
    closed = [s for s in signals if s["status"] == "closed"]
    return {
        "start": FIRST,
        "asof": today,
        "recorded": today in decisions,
        "loggedDays": len(decisions),
        "missingSessions": len(sessions) - len(decisions),
        "capital": CAPITAL,
        "nav": curve[-1]["value"],
        "net": metrics.get("total_return"),
        "spy": metrics.get("spy_return"),
        "drawdown": metrics["drawdown"],
        "halted": bool(halt),
        "haltDate": halt,
        "winRate": sum(s["pnl"] > 0 for s in closed) / len(closed) if closed else None,
        "closed": len(closed),
        "open": sum(s["status"] == "open" for s in signals),
        "pending": sum(s["status"] == "pending" for s in signals),
        "unfilled": sum(s["status"] == "unfilled" for s in signals),
        "curve": curve,
        "signals": signals,
    }


def dashboard(panel, prices, forecast, sizes, journal: Path, *, record=False):
    """Return today's V6 picks and the forward ledger, optionally freezing today.

    Unrecorded previews do not affect the book. No missed session is backfilled.
    Callers check universe, quote quality and filing coverage before recording.
    """
    close = panel.dates[-1]
    today = close.date().isoformat()
    history = prices.loc[prices.date >= FIRST, ["date", "ticker", "open", "close"]]
    dates = pd.DatetimeIndex(history.loc[history.ticker == "SPY", "date"]).sort_values()
    expected = pd.date_range(FIRST, close, freq=SESSION)
    if (
        expected.empty
        or expected[-1] != close
        or history.date.max() != close
        or not dates.as_unit("ns").equals(expected.as_unit("ns"))
    ):
        raise ValueError("Missing or unexpected SPY sessions since the first signal")
    sessions = dates.strftime("%Y-%m-%d").tolist()
    prior, previous = _read(journal, sessions)
    new = record and today not in prior
    if new:
        _capture(close, None)
    picks = prior.get(today)
    if picks is None:
        picks = _select(panel, forecast, sizes, prior, history)
    if new:
        prior[today] = picks
    paper = _portfolio(history, sessions, prior)
    if new:
        _publish(journal, close, picks, previous)
    return picks, paper
