"""Small, predeclared changes to V4's 40-session growth and momentum policy."""

from dataclasses import replace

import numpy as np
import pandas as pd

from v3.portfolio import simulate
from v4.__main__ import START, TEST, evaluate
from v4.signals import orders, train
from v4.uncertainty import intervals
from v5.diagnostics import paired_gain
from v5.factors import FACTOR_FEATURES, factor_features
from v5.models import BPS, H

from .events import overlay
from .rates import rates

LABELS = {
    "v4": "V4 reference",
    "breadth": "Market breadth",
    "volatility": "Volatility budget",
    "filings": "Growth confirmation",
    "macro": "Breadth and rates",
    "combined": "Breadth and growth",
    "events": "Growth and events",
}


def market(panel, prices, rate_path=None):
    """Describe conditions at each close, using the eligible universe on that date."""
    spy = prices[prices.ticker == "SPY"].set_index("date").close.reindex(panel.dates)
    above = spy >= spy.rolling(200).mean()
    vol = spy.pct_change(fill_method=None).rolling(21).std() * np.sqrt(252)
    trend = panel.close > pd.DataFrame(panel.close).rolling(100).mean().to_numpy()
    counts = panel.eligible.sum(axis=1)
    breadth = pd.Series((trend & panel.eligible).sum(axis=1), index=panel.dates)
    breadth = breadth / np.where(counts > 0, counts, np.nan)
    stress = (~above & (breadth < 0.40)) | (vol > 0.30)
    expansion = above & (breadth >= 0.55) & (vol <= 0.20)
    recovery = ~above & (spy > spy.rolling(50).mean()) & (breadth.diff(21) >= 0.15)
    state = rates(panel.dates, rate_path)
    state["breadth"] = breadth
    state["volatility"] = vol
    state["above_200"] = above
    state["regime"] = np.select(
        [stress, expansion, recovery],
        ["Stress", "Expansion", "Recovery"],
        default="Mixed",
    )
    return state


def adjusted(panel, key, state, change=None, events=None):
    """Change rankings or sizes. Preserve V4's eligibility, cutoff and cooldown."""
    if key == "v4":
        return panel
    if key not in LABELS:
        raise ValueError("Unknown V6 policy")
    score = panel.factors["growth"]
    budget = np.ones(len(panel.dates))
    if key in {"breadth", "macro", "combined"}:
        budget = state.regime.map(
            {"Expansion": 1.5, "Stress": 0.6, "Recovery": 1.35, "Mixed": 1.0}
        ).to_numpy()
    if key == "volatility":
        target = (0.17 / state.volatility.clip(lower=0.10)).clip(0.55, 1.5).fillna(1)
        budget = np.where(state.above_200, target, target.clip(upper=1))
    if key == "macro":
        budget = budget * np.where(state.tightening, 0.8, 1)
        defensive = (state.tightening | state.regime.eq("Stress")).to_numpy()
        score = score + 0.35 * defensive[:, None] * (panel.factors["quality"] - score)
    if key in {"filings", "combined", "events"}:
        score = score + change
    if key == "events":
        score = score + events
    return replace(
        panel,
        factors={**panel.factors, "growth": score},
        size=np.minimum(panel.size * budget[:, None], 1 / 3),
    )


def baskets(panel, prices, state, event_path=None, locked=None):
    """Fit once and share estimates. In paper mode only compute the frozen pair."""
    keys = ["v4", locked] if locked else [k for k in LABELS if k != "events"]
    change = events = coverage = None
    if locked == "events" and event_path is None:
        raise ValueError("This locked policy requires --events")
    if event_path is not None:
        events, coverage = overlay(panel, event_path)
        if not locked:
            keys.append("events")
    validation = (panel.dates >= START) & (panel.dates < TEST)
    if not locked and state.loc[validation, "observed"].isna().mean() > 0.05:
        keys.remove("macro")
        print("Rate candidate skipped. Less than 95% validation coverage.")
    if any(k in keys for k in ("filings", "combined", "events")):
        cube = factor_features(panel, prices)
        change = 0.04 * (
            cube[:, :, FACTOR_FEATURES.index("growth_acceleration")]
            + cube[:, :, FACTOR_FEATURES.index("margin_change_yoy")]
        )
        del cube
    estimate = train(panel, H, BPS, True)
    picks = {}
    for key in keys:
        variant = adjusted(panel, key, state, change, events)
        picks[key] = orders(variant, H, "growth", estimate, START)
    if not locked and "events" in picks:
        # Only count active signals that reached the investable universe on
        # dates with a complete validation holding period.
        usable = panel.dates[validation][:-H]
        ret, prob = estimate
        changed = (
            (events != 0)
            & panel.eligible
            & (ret > 0)
            & (prob >= 0.5)
            & np.isfinite(panel.reports["roa"])
            & np.isfinite(panel.reports["growth"])
        )
        coverage["validation_days"] = int(
            changed[panel.dates.isin(usable)].any(axis=1).sum()
        )

        def decisions(key):
            df = picks[key]
            return df.loc[df.date.isin(usable), ["date", "ticker"]].sort_values(
                ["date", "ticker"], ignore_index=True
            )

        if coverage["validation_days"] < 60 or decisions("events").equals(
            decisions("filings")
        ):
            del picks["events"]
            print(
                "Event candidate skipped. Need 60 validation dates and changed picks."
            )
    return picks, coverage


