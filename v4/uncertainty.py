"""Paired circular block bootstrap of an already simulated strategy.

Each sampled session keeps the portfolio and SPY returns together with all
trades closing that day. Use blocks at least as long as a holding period to
allow for overlapping positions. Gaps with no trades are retained. The
bootstrap treats the observed path as approximately stationary. It does not
refit the model, replay the drawdown stop, or correct for model selection,
survivorship bias or structural breaks.
"""

from numbers import Integral

import numpy as np


def intervals(curve, trades, block):
    """Approximate 95% percentile intervals in fractions, using 2,000 samples.

    Excess return is the difference in cumulative returns over a period as
    long as the original one. Win rates count trades equally. Suppress sparse
    estimates with fewer than five blocks of data, exits in fewer than five
    distinct blocks, only one observed class, or >5% empty replicates.
    """
    if not isinstance(block, Integral) or block < 1:
        raise ValueError("block must be a positive number of trading sessions")
    result = {key: [None, None] for key in ("win_rate", "exceptional_rate", "excess_return")}
    n = len(curve) - 1
    if n < 5 * block:
        return result

    levels = np.array([(r["value"], r["spy"]) for r in curve], dtype=float)
    if not (np.isfinite(levels) & (levels > 0)).all():
        raise ValueError("Expected positive finite portfolio and benchmark values")
    exits = {r["date"]: i for i, r in enumerate(curve[1:])}
    # Columns: portfolio and SPY log returns, all wins and counts, subset wins and counts.
    daily = np.zeros((n, 6))
    daily[:, :2] = np.diff(np.log(levels), axis=0)
    for t in trades:
        day = exits[t["exit_date"]]
        won = t["pnl"] > 0
        daily[day, 2:4] += (won, 1)
        if t.get("exceptional", False):
            daily[day, 4:] += (won, 1)

    # Prefix sums avoid building a full resampled path for every replicate.
    rng = np.random.default_rng(42)
    prefix = np.vstack((np.zeros(6), daily, daily[:block])).cumsum(axis=0)
    totals = np.zeros((2000, 6))
    for offset in range(0, n, block):
        starts = rng.integers(n, size=len(totals))
        length = min(block, n - offset)
        totals += prefix[starts + length] - prefix[starts]

    def bounds(samples):
        return np.quantile(samples, (0.025, 0.975)).tolist()

    result["excess_return"] = bounds(np.expm1(totals[:, 0]) - np.expm1(totals[:, 1]))
    for key, col in (("win_rate", 2), ("exceptional_rate", 4)):
        wins, count = daily[:, col : col + 2].sum(axis=0)
        clusters = np.unique(np.flatnonzero(daily[:, col + 1]) // block)
        nonempty = totals[:, col + 1] > 0
        if 0 < wins < count and len(clusters) >= 5 and nonempty.mean() >= 0.95:
            result[key] = bounds(totals[nonempty, col] / totals[nonempty, col + 1])
    return result
