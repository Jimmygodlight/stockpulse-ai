"""Rolling stock selection. Signals are generated after a complete US close."""

from collections import deque

import numpy as np
import pandas as pd

from v3.model import fit_daily, net_label
from v4.__main__ import START, TEST
from v4.signals import orders, train
from v5.models import BPS, H
from v6.strategy import adjusted, market

LABELS = {
    "v4": "V4 growth",
    "v6": "V6 volatility",
    "limits": "Concentration limits",
    "sector": "Sector leadership",
    "trend": "Trend consistency",
    "confidence": "Calibrated wins",
    "edge": "Relative return model",
    "earnings": "Reported earnings",
    "events": "Market events",
    "combined": "Earnings and events",
}
CONTROLS = ("v4", "v6")
# Isolate the effect of each ranking from the optional concentration limits.
for _key in set(LABELS) - {*CONTROLS, "limits"}:
    LABELS[_key + "_base"] = LABELS[_key] + " · V6 sizing"
    LABELS[_key] += " · capped"


def calibrate(raw, realized, eligible):
    """Shrink out-of-sample win frequencies toward the original estimate.

    One contribution per decision date per 2.5-point band, regardless of the
    stock count. A signal becomes usable only at the close of its exit day.
    """
    bands = np.clip(np.floor(np.nan_to_num(raw) * 40), 0, 39).astype(int)
    valid = eligible & np.isfinite(raw) & np.isfinite(realized)
    rows, cols = np.nonzero(valid)
    bucket = rows * 40 + bands[rows, cols]

    def counts(weights=None):
        return np.bincount(bucket, weights=weights, minlength=len(raw) * 40).reshape(
            -1, 40
        )

    n = counts()
    daily = counts(realized[rows, cols] > 0) / n.clip(min=1)

    def past(values):
        return (
            pd.DataFrame(values)
            .rolling(756, min_periods=1)
            .sum()
            .shift(H, fill_value=0)
            .to_numpy()[np.arange(len(raw))[:, None], bands]
        )

    return (126 * raw + past(daily)) / (126 + past(n > 0))


def rank(values, valid):
    frame = pd.DataFrame(np.where(valid, values, np.nan))
    return (
        (
            (2 * frame.rank(axis=1) - 1)
            / frame.count(axis=1).clip(lower=1).to_numpy()[:, None]
            - 1
        )
        .fillna(0)
        .to_numpy()
    )


def relative(panel):
    result = np.zeros_like(panel.close)
    for sector in np.unique(panel.sector):
        use = panel.sector == sector
        result[:, use] = rank(panel.factors["price"][:, use], panel.eligible[:, use])
    return result


def persistence(panel):
    """Reward a trend with broad participation across its constituent days."""
    returns = pd.DataFrame(panel.close).pct_change(fill_method=None)
    positive = returns.gt(0).rolling(126).mean().shift(5)
    downside = returns.clip(upper=0).pow(2).rolling(63).mean().pow(0.5)
    return 0.65 * rank(positive, panel.eligible) - 0.35 * rank(downside, panel.eligible)


def relative_model(panel, sector, smooth, realized, eligible):
    """Rank expected excess returns from same-date, cross-sectionally centered labels."""
    known = eligible & np.isfinite(realized)

    def center(values):
        a = np.where(known, values, 0.0)
        return np.where(known, a - (a.sum(1) / known.sum(1).clip(min=1))[:, None], 0)

    y = np.stack([center(realized.clip(-0.40, 0.40)), center(realized > 0)], axis=-1)
    x = np.concatenate(
        (
            panel.base[:, :, :6],
            panel.accounts,
            np.stack([sector, smooth, smooth * panel.factors["growth"]], axis=-1),
        ),
        axis=-1,
    )
    estimate = fit_daily(x, y, known, lag=H, window=1260)
    return 0.75 * rank(estimate[:, :, 0], eligible) + 0.25 * rank(
        estimate[:, :, 1], eligible
    )


