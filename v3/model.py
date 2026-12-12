"""Daily refits of three two-output ridge regressions on matured labels only."""

import numpy as np
import pandas as pd

POLICIES = {"daily": None, "selective": 0.52, "rare": 0.58}
HORIZONS = (1, 0, 5, 10, 20)


def inputs(prices):
    if prices.duplicated(["date", "ticker"]).any():
        raise ValueError("Duplicate bars")
    if not (prices[["open", "close", "high", "low"]] > 0).all().all():
        raise ValueError("Invalid bar prices")
    dates = pd.DatetimeIndex(prices.loc[prices.ticker == "SPY", "date"].sort_values())
    if len(dates) < 252 or not prices.date.isin(dates).all():
        raise ValueError("Supply at least 252 complete SPY dates")
    names = sorted(set(prices.ticker) - {"SPY"})

    def wide(field):
        return prices.pivot(index="date", columns="ticker", values=field).reindex(dates)[names]

    c, o, v = wide("close"), wide("open"), wide("volume")
    spy = prices[prices.ticker == "SPY"].set_index("date").close.reindex(dates)
    ret = c.pct_change(fill_method=None)
    risk = ret.rolling(20).std().clip(lower=0.003)
    momentum = c / c.shift(20) - 1
    eligible = (c.rolling(127).count() == 127) & (v.rolling(20).mean() > 0) & (v > 0)
    if "added" in prices:
        added = prices.groupby("ticker").added.first().reindex(names)
        cutoff = pd.to_datetime(added, errors="raise").to_numpy()
        eligible &= dates.to_numpy()[:, None] >= cutoff[None, :]
    # 18% annual stock volatility target. A weak market cuts new exposure by 75%.
    exposure = (
        (0.18 / (risk * np.sqrt(252)))
        .clip(upper=1)
        .mul(np.where(spy >= spy.rolling(200).mean(), 1.0, 0.25), axis=0)
    )

    def rank(x):
        return (x.where(eligible).rank(axis=1, pct=True) - 0.5) * 2

    def design(*features):
        return np.stack(
            [np.ones(c.shape), *[np.clip(f.to_numpy(), -3, 3) for f in features]], axis=2
        )

    relative = rank(momentum)
    market = (spy / spy.rolling(126).mean() - 1) * 10
    stress = spy.pct_change().rolling(20).std() * 100
    vol = rank(risk)
    high, low = wide("high"), wide("low")
    experts = {
        "trend": design(
            relative, rank(c.shift(5) / c.shift(126) - 1), rank(c / c.rolling(63).max()), vol
        ),
        "reversal": design(
            ret / risk,
            rank(c / c.shift(5) - 1),
            (o / c.shift() - 1) / risk,
            (c - low) / (high - low).replace(0, np.nan) - 0.5,
            v / v.rolling(20).mean() - 1,
        ),
        "regime": design(
            vol,
            relative.mul(market, axis=0),
            vol.mul(stress, axis=0),
            ret.rolling(63).corr(spy.pct_change()),
            rank(c / c.rolling(50).mean()),
        ),
    }
    mask = eligible.to_numpy().copy()
    for x in experts.values():
        mask &= np.isfinite(x).all(axis=2)
    return (
        dates,
        np.array(names),
        c.to_numpy(),
        o.to_numpy(),
        mask,
        experts,
        risk.to_numpy(),
        exposure.to_numpy(),
    )


def net_label(c, o, h, bps):
    """Signal t. For overnight trades wait until t+1 close before entry."""
    lag = h if h else 2
    price = o if h else c
    exit_price = c if h else o
    y = np.full_like(c, np.nan, dtype=float)
    fee = bps / 10000
    y[:-lag] = exit_price[lag:] / price[1 : len(c) - lag + 1] * (1 - fee) / (1 + fee) - 1
    return y


def fit_daily(x, outcomes, valid, lag, window=756):
    """Batched rolling normal equations. Day t only sees exits through t."""
    a = np.where(valid[:, :, None], x, 0.0)
    xt = a.transpose(0, 2, 1)

    def rolling(products):
        sums = np.cumsum(products, axis=0)
        sums[window:] -= sums[:-window].copy()
        return sums[:-lag]

    gram = rolling(xt @ a)
    targets = rolling(xt @ outcomes)
    penalty = np.eye(x.shape[2]) * 1500
    penalty[0, 0] = 1.0e-6
    weights = np.linalg.solve(gram + penalty, targets)
    preds = np.full((*x.shape[:2], 2), np.nan)
    preds[lag:] = x[lag:] @ weights
    preds[lag:][gram[:, 0, 0] < 1000] = np.nan
    return preds


def predict(panel, h, bps):
    dates, names, c, o, mask, experts, risk, exposure = panel
    y = net_label(c, o, h, bps)
    valid = mask & np.isfinite(y)
    cap = 0.15 * np.sqrt(max(h, 1))
    outcomes = np.stack(
        [np.where(valid, np.clip(y, -cap, cap), 0.0), (valid & (y > 0)).astype(float)], axis=2
    )
    votes = {name: fit_daily(x, outcomes, valid, h or 2) for name, x in experts.items()}
    avg = sum(votes.values()) / len(votes)
    score = np.where(mask, avg[:, :, 0], np.nan)
    return {
        "score": score,
        "weight": exposure / 3,
        "priority": score / risk,
        "probability": avg[:, :, 1].clip(0, 1),
        **{k: v[:, :, 0] for k, v in votes.items()},
    }


def picks(panel, forecasts, policy, start):
    dates, names = panel[:2]
    score = forecasts["score"]
    eligible = np.isfinite(score) & np.isfinite(forecasts["priority"]) & (dates >= start)[:, None]
    cutoff = POLICIES[policy]
    if cutoff is not None:
        eligible &= (score > 0) & (forecasts["probability"] >= cutoff)
    order = np.argsort(np.where(eligible, -forecasts["priority"], np.inf), axis=1, kind="stable")[
        :, :3
    ]
    i, j = np.where(np.take_along_axis(eligible, order, axis=1))
    return pd.DataFrame(
        {
            "date": dates[i],
            "ticker": names[order[i, j]],
            "weight": forecasts["weight"][i, order[i, j]],
        }
    )


def momentum(panel):
    """12-to-1 month price strength divided by trailing six-month volatility."""
    close = pd.DataFrame(panel[2])
    strength = close.shift(21) / close.shift(252) - 1
    vol = close.pct_change(fill_method=None).rolling(126).std()
    return (strength / vol.where(vol > 0)).to_numpy()
