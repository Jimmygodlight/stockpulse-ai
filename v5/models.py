"""Annual rolling fits for forward, cross-sectional excess returns."""

import numpy as np
import pandas as pd
from joblib import Parallel, delayed

from v3.model import fit_daily, net_label

H = 40
BPS = 5
ENGINES = ("xgb", "lgb", "cat")
DEPTHS = (3, 5)
SUFFIX = {"xgb": "ubj", "lgb": "txt", "cat": "cbm"}
FEATURES = [
    "mom12",
    "mom6",
    "near_high",
    "reversal",
    "volatility",
    "stress",
    "market",
    "market_vol",
    "stress_reversal",
    "growth",
    "roa",
    "margin",
    "leverage",
    "growth_trend",
    "quality_trend",
    "sector_trend",
    "relative_trend",
]


def features(panel):
    trend = panel.factors["price"]
    sector = np.zeros_like(trend)
    for name in np.unique(panel.sector):
        cols = panel.sector == name
        mask = panel.eligible[:, cols]
        sector[:, cols] = ((trend[:, cols] * mask).sum(1) / mask.sum(1).clip(1))[
            :, None
        ]
    return np.concatenate(
        [
            panel.base[:, :, 1:],
            panel.accounts,
            sector[..., None],
            (trend - sector)[..., None],
        ],
        axis=2,
    ).astype("float32")


EXTENDED = FEATURES + [
    "quarter_momentum",
    "downside_risk",
    "volatility_change",
    "drawdown_63",
]


def eligible(panel):
    # The tree, the absolute-return screen and the ranking use the same universe.
    return (
        panel.eligible
        & np.isfinite(panel.reports["roa"])
        & np.isfinite(panel.reports["growth"])
    )


def extended_features(panel, base):
    """All rolling statistics include only bars through this close."""
    price = pd.DataFrame(panel.close)
    daily = price.pct_change(fill_method=None)
    risk = daily.rolling(126).std().clip(lower=0.004)
    mask = eligible(panel)

    def rank(values):
        return (
            (values.where(mask).rank(axis=1, pct=True) * 2 - 1)
            .fillna(0)
            .to_numpy(dtype="float32")
        )

    # Skip the last week in the trend measurement to reduce short-term reversal noise.
    extra = np.stack(
        [
            rank((price.shift(5) / price.shift(63) - 1) / risk),
            rank(daily.clip(upper=0).pow(2).rolling(63).mean()),
            rank(daily.rolling(21).std() / risk),
            rank(price / price.rolling(63).max()),
        ],
        axis=2,
    )
    return np.concatenate([base, extra], axis=2)


def direction(panel, x):
    """Adaptive ridge estimates of after-cost returns and the win indicator.

    A forecast for date t can only use labels with exits through t-1.
    Compute on the supplied history for both backtests and loaded models.
    """
    y = net_label(panel.close, panel.opening, H, BPS)
    valid = eligible(panel) & np.isfinite(y) & np.isfinite(x).all(axis=2)
    targets = np.stack(
        [np.where(valid, y.clip(-0.4, 0.4), 0.0), valid & (y > 0)], axis=-1
    )
    predictors = np.concatenate([np.ones((*x.shape[:2], 1)), x], axis=-1)
    est = fit_daily(predictors, targets, valid, lag=H + 1, window=1260)
    return est[:, :, 0], est[:, :, 1].clip(0, 1)