def allocate(
    panel, score, eligible, raw, calibrated, sizes, *, capped=True, prior=None
):
    """Limit planned weights across 40 overlapping cohorts at original capital.

    Only past decisions count. Exposure is in fractions of a daily allocation.
    Market drift and changing sleeve balances can move actual weights.
    """
    first = panel.dates.searchsorted(START)
    _, sector = np.unique(panel.sector, return_inverse=True)
    stock = np.zeros(len(panel.names))
    totals = np.zeros(int(sector.max()) + 1)
    last = np.full(len(stock), -H)
    active = deque()
    rows = []
    if prior is not None:
        # Seed real paper budgets with logged decisions. Unobserved sessions
        # allocate no capital, even when a fresh historical fit would have traded.
        first = len(panel.dates) - 1
        index = {name: j for j, name in enumerate(panel.names)}
        for i in range(max(0, first - H + 1), first):
            for order in prior.get(panel.dates[i].date().isoformat(), []):
                if order["ticker"] not in index:
                    raise ValueError(
                        f"Missing history for journal stock {order['ticker']}"
                    )
                j = index[order["ticker"]]
                last[j] = i
                stock[j] += order["weight"]
                totals[sector[j]] += order["weight"]
    for i in range(first, len(panel.dates)):
        while active and active[0][0] <= i - H:
            _, j, w = active.popleft()
            stock[j] -= w
            totals[sector[j]] -= w
        taken = set()
        valid = np.flatnonzero(
            eligible[i] & np.isfinite(score[i]) & (i - last >= H // 4)
        )
        for j in valid[np.argsort(-score[i, valid], kind="stable")]:
            group = sector[j]
            if group in taken:
                continue
            size = min(sizes[i, j], 1 / 3)
            if capped:
                size = min(size, 0.025 * H - stock[j], 0.20 * H - totals[group])
            if not np.isfinite(size) or size <= 0 or (capped and size < 0.01):
                continue
            active.append((i, j, size))
            stock[j] += size
            totals[group] += size
            last[j] = i
            taken.add(group)
            rows.append(
                (
                    panel.dates[i],
                    panel.names[j],
                    size,
                    raw[i, j],
                    score[i, j],
                    calibrated[i, j],
                )
            )
            if len(taken) == 3:
                break
    return pd.DataFrame(
        rows, columns=["date", "ticker", "weight", "probability", "score", "calibrated"]
    )


def generate(panel, prices, extras=None, locked=None, *, prior=None):
    """Keep V4 and V6 exact. Forward mode bypasses all challenger selection."""
    if locked is not None and locked not in set(LABELS) - set(CONTROLS):
        raise ValueError("Unknown V6.1 policy")
    extras = extras or {}
    recipe = locked.removesuffix("_base") if locked else None
    if prior is not None:
        for key in ("events", "earnings"):
            if recipe in (key, "combined") and (
                key not in extras or not np.any(extras[key][-1])
            ):
                raise ValueError(
                    f"No active {key} signals. Supply updated inputs before recording."
                )
    state = market(panel, prices)
    vol = adjusted(panel, "volatility", state)
    estimate = train(panel, H, BPS, True)
    expected, raw = estimate
    pool = (
        panel.eligible
        & np.isfinite(panel.reports["growth"])
        & np.isfinite(panel.reports["roa"])
    )
    valid = pool & (expected > 0) & (raw >= 0.50)
    realized = net_label(panel.close, panel.opening, H, BPS)
    prob = calibrate(raw, realized, valid)
    core = panel.factors["growth"]
    result = {}
    for k, p in zip(CONTROLS, (panel, vol)):
        if prior is None:
            result[k] = orders(p, H, "growth", estimate, START)
        else:
            result[k] = allocate(
                panel, core, valid, raw, prob, p.size, capped=False, prior=prior[k]
            ).drop(columns="calibrated")
    validation = np.flatnonzero((panel.dates >= START) & (panel.dates < TEST))[:-H]

    def add(key, score, mask=valid):
        for label in [key] if key == "limits" else [key, key + "_base"]:
            if locked is None or label == locked:
                result[label] = allocate(
                    panel,
                    score,
                    mask,
                    raw,
                    prob,
                    vol.size,
                    capped=label == key,
                    prior=None if prior is None else prior["v61"],
                )

    add("limits", core)
    if recipe in (None, "sector", "edge"):
        sector = relative(panel)
        add("sector", 0.80 * core + 0.20 * sector)
    if recipe in (None, "trend", "edge"):
        smooth = persistence(panel)
        add("trend", 0.80 * core + 0.20 * smooth)
    if recipe in (None, "confidence"):
        add(
            "confidence", 0.85 * core + 0.15 * rank(prob, valid), valid & (prob >= 0.50)
        )
    if recipe in (None, "edge"):
        alpha = relative_model(panel, sector, smooth, realized, pool)
        add("edge", 0.85 * core + 0.15 * alpha)
    coverage = {}
    for key, effect in extras.items():
        if (
            key not in ("earnings", "events")
            or effect.shape != core.shape
            or not np.isfinite(effect).all()
        ):
            raise ValueError("Expected finite, aligned earnings or event effects")
        days = int(((effect[validation] != 0) & valid[validation]).any(axis=1).sum())
        coverage[key] = days
        if recipe == key or days >= 60:
            add(key, core + effect)
    if recipe == "combined" or (
        not locked and all(coverage.get(k, 0) >= 60 for k in ("earnings", "events"))
    ):
        if not {"earnings", "events"} <= extras.keys():
            raise ValueError("Combined policy requires earnings and events")
        add(
            "combined",
            core + np.clip(extras["earnings"] + extras["events"], -0.12, 0.12),
        )
    if locked and locked not in result:
        raise ValueError(f"Missing input for {locked} policy")
    return result, coverage
