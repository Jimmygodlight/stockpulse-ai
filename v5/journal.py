"""Forward paper observations. Never regenerate skipped dates from hindsight."""

import json
import os
import re
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import pandas as pd

from v5.models import BPS, H

FIELDS = [
    "ticker",
    "sector",
    "weight",
    "score",
    "win_estimate",
    "net_estimate",
    "high_score",
]


def _picks(ranks, log, index):
    # The input is the watchlist in stable descending score order.
    today = len(index) - 1
    recent = {
        p["ticker"]
        for day, picks in log.items()
        if today - index[day] < H // 4
        for p in picks
    }
    sectors, chosen = set(), []
    for row in ranks[FIELDS].to_dict("records"):
        if row["ticker"] in recent or row["sector"] in sectors:
            continue
        recent.add(row["ticker"])
        sectors.add(row["sector"])
        chosen.append(row)
        if len(chosen) == 3:
            break
    return chosen


def _outcomes(log, index, prices):
    sessions = list(index)
    names = {row["ticker"] for picks in log.values() for row in picks}
    bars = prices.loc[
        prices.ticker.isin(names | {"SPY"}) & (prices.date > next(iter(log)))
    ]
    quotes = bars.set_index(["ticker", "date"])[["open", "close"]]
    cost = (1 - BPS / 10000) / (1 + BPS / 10000)

    def realized(name, entry, exit_day):
        try:
            first = quotes.at[(name, pd.Timestamp(entry)), "open"]
            last = quotes.at[(name, pd.Timestamp(exit_day)), "close"]
        except KeyError:
            return None
        if not np.isfinite([first, last]).all() or min(first, last) <= 0:
            return None
        return last / first * cost - 1

    rows = []
    for day, picks in log.items():
        i = index[day]
        for pick in picks:
            row = dict(signal_date=day, **pick, status="pending")
            if i + H < len(sessions):
                entry, end = sessions[i + 1], sessions[i + H]
                stock = realized(pick["ticker"], entry, end)
                spy = realized("SPY", entry, end)
                complete = stock is not None and spy is not None
                row.update(
                    entry_date=entry,
                    exit_date=end,
                    net_return=stock,
                    spy_return=spy,
                    status="closed" if complete else "unavailable",
                )
            rows.append(row)
    return pd.DataFrame(
        rows,
        columns=[
            "signal_date",
            *FIELDS,
            "status",
            "entry_date",
            "exit_date",
            "net_return",
            "spy_return",
        ],
    )


def record(folder, fingerprint, asof, ranks, prices):
    """Freeze the latest signals and reprice observed pairs on the supplied history.

    The journal is for a single model and a single writer. Returns are paired,
    equally weighted per pick and can overlap. They are not portfolio returns.
    """
    if not re.fullmatch(r"[a-f0-9]{64}", fingerprint):
        raise ValueError("Expected the model manifest SHA-256")
    dates = prices.loc[prices.ticker == "SPY", "date"].sort_values()
    if dates.empty or dates.duplicated().any() or dates.iloc[-1] != prices.date.max():
        raise ValueError("Invalid SPY session history")
    index = {d: i for i, d in enumerate(dates.dt.strftime("%Y-%m-%d"))}
    today = next(reversed(index))
    if date.fromisoformat(today) <= date.fromisoformat(asof):
        raise ValueError("Forward logging requires a session after the model date")

    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    identity = {"model": fingerprint, "asof": asof, "horizon": H, "bps": BPS}
    log = {}
    for path in sorted(folder.glob("*.json")):
        snapshot = json.loads(path.read_text(encoding="utf-8"))
        if any(snapshot.get(k) != v for k, v in identity.items()):
            raise ValueError("Use a separate journal for each model and cost policy")
        if (
            path.stem != snapshot.get("date")
            or path.stem not in index
            or path.stem <= asof
        ):
            raise ValueError(
                "Historical journal dates missing or outside the forward period"
            )
        log[path.stem] = snapshot["picks"]
    target = folder / "outcomes.csv"
    if not log and target.exists():
        raise FileExistsError("Use a dedicated journal directory")
    is_new = today not in log
    if is_new:
        log[today] = _picks(ranks, log, index)
    outcomes = _outcomes(log, index, prices)
    with TemporaryDirectory(dir=folder) as scratch:
        stage = Path(scratch)
        outcomes.to_csv(stage / target.name, index=False)
        if is_new:
            snapshot = dict(identity, date=today, picks=log[today])
            (stage / "picks").write_text(
                json.dumps(snapshot, indent=2, allow_nan=False), encoding="utf-8"
            )
            os.link(stage / "picks", folder / f"{today}.json")
        os.replace(stage / target.name, target)

    closed = outcomes.loc[outcomes.status == "closed"]
    unavailable = int((outcomes.status == "unavailable").sum())
    gaps = len(index) - index[next(iter(log))] - len(log)
    warnings = []
    if gaps:
        warnings.append(
            f"{gaps} unrecorded SPY sessions since first observation. No backfill."
        )
    if unavailable:
        warnings.append(
            f"{unavailable} matured picks missing quotes excluded from both averages."
        )
    wins = int((closed.net_return > 0).sum())
    return {
        "model": fingerprint,
        "latest": today,
        "logged_days": len(log),
        "missing_sessions": gaps,
        "pending": int((outcomes.status == "pending").sum()),
        "unavailable": unavailable,
        "closed": len(closed),
        "wins": wins,
        "win_rate": wins / len(closed) if len(closed) else None,
        "spy_wins": int((closed.spy_return > 0).sum()),
        "mean_return": float(closed.net_return.mean()) if len(closed) else None,
        "spy_mean_return": float(closed.spy_return.mean()) if len(closed) else None,
        "latest_picks": log[today],
        "warnings": warnings,
    }
