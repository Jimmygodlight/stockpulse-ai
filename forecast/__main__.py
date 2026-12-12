"""Run with python -m forecast history.csv. No cloud credentials needed."""

import argparse
import json
from hashlib import sha256
from pathlib import Path

import numpy as np
import pandas as pd
import sklearn
from threadpoolctl import threadpool_limits

from .features import ORIGINAL, TARGETS, build_features, label
from .metrics import choose, metrics, paired_interval
from .models import (
    BASELINE,
    MODELS,
    STACK,
    calibrate,
    evaluate_period,
    linear,
    predict,
    walk_forward,
)


def original_window(panel, test):
    """Approximate the published model's original training dates in scikit-learn."""
    data = panel[panel.ticker.isin(TARGETS) & (panel.date >= "2020-01-01")].copy()
    lead = data.groupby("ticker")[["date", "close"]].shift(-1)
    data["up"] = (lead.close > data.close).astype(int)
    data["label_date"] = lead.date
    train = data[data.date <= "2023-11-30"]
    train = train[train.groupby("ticker").cumcount() >= 49]
    if train.empty or train.label_date.max() >= test.date.min():
        raise ValueError("Cannot reproduce the original window with these dates")
    score = test[["date", "ticker"]].merge(
        data, on=["date", "ticker"], how="left", validate="one_to_one"
    )
    return linear(train, score, ORIGINAL, 1.0)


def latest_forecast(panel, data, history, selected, cutoff):
    last = panel[panel.ticker.isin(TARGETS) & (panel.date == panel.date.max())]
    if last.isna().any().any():
        raise ValueError("Missing inputs on the latest session. Check context series.")
    # Conservative one-session gap, identical to the historical fit rule.
    out = predict(data[data.label_date < last.date.min()], last)
    if selected == STACK:
        out[STACK] = calibrate(history, out)
    p = out[selected]
    return out[["date", "ticker"]].assign(
        model=selected,
        probability_up=p,
        threshold=cutoff,
        direction=np.where(
            np.maximum(p, 1 - p) < cutoff, "ABSTAIN", np.where(p >= 0.5, "UP", "NOT_UP")
        ),
    )


def run(panel, horizon, args):
    data = label(panel, horizon)
    history = walk_forward(data, args.validation_year, args.test_year)
    validation = history.dropna(subset=[STACK])
    selected = choose(validation)
    # Freeze a cutoff from validation scores. Test coverage is free to vary.
    threshold = np.maximum(validation[selected], 1 - validation[selected]).quantile(0.90)
    start = pd.Timestamp(args.test_year, 1, 1)
    test = evaluate_period(data, start, panel.date.max() + pd.Timedelta(days=1), history)
    if horizon == 1 and args.test_year >= 2024 and panel.date.min() <= pd.Timestamp("2020-01-02"):
        test["original_window"] = original_window(panel, test)
    rows = []
    for period, scores in [("validation", validation), ("test", test)]:
        names = MODELS + (["original_window"] if "original_window" in scores else [])
        for name in names:
            rows.append(dict(period=period, **metrics(scores, name)))
        for cutoff in [0.55, 0.60, 0.65, 0.70, 0.75, threshold]:
            rows.append(dict(period=period, **metrics(scores, selected, cutoff)))
    table = pd.DataFrame(rows)
    lo, hi = paired_interval(test, selected, block=max(20, horizon))
    print(
        f"\n{horizon} session(s) | selected {selected} | validation 90th percentile {threshold:.4f}"
    )
    print(
        table[table.period == "test"][
            [
                "model",
                "cutoff",
                "calls",
                "coverage",
                "accuracy",
                "baseline_accuracy",
                "predicted_up",
                "auc",
                "log_loss",
            ]
        ]
        .round(4)
        .to_string(index=False)
    )
    print(f"95% block interval for accuracy gain vs {BASELINE}: [{lo:.2%}, {hi:.2%}]")
    folder = args.output / f"{horizon}d"
    folder.mkdir(parents=True, exist_ok=True)
    table.to_csv(folder / "metrics.csv", index=False)
    breakdown = []
    for period, scores in [("validation", validation), ("test", test)]:
        scores.to_csv(folder / f"{period}.csv", index=False)
        for key, groups in [("year", scores.date.dt.year), ("ticker", scores.ticker)]:
            for group, subset in scores.groupby(groups):
                breakdown.append(
                    dict(period=period, dimension=key, group=group, **metrics(subset, selected))
                )
    pd.DataFrame(breakdown).to_csv(folder / "breakdown.csv", index=False)
    latest = latest_forecast(panel, data, history, selected, threshold)
    # Keep a dated copy for prospective checks. Re-running today never revises
    # the first forecast recorded for a given date in this output folder.
    archive = folder / "forward"
    archive.mkdir(exist_ok=True)
    snapshot = archive / f"{latest.date.iloc[0].date()}.csv"
    if not snapshot.exists():
        latest.to_csv(snapshot, mode="x", index=False)
    latest.to_csv(folder / "latest.csv", index=False)
    return {
        "model": selected,
        "cutoff": float(threshold),
        "accuracy_gain_interval": [float(x) if np.isfinite(x) else None for x in (lo, hi)],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prices", type=Path)
    parser.add_argument("--validation-year", type=int, default=2019)
    parser.add_argument("--test-year", type=int, default=2025)
    parser.add_argument("--horizons", type=int, nargs="+", default=[1], choices=[1, 3, 5, 10])
    parser.add_argument("--output", type=Path, default=Path("results"))
    args = parser.parse_args()
    if args.validation_year >= args.test_year:
        parser.error("Choose a validation year before the test year")
    panel = build_features(pd.read_csv(args.prices))
    if panel.date.min().year >= args.validation_year - 2 or panel.date.max().year < args.test_year:
        parser.error("Provide history before both calibration years and through the test period")
    meta = {
        "sha256": sha256(args.prices.read_bytes()).hexdigest(),
        "sklearn": sklearn.__version__,
        "numpy": np.__version__,
        "pandas": pd.__version__,
        "validation_year": args.validation_year,
        "test_year": args.test_year,
        "last_session": str(panel.date.max().date()),
    }
    with threadpool_limits(limits=1):
        meta["runs"] = {h: run(panel, h, args) for h in args.horizons}
    (args.output / "run.json").write_text(json.dumps(meta, indent=2) + "\n")


if __name__ == "__main__":
    main()
