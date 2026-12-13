"""StockPulse V5.1 paired replay and paper research CLI."""

import argparse
import json
import os
from datetime import UTC, datetime
from importlib.metadata import packages_distributions, version
from pathlib import Path
from subprocess import CalledProcessError

if __name__ == "__main__":
    for key in (
        "OMP_NUM_THREADS",
        "MKL_NUM_THREADS",
        "OPENBLAS_NUM_THREADS",
        "NUMEXPR_NUM_THREADS",
    ):
        os.environ[key] = "1"

import numpy as np
import pandas as pd

from v3.__main__ import stress_test
from v3.portfolio import simulate
from v4.signals import orders, train
from v4.uncertainty import intervals
from v5.artifacts import archive, digest, validate_manifest
from v5.dashboard import dashboard
from v5.data import read_panel
from v5.diagnostics import diagnostics, paired_gain
from v5.journal import record
from v5.models import (
    BPS,
    ENGINES,
    EXTENDED,
    FEATURES,
    SUFFIX,
    H,
    direction,
    eligible,
    extended_features,
    features,
    fit,
    predict,
    reload_model,
    samples,
    walk,
)
from v5.research import (
    START,
    TEST,
    basket,
    evaluate,
    forecast,
    ranking,
    search,
    select,
    watchlist,
)


def save(path, data):
    path.write_text(json.dumps(data, allow_nan=False, indent=2), encoding="utf-8")


def score(panel, x, folder, manifest, screen=None):
    new = manifest.get("version") == "5.1"
    if "version" in manifest and not new:
        raise ValueError("Unsupported saved model version")
    engines = validate_manifest(
        manifest, folder, panel.dates[-1], EXTENDED if new else FEATURES
    )
    choice = manifest["choice"]
    if new and (
        type(choice.get("defensive")) is not bool
        or manifest.get("horizon") != H
        or manifest.get("bps") != BPS
        or choice["mix"] not in (0.5, 0.85)
    ):
        raise ValueError("Incompatible V5.1 model policy")
    if not new and (choice["mix"] == 0.85 or "defensive" in choice):
        raise ValueError("Incompatible legacy policy")
    if new and screen is None:
        screen = direction(panel, x)
    preds = []
    for e in engines:
        path = folder / f"{e}.{SUFFIX[e]}"
        preds.append(predict(e, reload_model(e, choice["depth"], path), x[-1]))
    return watchlist(panel, np.mean(preds, axis=0), choice, screen)


def references(panel, base, start, test):
    """Reproduce each published baseline including its original cooldown start."""
    ref = orders(panel, H, "growth", train(panel, H, BPS, True), START)
    v4 = simulate(ref[ref.date >= TEST], test, H, bps=BPS)
    # Refit the original locked CatBoost policy annually. Never use final weights on older dates.
    pred = walk(panel, base, start, len(panel.dates), [("cat", 5)], 1, [])
    v5 = simulate(
        basket(panel, pred["cat", 5], 0.5, start, len(panel.dates)), test, H, bps=BPS
    )
    return v4, v5


def replay(panel, prices, base, x, screen, folder, jobs):
    print("Validating 32 policies on 2022–24", flush=True)
    audit = []
    rows, b, outputs = search(panel, x, prices, jobs, audit, screen)
    pd.DataFrame(rows).to_csv(folder / "validation.csv", index=False)
    choice = select(rows)
    print("Locked on validation:", choice["id"], flush=True)
    save(folder / "selection.json", choice)
    engine, d = choice["engine"], choice["depth"]
    specs = [(e, d) for e in (ENGINES if engine == "ensemble" else [engine])]
    raw = forecast(outputs, engine, d).copy()
    del outputs
    stop = len(panel.dates)
    pred = walk(panel, x, b, stop, specs, jobs, audit, universe=eligible(panel))
    raw[b:] = forecast(pred, engine, d)[b:]
    # Carry cooldown across the split, but start the test portfolio with cash.
    all_picks = basket(
        panel,
        raw,
        choice["mix"],
        panel.dates.searchsorted(START),
        stop,
        screen,
        choice["defensive"],
    )
    picks = all_picks[all_picks.date >= TEST]
    test = prices[prices.date >= TEST]
    run = evaluate(picks, test, choice["cutoff"])
    print("Replaying published V4 and V5 policies", flush=True)
    v4, v5 = references(panel, base, b, test)
    scores, _ = ranking(
        panel, raw[b:], choice["mix"], slice(b, None), screen, choice["defensive"]
    )
    report = {
        "test": run["metrics"],
        "v5": v5["metrics"],
        "paired_vs_v5": paired_gain(run, v5),
        "v4_return": v4["metrics"]["total_return"],
        "v4_win": v4["metrics"]["win_rate"],
        "v4_drawdown": v4["metrics"]["drawdown"],
        "start": run["curve"][0]["date"],
        "end": run["curve"][-1]["date"],
        "intervals": intervals(run["curve"], run["trades"], H * 2),
        "diagnostics": diagnostics(
            panel, b, scores, run["trades"], picks, test, choice["win_rate"]
        ),
        "costs": stress_test(picks, test, H, BPS),
        "folds": audit,
    }
    save(folder / "report.json", report)
    pd.DataFrame(run["trades"]).to_csv(folder / "trades.csv", index=False)
    curve = pd.DataFrame(run["curve"])
    for name, prior in (("v4", v4), ("v5", v5)):
        curve[name] = pd.DataFrame(prior["curve"])["value"]
    curve.to_csv(folder / "curve.csv", index=False)
    m = report["test"]
    wins = f"{m['win_rate']:.2%}" if m["win_rate"] is not None else "n/a"
    print(
        f"{report['start']} to {report['end']} | {m['trades']} trades | wins {wins}\n"
        f"Net V5.1 {m['total_return']:.2%} | V5 {v5['metrics']['total_return']:.2%} | "
        f"V4 {report['v4_return']:.2%} | SPY {m['spy_return']:.2%} | drawdown {m['drawdown']:.2%}",
        flush=True,
    )
    return report, choice, specs


