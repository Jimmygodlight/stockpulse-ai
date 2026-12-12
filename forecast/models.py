"""Expanding window fits and out-of-fold probability calibration."""

import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from .features import ORIGINAL, TARGETS

INPUTS = ["original", "linear", "pooled", "trees", "reversal"]
BASELINE = "majority"
STACK = "stack"
MODELS = [BASELINE, *INPUTS, STACK]
NON_FEATURES = {"ticker", "date", "close", "label_date", "up"}
REVERSAL = [
    "shock",
    "residual",
    "excess_5",
    "gap",
    "intraday",
    "close_location",
    "spy_1",
    "spy_5",
    "volatility_20d",
    "vol_ratio",
    "spy_trend",
]


def linear(train, score, features, c):
    # Learn ticker encodings and scaling on the training partition only.
    x = pd.get_dummies(train[[*features, "ticker"]], dtype=float)
    z = pd.get_dummies(score[[*features, "ticker"]], dtype=float)
    model = make_pipeline(StandardScaler(), LogisticRegression(C=c, max_iter=500))
    model.fit(x, train.up)
    return model.predict_proba(z.reindex(columns=x.columns, fill_value=0))[:, 1]


def predict(train, score):
    if train.empty or score.empty or train.label_date.max() >= score.date.min():
        raise ValueError("Expected nonempty, chronologically separated partitions")
    core = train[train.ticker.isin(TARGETS)]
    if core.up.nunique() != 2 or set(core.ticker) != set(TARGETS):
        raise ValueError("Insufficient training history for both classes and all targets")
    features = [col for col in train.columns if col not in NON_FEATURES]
    out = score[["date", "ticker"]].copy()
    out[BASELINE] = core.up.mean()
    out["original"] = linear(core, score, ORIGINAL, 1.0)
    out["linear"] = linear(core, score, features, 0.0005)
    out["pooled"] = linear(train, score, features, 0.0002)
    out["reversal"] = linear(train, score, REVERSAL, 0.0002)
    # Shallow trees, large leaves and no random validation split.
    trees = HistGradientBoostingClassifier(
        max_iter=60,
        learning_rate=0.045,
        max_leaf_nodes=7,
        min_samples_leaf=200,
        l2_regularization=12,
        early_stopping=False,
        random_state=42,
    ).fit(train[features], train.up)
    out["trees"] = trees.predict_proba(score[features])[:, 1]
    return out


def calibrate(history, scores):
    """Fit a regularized logistic stack on prior out-of-fold probabilities."""
    if history.label_date.max() >= scores.date.min():
        raise ValueError("Calibration labels must predate forecasting")
    model = LogisticRegression(C=1.0).fit(history[INPUTS], history.up)
    return model.predict_proba(scores[INPUTS])[:, 1]


def split(data, start, end):
    # At a boundary, discard any training example whose outcome wasn't known yet.
    train = data[data.label_date < start]
    score = data[(data.date >= start) & (data.label_date < end) & data.ticker.isin(TARGETS)]
    return train, score


def evaluate_period(data, start, end, history=None):
    train, score = split(data, start, end)
    out = predict(train, score)
    if history is not None:
        out[STACK] = calibrate(history, out)
    out[["label_date", "up"]] = score[["label_date", "up"]]
    return out.reset_index(drop=True)


def walk_forward(data, first_year, test_year):
    # Two initial years supply forecasts for the first stack fit.
    folds = []
    for year in range(first_year - 2, test_year):
        past = pd.concat(folds) if len(folds) >= 2 else None
        folds.append(evaluate_period(data, f"{year}-01-01", f"{year + 1}-01-01", past))
    return pd.concat(folds, ignore_index=True)
