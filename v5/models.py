"""Annual rolling fits for forward, cross-sectional excess returns."""

import numpy as np
import pandas as pd
from joblib import Parallel, delayed

from v3.model import net_label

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


def samples(panel, x, cutoff):
    # cutoff is the first prediction index. Even the latest exit must precede it.
    lo, hi = max(0, cutoff - 1260), cutoff - H
    if hi <= lo:
        raise ValueError("Insufficient price history")
    rows = slice(lo, hi, 10)
    y = net_label(panel.close[lo:cutoff], panel.opening[lo:cutoff], H, BPS)[:-H:10]
    valid = panel.eligible[rows] & np.isfinite(y) & np.isfinite(x[rows]).all(2)
    clipped = np.where(valid, y.clip(-0.4, 0.4), 0)
    target = clipped - (clipped.sum(1) / valid.sum(1).clip(1))[:, None]
    if valid.sum() < 1000:
        raise ValueError("Too few matured training examples")
    return x[rows][valid], target[valid]


def estimator(engine, depth):
    common = dict(
        n_estimators=80, max_depth=depth, learning_rate=0.055, random_state=42
    )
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


def walk(panel, x, start, stop, specs, jobs, audit):
    scores = {key: np.full(panel.close.shape, np.nan) for key in specs}
    for year in sorted(set(panel.dates.year[start:stop])):
        a = max(start, panel.dates.searchsorted(pd.Timestamp(year, 1, 1)))
        b = min(stop, panel.dates.searchsorted(pd.Timestamp(year + 1, 1, 1)))
        train = samples(panel, x, a)
        audit.append(
            dict(
                first_signal=str(panel.dates[a].date()),
                training_through=str(panel.dates[a - 1].date()),
                examples=len(train[1]),
            )
        )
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
