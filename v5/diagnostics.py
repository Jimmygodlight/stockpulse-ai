"""Post-selection diagnostics. No evaluation label feeds the decision policy."""

import numpy as np
import pandas as pd

from v3.model import net_label
from v3.portfolio import simulate
from v5.models import BPS, H


def rank_metrics(scores, returns):
    """Equal weight per session. Quintiles exclude names with no observed label."""
    valid = np.isfinite(scores) & np.isfinite(returns)
    signals = pd.DataFrame(scores).where(valid)
    labels = pd.DataFrame(returns).where(valid)
    rank = signals.rank(axis=1)
    count = signals.count(axis=1)
    # Correlation of average ranks is Spearman's rho (ties share a rank).
    days = (count >= 5) & (rank.max(axis=1) > rank.min(axis=1))
    ic = rank[days].corrwith(labels[days].rank(axis=1), axis=1).dropna()
    k = count // 5
    top = labels.where(rank.gt(count - k, axis=0)).mean(axis=1)
    low = labels.where(rank.le(k, axis=0)).mean(axis=1)
    spread = (top - low)[days].dropna()
    return {
        "rank_ic": float(ic.mean()) if len(ic) else None,
        "spread": float(spread.mean()) if len(spread) else None,
        "rank_days": len(ic),
        "spread_days": len(spread),
    }


def diagnostics(panel, start, scores, trades, picks, prices, base_rate):
    labels = net_label(panel.close[start:], panel.opening[start:], H, BPS)
    result = rank_metrics(scores, labels)
    estimates = np.array([t["win_estimate"] for t in trades], float)
    won = np.array([t["pnl"] > 0 for t in trades], float)
    liquidation = simulate(picks, prices, H, bps=BPS, liquidate_at_end=True)
    return dict(
        **result,
        scored_trades=len(trades),
        brier=float(np.mean((estimates - won) ** 2)) if trades else None,
        base_brier=float(np.mean((base_rate - won) ** 2)) if trades else None,
        base_rate=base_rate,
        liquidation_return=liquidation["metrics"]["total_return"],
    )


def paired_gain(current, previous, block=2 * H):
    """Resample identical contiguous blocks of exit days for both policies.

    Keep daily NAV changes and each policy's own win/count pairs together.
    """

    def daily(run):
        dates = {r["date"]: i for i, r in enumerate(run["curve"][1:])}
        values = np.array([r["value"] for r in run["curve"]])
        result = np.zeros((len(dates), 3))
        result[:, 0] = np.diff(np.log(values))
        for trade in run["trades"]:
            result[dates[trade["exit_date"]], 1:] += (trade["pnl"] > 0, 1)
        return result

    if [r["date"] for r in current["curve"]] != [r["date"] for r in previous["curve"]]:
        raise ValueError("Paired gain requires identical trading calendars")
    matrix = np.column_stack([daily(current), daily(previous)])
    n = len(matrix)
    bounds = {"return_gap": [None, None], "win_gap": [None, None]}
    if n < 5 * block:
        return bounds
    prefix = np.vstack([np.zeros(6), matrix, matrix[:block]]).cumsum(axis=0)
    rng = np.random.default_rng(42)
    totals = np.zeros((2000, 6))
    for offset in range(0, n, block):
        idx = rng.integers(n, size=len(totals))
        totals += prefix[idx + min(block, n - offset)] - prefix[idx]
    bounds["return_gap"] = np.quantile(
        np.exp(totals[:, 0]) - np.exp(totals[:, 3]), (0.025, 0.975)
    ).tolist()
    has_trades = (totals[:, 2] > 0) & (totals[:, 5] > 0)
    if has_trades.mean() >= 0.95 and all(
        len(np.unique(np.flatnonzero(matrix[:, i]) // block)) >= 5 for i in (2, 5)
    ):
        logs = totals[has_trades]
        bounds["win_gap"] = np.quantile(
            logs[:, 1] / logs[:, 2] - logs[:, 4] / logs[:, 5], (0.025, 0.975)
        ).tolist()
    return bounds
