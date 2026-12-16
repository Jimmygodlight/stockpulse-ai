"""Pre-replay selection and paired evaluation with two endpoint conventions."""

import numpy as np
import pandas as pd

from v3.portfolio import simulate
from v4.__main__ import START, TEST
from v4.uncertainty import intervals
from v5.diagnostics import paired_gain
from v5.models import BPS, H
from v6.strategy import contribution

from .selection import CONTROLS, LABELS


def scored(orders, prices, *, cutoff=None):
    """Attach probabilities to full-horizon trades only."""
    run = simulate(orders, prices, H, bps=BPS)
    forecast = {(str(o.date.date()), o.ticker): o for o in orders.itertuples()}
    trades = run["trades"]
    for t in trades:
        o = forecast[t["signal_date"], t["ticker"]]
        t["raw"] = o.probability
        t["probability"] = getattr(o, "calibrated", o.probability)
    if cutoff is None:
        cutoff = (
            float(np.quantile([t["probability"] for t in trades], 0.90))
            if trades
            else 1.01
        )
    for t in trades:
        t["exceptional"] = t["probability"] >= cutoff
    high = [t for t in trades if t["exceptional"]]
    dates = sorted({t["signal_date"] for t in high})
    run["metrics"].update(
        threshold=cutoff,
        exceptional_dates=len(dates),
        exceptional_count=len(high),
        exceptional_rate=sum(t["pnl"] > 0 for t in high) / len(high) if high else None,
        exceptional_start=dates[0] if dates else None,
        exceptional_end=dates[-1] if dates else None,
    )
    return run


def validate(books, prices):
    """Lock on 2022–24 only, including the cost of selling open positions."""
    window = prices[prices.date.between(START, TEST, inclusive="left")]
    rows = []
    for key, book in books.items():
        orders = book[book.date.between(START, TEST, inclusive="left")]
        run = simulate(orders, window, H, bps=BPS, liquidate_at_end=True)
        metrics = run["metrics"]
        levels = pd.Series({r["date"]: r["value"] for r in run["curve"]})
        yearly = (
            levels.pct_change().fillna(0).add(1).groupby(levels.index.str[:4]).prod()
            - 1
        )
        qualified = (
            not metrics["halted"]
            and metrics["drawdown"] > -0.20
            and metrics["trades"] >= 400
            and metrics["total_return"] > 0
        )
        score = (
            metrics["total_return"]
            + 0.10 * metrics["sharpe"]
            + 0.10 * float(yearly.min())
        )
        rows.append(
            {
                "key": key,
                "label": LABELS[key],
                "qualified": qualified,
                "objective": score,
                "years": yearly.to_dict(),
                **metrics,
            }
        )
        print(
            f"{LABELS[key]} | validation net {metrics['total_return']:.2%} | drawdown {metrics['drawdown']:.2%}",
            flush=True,
        )
    choices = [r for r in rows if r["key"] not in CONTROLS and r["qualified"]]
    if not choices:
        raise ValueError("No qualifying V6.1 challenger. Keep V4 as the reference.")
    selected = max(choices, key=lambda r: r["objective"])["key"]
    for row in rows:
        if row["key"] in (*CONTROLS, selected):
            book = books[row["key"]]
            val = book[book.date.between(START, TEST, inclusive="left")]
            row["threshold"] = scored(val, window)["metrics"]["threshold"]
    return selected, rows


def calibration(trades):
    """Report both estimates on precisely the same completed cohort."""

    def error(key):
        if trades:
            return sum((t[key] - (t["pnl"] > 0)) ** 2 for t in trades) / len(trades)
        return None

    return {"n": len(trades), "raw_brier": error("raw"), "brier": error("probability")}


def replay(books, prices, key, rows):
    window = prices[prices.date >= TEST]
    keys = {"v4": "v4", "v6": "v6", "v61": key}
    orders = {name: books[k].loc[books[k].date >= TEST] for name, k in keys.items()}
    limits = {r["key"]: r["threshold"] for r in rows if "threshold" in r}
    full = {
        name: scored(orders[name], window, cutoff=limits[k]) for name, k in keys.items()
    }
    costs = []
    for fee in (0, BPS, 10, 20, 50):
        trials = {
            name: simulate(o, window, H, bps=fee, liquidate_at_end=True)
            for name, o in orders.items()
        }
        if fee == BPS:
            runs = trials
        costs.append(
            {
                "bps": fee,
                "spy": trials["v4"]["metrics"]["spy_return"],
                **{k: r["metrics"]["total_return"] for k, r in trials.items()},
            }
        )
    attribution = contribution({"v4": runs["v6"], "v6": runs["v61"]})
    report = {
        "start": runs["v4"]["curve"][0]["date"],
        "end": runs["v4"]["curve"][-1]["date"],
        "policy": LABELS[key],
        "key": key,
        "costs": costs,
        "candidates": rows,
        "intervals": paired_gain(runs["v61"], runs["v6"]),
        "vs_v4": paired_gain(runs["v61"], runs["v4"]),
        "full_intervals": intervals(full["v61"]["curve"], full["v61"]["trades"], 2 * H),
        "vs_spy": intervals(runs["v61"]["curve"], runs["v61"]["trades"], 2 * H)[
            "excess_return"
        ],
        "contribution_vs_v6": {
            "shared": attribution["shared"],
            "v6_only": attribution["v4_only"],
            "v61_only": attribution["v6_only"],
        },
        "calibration": calibration(full["v61"]["trades"]),
        "full": {k: r["metrics"] for k, r in full.items()},
        "status": "Previously studied dates. Historical data may contain revisions and omit former constituents.",
    }
    for name, r in runs.items():
        report[name] = {
            **r["metrics"],
            **{
                k: v
                for k, v in full[name]["metrics"].items()
                if k.startswith("exceptional_")
            },
        }
    return report, runs, full
