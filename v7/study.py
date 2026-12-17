"""Compare predeclared policies on identical calendars, including final liquidation."""

import numpy as np
import pandas as pd

from v3.portfolio import simulate
from v4.__main__ import START, TEST
from v4.uncertainty import intervals
from v5.diagnostics import paired_gain
from v5.models import BPS, H

from .gate import FEES, LABELS, choose, promotion


def policies(v6, log, cash):
    filtered = log.loc[log.action != "rejected"].copy()
    return {
        "v6": (v6, None),
        "cash": (v6, cash),
        "select": (filtered, None),
        "combined": (filtered, cash),
    }


def _run(policy, prices, bps):
    signals, fractions = policy
    orders = signals.loc[signals.date.between(prices.date.min(), prices.date.max())]
    return simulate(
        orders, prices, H, bps=bps, liquidate_at_end=True, residual_fractions=fractions
    )


def _stocks(run):
    return [t for t in run["trades"] if t["ticker"] != "SPY"]


def _summary(run):
    stocks = _stocks(run)
    m = run["metrics"]
    return {
        **{
            k: m[k]
            for k in (
                "total_return",
                "sharpe",
                "drawdown",
                "halted",
                "halt_date",
                "unfilled",
            )
        },
        "stock_trades": len(stocks),
        "stock_win_rate": sum(t["pnl"] > 0 for t in stocks) / len(stocks)
        if stocks
        else None,
        "stock_pnl": sum(t["pnl"] for t in stocks),
        "spy_trades": len(run["trades"]) - len(stocks),
        "spy_pnl": sum(t["pnl"] for t in run["trades"] if t["ticker"] == "SPY"),
    }


def _completed(run, signals, spy, threshold=None, *, fit=False):
    """Score only realized stocks with all H sessions. SPY has identical fees and dates."""
    lookup = {(r.date.date().isoformat(), r.ticker): r for r in signals.itertuples()}
    days = spy.index.strftime("%Y-%m-%d")
    idx = {d: i for i, d in enumerate(days)}
    realized = []
    fee = BPS / 10000
    for t in _stocks(run):
        d = t["signal_date"]
        if idx[t["exit_date"]] - idx[d] != H:
            continue
        entry, exit_price = spy.open.iloc[idx[d] + 1], spy.close.iloc[idx[d] + H]
        matched = float(exit_price / entry * (1 - fee) / (1 + fee) - 1)
        signal = lookup[d, t["ticker"]]
        t.update(
            net_estimate=signal.net,
            win_estimate=signal.win,
            excess_estimate=signal.excess,
            beat_estimate=signal.beat,
            matched_spy_return=matched,
        )
        realized.append(t)
    n = len(realized)
    if fit:
        threshold = (
            float(np.quantile([t["win_estimate"] for t in realized], 0.90))
            if n
            else None
        )
    high = [
        t for t in realized if threshold is not None and t["win_estimate"] >= threshold
    ]

    def compare(t):
        return t["net_return"] > t["matched_spy_return"]

    def edge(trades):
        return (
            sum(t["pnl"] - t["cost"] * t["matched_spy_return"] for t in trades)
            / sum(t["cost"] for t in trades)
            if trades
            else None
        )

    return {
        "trades": n,
        "win_rate": sum(t["pnl"] > 0 for t in realized) / n if n else None,
        "beat_rate": sum(compare(t) for t in realized) / n if n else None,
        "matched_spy_gap": edge(realized),
        "beat_brier": sum((t["beat_estimate"] - compare(t)) ** 2 for t in realized) / n
        if n and all(np.isfinite(t["beat_estimate"]) for t in realized)
        else None,
        "threshold": threshold,
        "exceptional_trades": len(high),
        "exceptional_dates": len({t["signal_date"] for t in high}),
        "exceptional_rate": sum(t["pnl"] > 0 for t in high) / len(high)
        if high
        else None,
        "exceptional_gap": edge(high),
    }


def _quotes(prices):
    return prices.loc[prices.ticker == "SPY"].sort_values("date").set_index("date")