def samples(
    panel,
    x,
    cutoff,
    *,
    universe=None,
    audit=None,
    stride=10,
    window=1260,
    weighted=False,
    wins=False,
):
    # cutoff is the first prediction index. Even the latest exit must precede it.
    if stride < 1 or not 0 < cutoff <= len(panel.close):
        raise ValueError("Invalid training stride or cutoff")
    lo, hi = 0 if window is None else max(0, cutoff - window), cutoff - H
    if hi <= lo:
        raise ValueError("Insufficient price history")
    rows = slice(lo, hi, stride)
    y = net_label(panel.close[lo:cutoff], panel.opening[lo:cutoff], H, BPS)[:-H:stride]
    mask = panel.eligible if universe is None else universe
    valid = mask[rows] & np.isfinite(y) & np.isfinite(x[rows]).all(2)
    # Compare with the same day's peers. A win target bounds the influence of
    # a handful of unusually large moves. Neither target is a probability.
    outcome = (y > 0).astype(float) if wins else y.clip(-0.4, 0.4)
    outcome = np.where(valid, outcome, 0)
    target = outcome - (outcome.sum(1) / valid.sum(1).clip(1))[:, None]
    if valid.sum() < 1000:
        raise ValueError("Too few matured training examples")
    if audit is not None:
        signals = np.arange(lo, hi, stride)[valid.any(axis=1)]
        audit.append(
            {
                "first_signal": str(panel.dates[cutoff].date())
                if cutoff < len(panel.dates)
                else None,
                "training_start": str(panel.dates[signals[0]].date()),
                "sessions": len(signals),
                "training_through": str(panel.dates[cutoff - 1].date()),
                "last_exit": str(panel.dates[signals[-1] + H].date()),
                "examples": int(valid.sum()),
            }
        )
    data = x[rows][valid], target[valid]
    if weighted:
        # The daily labels overlap. Keep roughly the original total influence per
        # ten sessions. Only history beyond the original window decays.
        age = np.maximum(cutoff - 1260 - np.arange(lo, hi, stride), 0)
        weight = (stride / 10.0) * np.exp2(-age / 1260.0)
        return (*data, np.repeat(weight, valid.sum(axis=1)).astype("float32"))
    return data


def estimator(engine, depth):
    common = {
        "n_estimators": 80,
        "max_depth": depth,
        "learning_rate": 0.055,
        "random_state": 42,
    }
    if engine == "xgb":
        from xgboost import XGBRegressor

        return XGBRegressor(
            **common, n_jobs=1, tree_method="hist", min_child_weight=100
        )
    if engine == "lgb":
        from lightgbm import LGBMRegressor

        return LGBMRegressor(
            **common,
            n_jobs=1,
            num_leaves=2**depth,
            min_child_samples=100,
            verbosity=-1,
            deterministic=True,
            force_col_wise=True,
        )
    from catboost import CatBoostRegressor

    return CatBoostRegressor(
        **common, thread_count=1, verbose=False, allow_writing_files=False
    )


def fit(engine, depth, train, future, path=None):
    model = estimator(engine, depth)
    model.fit(*train)
    if engine == "lgb":
        model = model.booster_
    if path:
        model.save_model(str(path))
    return predict(engine, model, future)


def predict(engine, model, x):
    if engine == "lgb":
        return model.predict(x, num_threads=1)
    if engine == "cat":
        return model.predict(x, thread_count=1)
    return model.predict(x)


def reload_model(engine, depth, path):
    if engine == "lgb":
        from lightgbm import Booster

        return Booster(model_file=str(path))
    model = estimator(engine, depth)
    model.load_model(str(path))
    return model


def walk(panel, x, start, stop, specs, jobs, audit, *, universe=None):
    scores = {key: np.full(panel.close.shape, np.nan) for key in specs}
    for year in sorted(set(panel.dates.year[start:stop])):
        a = max(start, panel.dates.searchsorted(pd.Timestamp(year, 1, 1)))
        b = min(stop, panel.dates.searchsorted(pd.Timestamp(year + 1, 1, 1)))
        train = samples(panel, x, a, universe=universe, audit=audit)
        print(
            f"Year {year} | {len(train[1]):,} examples | {len(specs)} fits", flush=True
        )
        future = x[a:b].reshape(-1, x.shape[-1])
        preds = Parallel(n_jobs=min(jobs, len(specs)))(
            delayed(fit)(e, d, train, future) for e, d in specs
        )
        for key, pred in zip(specs, preds):
            scores[key][a:b] = pred.reshape(b - a, -1)
    return scores