def choose(rows):
    """Use V4's risk gates and objective. A challenger never replaces V4 here."""
    viable = [r for r in rows if r["key"] != "v4" and r["qualified"]]
    if not viable:
        raise ValueError("No V6 candidate passed validation. Keep V4 as reference.")
    return max(viable, key=lambda r: r["total_return"] + 0.25 * r["sharpe"])["key"]


def validate(picks, prices):
    window = prices[prices.date.between(START, TEST, inclusive="left")]
    rows = []
    for key, basket in picks.items():
        prior = basket[basket.date.between(START, TEST, inclusive="left")]
        result = evaluate(prior, window, H, BPS)
        m = result["metrics"]
        ok = (
            m["trades"] >= 250
            and not m["halted"]
            and m["drawdown"] > -0.20
            and m["total_return"] > 0
        )
        rows.append(
            {
                "key": key,
                "label": LABELS[key],
                "qualified": ok,
                "threshold": result["threshold"],
                **m,
            }
        )
        print(
            f"{LABELS[key]} | validation net {m['total_return']:.2%} | drawdown {m['drawdown']:.2%}",
            flush=True,
        )
    return choose(rows), rows


def contribution(runs):
    """Reconcile the realized P&L gap, including changes in reinvested capital."""
    ledgers = {
        name: {(t["signal_date"], t["ticker"]): t for t in run["trades"]}
        for name, run in runs.items()
    }
    v4, v6 = ledgers["v4"], ledgers["v6"]
    shared = v4.keys() & v6.keys()
    groups = {
        "shared": sorted(shared),
        "v6_only": sorted(v6.keys() - shared),
        "v4_only": sorted(v4.keys() - shared),
    }
    capital = runs["v4"]["curve"][0]["value"]
    result = {}
    for label, keys in groups.items():
        sums = {}
        for name, trades in ledgers.items():
            sums[name] = sum(trades[k]["pnl"] for k in keys if k in trades) / capital
        result[label] = {"trades": len(keys), "gap": sums["v6"] - sums["v4"]}
    return result


def replay(picks, prices, selected, validation):
    """Replay the locked challenger and V4 only. Never use this to choose a policy."""
    window = prices[prices.date >= TEST]
    pair = {"v4": "v4", "v6": selected}
    baskets = {name: picks[k].loc[picks[k].date >= TEST] for name, k in pair.items()}
    limits = {row["key"]: row["threshold"] for row in validation}
    runs = {
        name: evaluate(baskets[name], window, H, BPS, limits[k])
        for name, k in pair.items()
    }
    costs = []
    for fee in (0, BPS, 10, 20, 50):
        at_fee = (
            runs
            if fee == BPS
            else {
                name: simulate(basket, window, H, bps=fee)
                for name, basket in baskets.items()
            }
        )
        costs.append(
            {
                "bps": fee,
                "spy": at_fee["v4"]["metrics"]["spy_return"],
                **{
                    name: run["metrics"]["total_return"] for name, run in at_fee.items()
                },
            }
        )
    # Identical end-of-study liquidation for pending cohorts is an alternative
    # to leaving them in cash while SPY remains invested until the last day.
    liquidation = {
        name: simulate(basket, window, H, bps=BPS, liquidate_at_end=True)["metrics"]
        for name, basket in baskets.items()
    }
    report = {
        "start": runs["v4"]["curve"][0]["date"],
        "end": runs["v4"]["curve"][-1]["date"],
        "policy": LABELS[selected],
        "candidates": validation,
        "costs": costs,
        "liquidation_return": {
            name: m["total_return"] for name, m in liquidation.items()
        },
        "liquidation_metrics": liquidation,
        "contribution": contribution(runs),
        "v6_intervals": intervals(runs["v6"]["curve"], runs["v6"]["trades"], 2 * H),
        "intervals": paired_gain(runs["v6"], runs["v4"]),
        **{name: run["metrics"] for name, run in runs.items()},
    }
    return report, runs