def validate(books, prices):
    window = prices.loc[
        prices.date.between(START, TEST, inclusive="left"),
        ["date", "ticker", "open", "close"],
    ]
    spy = _quotes(window)
    if any((spy.index.year == y).sum() < 200 for y in (2022, 2023, 2024)):
        raise ValueError(
            "Need at least 200 SPY sessions in each validation year from 2022 through 2024"
        )
    rows = {}
    for key, policy in books.items():
        scenarios = {}
        for fee in FEES[:2]:
            run = _run(policy, window, fee)
            levels = pd.Series({r["date"]: r["value"] for r in run["curve"]})
            annual = (
                levels.pct_change()
                .fillna(0)
                .add(1)
                .groupby(levels.index.str[:4])
                .prod()
                - 1
            )
            info = _summary(run)
            info["years"] = annual.to_dict()
            if fee == BPS:
                info["threshold"] = _completed(run, policy[0], spy, fit=True)[
                    "threshold"
                ]
            scenarios[str(fee)] = info
        rows[key] = scenarios
    return choose(rows), rows


def _counts(books, key, first, last):
    ref = books["v6"][0]
    n = int(ref.date.between(first, last).sum())
    if key in ("v6", "cash"):
        return {"kept": n, "replaced": 0, "rejected": 0}
    signals = books[key][0]
    actions = signals.loc[signals.date.between(first, last), "action"]
    return {
        "kept": int(actions.eq("kept").sum()),
        "replaced": int(actions.eq("replaced").sum()),
        "rejected": n - len(actions),
    }


def replay(books, prices, selection, validation):
    """The selected rule is immutable before using any 2025+ portfolio results."""
    window = prices.loc[prices.date >= TEST, ["date", "ticker", "open", "close"]]
    spy = _quotes(window)
    key = selection["challenger"]
    costs = []
    for fee in FEES:
        trial = {
            name: _run(books[k], window, fee) for name, k in (("v6", "v6"), ("v7", key))
        }
        benchmark = np.array([r["spy"] for r in trial["v6"]["curve"]])
        costs.append(
            {
                "bps": fee,
                "spy": trial["v6"]["metrics"]["spy_return"],
                "spy_drawdown": float(
                    (benchmark / np.maximum.accumulate(benchmark) - 1).min()
                ),
                **{name: _summary(run) for name, run in trial.items()},
            }
        )
        if fee == BPS:
            runs = trial
    completed = {
        name: _completed(
            runs[name], books[k][0], spy, validation[k][str(BPS)]["threshold"]
        )
        for name, k in (("v6", "v6"), ("v7", key))
    }
    challenger = runs["v7"]
    bounds = {
        "v6": paired_gain(challenger, runs["v6"], block=2 * H)["return_gap"],
        "spy": intervals(challenger["curve"], _stocks(challenger), 2 * H)[
            "excess_return"
        ],
    }
    gate = promotion(selection, costs, bounds)
    curve = [
        {"date": r["date"], "spy": r["spy"], "v6": r["value"], "v7": s["value"]}
        for r, s in zip(runs["v6"]["curve"], challenger["curve"], strict=True)
    ]
    # Frozen ablations and the original cash experiments are diagnostics only.
    diagnostics = {
        k: _summary(_run(book, window, BPS))
        for k, book in books.items()
        if k not in ("v6", key)
    }
    base = books["v6"][0]
    half = base, pd.Series(0.5, index=spy.index)
    fixed = [{"bps": fee, **_summary(_run(half, window, fee))} for fee in FEES]
    diagnostics["fixed_50"] = {k: v for k, v in fixed[0].items() if k != "bps"}
    diagnostics["fixed_100"] = _summary(
        _run((base, pd.Series(1.0, index=spy.index)), window, BPS)
    )
    report = {
        "start": curve[0]["date"],
        "end": curve[-1]["date"],
        "selection": selection,
        "validation": validation,
        "challenger": LABELS[key],
        "gate": gate,
        "costs": costs,
        "fixed_half_costs": fixed,
        "decisions": _counts(books, key, spy.index[0], spy.index[-2]),
        "screen": _counts(books, "select", spy.index[0], spy.index[-2]),
        "completed": completed,
        "intervals": bounds,
        "diagnostics": diagnostics,
    }
    return report, curve, {k: r["trades"] for k, r in runs.items()}
