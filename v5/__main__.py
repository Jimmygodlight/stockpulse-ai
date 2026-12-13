"""StockPulse V5 research CLI."""

import os

for key in (
    "OMP_NUM_THREADS",
    "MKL_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
):
    os.environ[key] = "1"

import argparse
import shutil
from importlib.metadata import version, packages_distributions
from v5.dashboard import dashboard
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from v3.__main__ import stress_test
from v4.signals import prepare, orders, train
from v4.__main__ import evaluate as baseline
from v4.uncertainty import intervals
from v5.models import (
    BPS,
    H,
    FEATURES,
    SUFFIX,
    ENGINES,
    features,
    samples,
    walk,
    fit,
    reload_model,
    predict,
)
from v5.research import basket, evaluate, search, select


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save(path, data):
    path.write_text(json.dumps(data, allow_nan=False, indent=2), encoding="utf-8")


def engines(choice):
    return ENGINES if choice["engine"] == "ensemble" else [choice["engine"]]


def score(panel, x, folder, manifest):
    choice = manifest["choice"]
    if (
        manifest["features"] != FEATURES
        or str(panel.dates[-1].date()) < manifest["asof"]
    ):
        raise ValueError("Incompatible features or snapshot predates model")
    preds = []
    for e in engines(choice):
        path = folder / f"{e}.{SUFFIX[e]}"
        if digest(path) != manifest["hashes"][e]:
            raise ValueError("Model hash mismatch")
        preds.append(predict(e, reload_model(e, choice["depth"], path), x[-1]))
    result = pd.DataFrame(
        {
            "ticker": panel.names,
            "sector": panel.sector,
            "forecast": np.mean(preds, axis=0),
        }
    )
    ok = panel.eligible[-1] & np.isfinite(panel.reports["roa"][-1])
    ranks = result.forecast.where(ok).rank(pct=True) * 2 - 1
    result["score"] = (1 - choice["mix"]) * ranks + choice["mix"] * panel.factors[
        "growth"
    ][-1]
    result["high_score"] = result.score >= choice["cutoff"]
    return result[ok & (result.forecast > 0) & (result.score > 0)].sort_values(
        "score", ascending=False
    )


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--prices", type=Path, default=Path("us.csv"))
    p.add_argument("--filings", type=Path, default=Path("filings.csv"))
    p.add_argument("--jobs", type=int, choices=range(1, 7), default=2)
    p.add_argument(
        "--load",
        type=Path,
        help="Rank the latest stocks from a saved run without fitting",
    )
    p.add_argument("--output", type=Path)
    args = p.parse_args()
    prices = pd.read_csv(args.prices, parse_dates=["date"], keep_default_na=False)
    panel = prepare(prices, pd.read_csv(args.filings))
    x = features(panel)
    if args.load:
        ranks = score(
            panel, x, args.load, json.loads((args.load / "model.json").read_text())
        )
        print(ranks.head(10).to_string(index=False))
        if args.output:
            ranks.to_csv(args.output, index=False, mode="x")
        return
    folder = args.output or Path("results/v5") / datetime.now(timezone.utc).strftime(
        "%Y%m%dT%H%M%SZ"
    )
    if Path(str(folder) + ".zip").exists():
        raise FileExistsError("Run archive already exists")
    folder.mkdir(parents=True, exist_ok=False)
    audit = []
    rows, b = search(panel, x, prices, args.jobs, audit)
    pd.DataFrame(rows).to_csv(folder / "validation.csv", index=False)
    choice = select(rows)
    print("Locked on validation:", choice["id"], flush=True)
    save(folder / "selection.json", choice)
    specs = [(e, choice["depth"]) for e in engines(choice)]
    pred = walk(panel, x, b, len(panel.dates), specs, args.jobs, audit)
    picks = basket(
        panel, np.mean(list(pred.values()), axis=0), choice["mix"], b, len(panel.dates)
    )
    test = prices[prices.date >= "2025-01-01"]
    replay = evaluate(picks, test, choice["cutoff"])
    ref = orders(panel, H, "growth", train(panel, H, BPS, True), "2022-01-01")
    v4 = baseline(ref[ref.date >= "2025-01-01"], test, H, BPS, 1.1)
    report = dict(
        test=replay["metrics"],
        v4_return=v4["metrics"]["total_return"],
        v4_win=v4["metrics"]["win_rate"],
        v4_drawdown=v4["metrics"]["drawdown"],
        start=replay["curve"][0]["date"],
        end=replay["curve"][-1]["date"],
        intervals=intervals(replay["curve"], replay["trades"], H * 2),
        costs=stress_test(picks, test, H, BPS),
        folds=audit,
    )
    save(folder / "report.json", report)
    pd.DataFrame(replay["trades"]).to_csv(folder / "trades.csv", index=False)
    curve = pd.DataFrame(replay["curve"])
    curve["v4"] = pd.DataFrame(v4["curve"])["value"]
    curve.to_csv(folder / "curve.csv", index=False)
    print(report["test"], flush=True)
    data = samples(panel, x, len(panel.dates))
    hashes = {}
    for e, d in specs:
        path = folder / f"{e}.{SUFFIX[e]}"
        before = fit(e, d, data, x[-1], path)
        np.testing.assert_allclose(
            before, predict(e, reload_model(e, d, path), x[-1]), atol=1e-7
        )
        hashes[e] = digest(path)
    manifest = dict(
        asof=report["end"],
        choice=choice,
        hashes=hashes,
        features=FEATURES,
        prices=digest(args.prices),
        filings=digest(args.filings),
    )
    packages = packages_distributions()
    manifest["versions"] = {
        dist: version(dist)
        for name in ("numpy", "pandas", "catboost", "lightgbm", "xgboost")
        for dist in packages.get(name, [])
    }
    save(folder / "model.json", manifest)
    ranks = score(panel, x, folder, manifest)
    ranks.to_csv(folder / "watchlist.csv", index=False)
    dashboard(folder, report, choice)
    print(
        "Download before VM deletion:",
        shutil.make_archive(str(folder.resolve()), "zip", root_dir=folder),
        flush=True,
    )


if __name__ == "__main__":
    main()
