"""Measure direction, probability quality, and performance on matched calls."""

import numpy as np
import pandas as pd
from sklearn.metrics import log_loss, roc_auc_score

from .models import BASELINE, MODELS


def metrics(frame, name, cutoff=0.5):
    p = frame[name]
    mask = np.maximum(p, 1 - p) >= cutoff
    calls = frame.loc[mask]
    stats = {
        "model": name,
        "cutoff": cutoff,
        "rows": len(frame),
        "calls": len(calls),
        "dates": calls.date.nunique(),
        "coverage": mask.mean(),
    }
    if calls.empty:
        return stats
    y, p = calls.up, calls[name]
    predicted = p >= 0.5
    both = y.nunique() == 2
    return dict(
        **stats,
        predicted_up=predicted.mean(),
        accuracy=(predicted == y).mean(),
        balanced_accuracy=(predicted[y == 1].mean() + (~predicted[y == 0]).mean()) / 2
        if both
        else np.nan,
        up_precision=y[predicted].mean(),
        down_precision=1 - y[~predicted].mean(),
        auc=roc_auc_score(y, p) if both else np.nan,
        log_loss=log_loss(y, p, labels=[0, 1]),
        baseline_accuracy=((calls[BASELINE] >= 0.5) == y).mean(),
        baseline_loss=log_loss(y, calls[BASELINE], labels=[0, 1]),
    )


def choose(validation):
    """Rank challengers by accuracy then by probability loss on validation only."""
    candidates = pd.DataFrame([metrics(validation, m) for m in MODELS if m != BASELINE])
    return candidates.sort_values(["accuracy", "log_loss"], ascending=[False, True]).iloc[0].model


def paired_interval(frame, model, reference=BASELINE, block=20):
    """Approximate 95% CI for accuracy lift using moving blocks of whole dates."""
    correct = ((frame[model] >= 0.5) == frame.up).astype(int)
    ref = ((frame[reference] >= 0.5) == frame.up).astype(int)
    diff = (correct - ref).groupby(frame.date).agg(["sum", "size"]).to_numpy()
    n = len(diff)
    if n < 2 * block:
        return (np.nan, np.nan)
    rng = np.random.default_rng(42)
    starts = rng.integers(0, n, (2000, int(np.ceil(n / block))))
    sample = (starts[:, :, None] + np.arange(block)).reshape(len(starts), -1)[:, :n] % n
    totals = diff[sample].sum(axis=1)
    return np.quantile(totals[:, 0] / totals[:, 1], [0.025, 0.975])
