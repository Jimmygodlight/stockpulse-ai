"""Controlled comparisons of data inputs under the fixed V5.1 trading rules."""

import numpy as np
import pandas as pd

from v5.context import CONTEXT_FEATURES, context_features
from v5.factors import FACTOR_FEATURES, factor_features
from v5.models import EXTENDED, eligible, estimator, samples
from v5.research import START, TEST, basket, select, validation_metrics

CONTROL = "V5.1"
DAILY = "Daily"
HISTORY = "Long history"
FACTORS = "Long + volume & filings"
CONTEXT = "Long + volume, filings & ETFs"
DAILY_WINS = "Daily win target"
HISTORY_WINS = "Long win target"
RECIPES = (DAILY, HISTORY, FACTORS, CONTEXT, DAILY_WINS, HISTORY_WINS)
POLICY = {"engine": "xgb", "depth": 5, "mix": 0.85, "defensive": False}


def names(recipe):
    if recipe not in (CONTROL, *RECIPES):
        raise ValueError("Unknown training dataset")
    columns = EXTENDED.copy()
    if recipe in (FACTORS, CONTEXT):
        columns.extend(FACTOR_FEATURES)
    if recipe == CONTEXT:
        columns.extend(CONTEXT_FEATURES)
    return columns


def augment(panel, prices, x, recipe, context):
    """Build a prefix-ordered feature cube so variants can share one allocation."""
    names(recipe)
    if recipe == CONTEXT and context is None:
        raise ValueError("This model needs ETF data. Use --context FILE or --refresh.")
    blocks = [x]
    if recipe in (FACTORS, CONTEXT):
        blocks.append(factor_features(panel, prices))
    if recipe == CONTEXT:
        blocks.append(context_features(panel, prices, context))
    return np.concatenate(blocks, axis=-1) if len(blocks) > 1 else x


def train(panel, cube, recipe, cutoff, jobs, audit):
    k = len(names(recipe))
    if cube.shape[-1] < k:
        raise ValueError("Incomplete feature set")
    legacy = recipe == CONTROL
    x = cube[:, :, :k]
    data = samples(
        panel,
        x,
        cutoff,
        universe=eligible(panel),
        audit=audit,
        stride=10 if legacy else 1,
        window=1260 if recipe in (CONTROL, DAILY, DAILY_WINS) else None,
        weighted=not legacy,
        wins=recipe in (DAILY_WINS, HISTORY_WINS),
    )
    model = estimator("xgb", POLICY["depth"])
    model.set_params(n_jobs=jobs)
    model.fit(*data[:2], sample_weight=None if legacy else data[2])
    return model


def predict_years(panel, cube, recipe, start, stop, jobs, audit, raw=None):
    """Annual out-of-sample prediction. A fit never sees the signal-year labels."""
    if raw is None:
        raw = np.full(panel.close.shape, np.nan)
    k = len(names(recipe))
    for year in sorted(set(panel.dates[start:stop].year)):
        first = max(start, panel.dates.searchsorted(pd.Timestamp(year, 1, 1)))
        last = min(stop, panel.dates.searchsorted(pd.Timestamp(year + 1, 1, 1)))
        model = train(panel, cube, recipe, first, jobs, audit)
        print(f"{year} | {recipe} | {audit[-1]['examples']:,} examples", flush=True)
        future = cube[first:last, :, :k]
        raw[first:last] = model.predict(future.reshape(-1, k)).reshape(last - first, -1)
    return raw


def compare(panel, cube, screen, prices, jobs):
    """Compare sample windows, new inputs and targets against locked V5.1."""
    a, b = (panel.dates.searchsorted(d) for d in (START, TEST))
    if (
        a < 1260
        or len(panel.dates) - b < 120
        or any((panel.dates.year == y).sum() < 230 for y in (2022, 2023, 2024))
    ):
        raise ValueError(
            "Need 1,260 sessions before 2022, 230+ per validation year and 120 replay sessions"
        )
    val = prices[prices.date.between(START, TEST, inclusive="left")]
    rows, outputs, audits = [], {}, {}
    for recipe in (CONTROL, *RECIPES):
        if len(names(recipe)) > cube.shape[-1]:
            continue
        audits[recipe] = []
        raw = predict_years(panel, cube, recipe, a, b, jobs, audits[recipe])
        outputs[recipe] = raw
        picks = basket(panel, raw, POLICY["mix"], a, b, screen)
        metrics = validation_metrics(picks, val)
        rows.append(
            {
                "id": recipe,
                **POLICY,
                **metrics,
                "features": len(names(recipe)),
                "examples": audits[recipe][-1]["examples"],
                "target": "relative wins"
                if recipe in (DAILY_WINS, HISTORY_WINS)
                else "relative return",
            }
        )
        print(f"{recipe}: validation net {metrics['total_return']:.2%}", flush=True)
    # Select the strongest expansion for measurement even if the control wins.
    choice = select(rows[1:])
    return rows, choice, b, outputs, audits


def experiment(panel, prices, cube, screen, folder, jobs):
    """Lock the data variant before simulating either policy on the replay years."""
    import json

    rows, choice, b, outputs, audits = compare(panel, cube, screen, prices, jobs)
    pd.DataFrame(rows).to_csv(folder / "validation.csv", index=False)
    (folder / "selection.json").write_text(
        json.dumps(choice, allow_nan=False, indent=2), encoding="utf-8"
    )
    recipe = choice["id"]
    print("Expanded challenger locked on validation:", recipe, flush=True)
    if choice["objective"] <= rows[0]["objective"]:
        print(
            "Original V5.1 scored higher or tied. This is a research comparison.",
            flush=True,
        )
    for candidate in (CONTROL, recipe):
        predict_years(
            panel,
            cube,
            candidate,
            b,
            len(panel.dates),
            jobs,
            audits[candidate],
            outputs[candidate],
        )
    return choice, b, outputs[recipe], audits[recipe], outputs[CONTROL], rows[0]


def refit(panel, cube, recipe, jobs, prices, context_used):
    """Fit on matured history for the watchlist only, never the replay."""
    audit = []
    cutoff = len(panel.dates)
    model = train(panel, cube, recipe, cutoff, jobs, audit)
    data = audit[0]
    baseline = samples(
        panel, cube[:, :, : len(EXTENDED)], cutoff, universe=eligible(panel)
    )
    summary = {
        "recipe": recipe,
        "first_date": str(panel.dates[0].date()),
        "bars": len(prices),
        "equities": len(panel.names),
        "features": len(names(recipe)),
        "final_examples": data["examples"],
        "baseline_examples": len(baseline[1]),
        "sessions": data["sessions"],
        "first_signal": data["training_start"],
        "last_exit": data["last_exit"],
        "context_bars": len(panel.dates) * 4 if context_used else 0,
    }
    return model, summary