def export(panel, x, screen, folder, report, choice, specs, inputs):
    data = samples(panel, x, len(panel.dates), universe=eligible(panel))
    hashes = {}
    for e, d in specs:
        path = folder / f"{e}.{SUFFIX[e]}"
        before = fit(e, d, data, x[-1], path)
        np.testing.assert_allclose(
            before, predict(e, reload_model(e, d, path), x[-1]), atol=1e-7
        )
        hashes[e] = digest(path)
    packages = packages_distributions()
    versions = {
        dist: version(dist)
        for name in ("numpy", "pandas", "catboost", "lightgbm", "xgboost")
        for dist in packages.get(name, [])
    }
    manifest = dict(
        version="5.1",
        horizon=H,
        bps=BPS,
        asof=report["end"],
        choice=choice,
        hashes=hashes,
        features=EXTENDED,
        versions=versions,
        **inputs,
    )
    save(folder / "model.json", manifest)
    ranks = score(panel, x, folder, manifest, screen)
    ranks.to_csv(folder / "watchlist.csv", index=False)
    dashboard(folder, report, choice)
    print("Download before VM deletion:", archive(folder), flush=True)


def load(args, prices, panel, base, inputs):
    path = args.load / "model.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict):
        raise TypeError("Invalid model manifest")
    new = manifest.get("version") == "5.1"
    if args.journal and not new:
        raise ValueError("Use a V5.1 model for paper logging")
    today = str(panel.dates[-1].date())
    if today == manifest.get("asof") and any(
        manifest.get(k) != v for k, v in inputs.items()
    ):
        print(
            "Warning: same date but input hashes differ from training. Rankings may change."
        )
    x = extended_features(panel, base) if new else base
    ranks = score(panel, x, args.load, manifest)
    print(
        f"Close {today} | model {manifest['asof']} | research candidates before portfolio rules"
    )
    print(ranks.head(10).to_string(index=False))
    if args.journal and not eligible(panel)[-1].any():
        raise ValueError(
            "No eligible stocks at latest close. Check date coverage and refresh your filings."
        )
    if args.output:
        ranks.to_csv(args.output, index=False, mode="x")
    if args.journal:
        result = record(args.journal, digest(path), manifest["asof"], ranks, prices)
        print(json.dumps(result, indent=2, allow_nan=False))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--prices", type=Path)
    p.add_argument(
        "--refresh",
        action="store_true",
        help="Download current bars and SEC facts into the local caches and use a separate input snapshot",
    )
    p.add_argument("--filings", type=Path)
    p.add_argument("--jobs", type=int, choices=range(1, 7), default=2)
    p.add_argument(
        "--load",
        type=Path,
        help="Rank the latest stocks with saved trees and the model's screening policy",
    )
    p.add_argument(
        "--journal",
        type=Path,
        help="Record a new paper session with --load and a dedicated V5.1 journal folder",
    )
    p.add_argument(
        "--output",
        type=Path,
        help="New run directory, or a new watchlist CSV with --load",
    )
    args = p.parse_args()
    if args.journal and not args.load:
        p.error("--journal requires --load")
    folder = args.output or Path("results/v5") / datetime.now(UTC).strftime(
        "%Y%m%dT%H%M%SZ"
    )
    if not args.load and (folder.exists() or Path(str(folder) + ".zip").exists()):
        p.error("Choose a new directory. Run or ZIP already exists.")
    if args.load and not (args.load / "model.json").is_file():
        p.error("Supply a saved model folder containing model.json")
    if args.load and args.output and args.output.exists():
        p.error("Choose a new watchlist file")
    if args.refresh:
        if args.prices or args.filings:
            p.error("--refresh cannot be combined with input files")
        from v4.run import collect

        snapshot = Path("results/v5-inputs") / datetime.now(UTC).strftime(
            "%Y%m%dT%H%M%SZ"
        )
        snapshot.mkdir(parents=True, exist_ok=False)
        print("Saving refreshed inputs in", snapshot, flush=True)
        args.prices, args.filings = collect(True, snapshot)
    else:
        args.prices = args.prices or Path("us.csv")
        args.filings = args.filings or Path("filings.csv")
    print(
        "Checking prices and SEC filing dates. Current constituents introduce survivorship bias.",
        flush=True,
    )
    inputs = {"prices": digest(args.prices), "filings": digest(args.filings)}
    prices, panel = read_panel(args.prices, args.filings)
    base = features(panel)
    if args.load:
        return load(args, prices, panel, base, inputs)
    folder.mkdir(parents=True, exist_ok=False)
    x = extended_features(panel, base)
    screen = direction(panel, x)
    report, choice, specs = replay(panel, prices, base, x, screen, folder, args.jobs)
    export(panel, x, screen, folder, report, choice, specs, inputs)


if __name__ == "__main__":
    try:
        main()
    except CalledProcessError as error:
        raise SystemExit(
            "Data refresh stopped. Review the provider message before retrying."
        ) from error
    except (OSError, ValueError, TypeError) as error:
        raise SystemExit(f"StockPulse: {error}") from error
