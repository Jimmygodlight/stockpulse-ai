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
from v5 import expansion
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


def expanded_recipe(manifest):
    choice = manifest.get("choice")
    if not isinstance(choice, dict) or choice.get("id") not in expansion.RECIPES:
        raise ValueError("Unknown V5.1+ model inputs")
    return choice["id"]


def score(panel, x, folder, manifest, screen=None):
    expanded = manifest.get("version") == "5.1+"
    new = expanded or manifest.get("version") == "5.1"
    if "version" in manifest and not new:
        raise ValueError("Unsupported saved model version")
    expected = EXTENDED if new else FEATURES
    if expanded:
        recipe = expanded_recipe(manifest)
        if any(manifest["choice"].get(k) != v for k, v in expansion.POLICY.items()):
            raise ValueError("Unsupported V5.1+ policy")
        expected = expansion.names(recipe)
    engines = validate_manifest(manifest, folder, panel.dates[-1], expected)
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
        screen = direction(panel, x[:, :, : len(EXTENDED)])
    preds = []
    for e in engines:
        path = folder / f"{e}.{SUFFIX[e]}"
        preds.append(predict(e, reload_model(e, choice["depth"], path), x[-1]))
    return watchlist(panel, np.mean(preds, axis=0), choice, screen)


def references(panel, base, start, test, control=None):
    """Reproduce each published baseline including its original cooldown start."""
    ref = orders(panel, H, "growth", train(panel, H, BPS, True), START)
    v4 = simulate(ref[ref.date >= TEST], test, H, bps=BPS)
    if control is not None:
        raw, row, screen = control
        signals = basket(
            panel,
            raw,
            row["mix"],
            panel.dates.searchsorted(START),
            len(panel.dates),
            screen,
        )
        return v4, evaluate(signals[signals.date >= TEST], test, row["cutoff"])
    # Refit the original locked CatBoost policy annually. Never use final weights on older dates.
    pred = walk(panel, base, start, len(panel.dates), [("cat", 5)], 1, [])
    v5 = simulate(
        basket(panel, pred["cat", 5], 0.5, start, len(panel.dates)), test, H, bps=BPS
    )
    return v4, v5


def original_search(panel, prices, x, screen, folder, jobs):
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
    return choice, b, raw, audit, specs


def replay(panel, prices, base, x, screen, folder, jobs, expanded=False):
    if expanded:
        choice, b, raw, audit, prior, row = expansion.experiment(
            panel, prices, x, screen, folder, jobs
        )
        control = prior, row, screen
        specs = [("xgb", 5)]
        current_label, prior_label = "V5.1+", "V5.1"
    else:
        choice, b, raw, audit, specs = original_search(
            panel, prices, x, screen, folder, jobs
        )
        control = None
        current_label, prior_label = "V5.1", "V5"
    stop = len(panel.dates)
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
    print(f"Replaying V4 and {prior_label} on the same inputs", flush=True)
    v4, v5 = references(panel, base, b, test, control)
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
    if expanded:
        report["comparison"] = {
            "value": current_label,
            "v5": prior_label,
            "validation_control": row,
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
        f"Net {current_label} {m['total_return']:.2%} | {prior_label} {v5['metrics']['total_return']:.2%} | "
        f"V4 {report['v4_return']:.2%} | SPY {m['spy_return']:.2%} | drawdown {m['drawdown']:.2%}",
        flush=True,
    )
    return report, choice, specs


def export(panel, x, screen, folder, report, choice, specs, inputs, prices, jobs):
    expanded = "comparison" in report
    if expanded:
        columns = expansion.names(choice["id"])
        x = x[:, :, : len(columns)]
        model, summary = expansion.refit(
            panel, x, choice["id"], jobs, prices, "context" in inputs
        )
        report["expansion"] = summary
        save(folder / "report.json", report)
    else:
        columns = EXTENDED
        data = samples(panel, x, len(panel.dates), universe=eligible(panel))
    hashes = {}
    for e, d in specs:
        path = folder / f"{e}.{SUFFIX[e]}"
        if expanded:
            before = model.predict(x[-1])
            model.save_model(str(path))
        else:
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
        version="5.1+" if expanded else "5.1",
        horizon=H,
        bps=BPS,
        asof=report["end"],
        choice=choice,
        hashes=hashes,
        features=columns,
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
    expanded = manifest.get("version") == "5.1+"
    new = expanded or manifest.get("version") == "5.1"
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
    if expanded:
        x = expansion.augment(panel, prices, x, expanded_recipe(manifest), args.context)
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
        "--snapshot",
        type=Path,
        help="Reuse us.csv, filings.csv and optional etfs.csv in a previous refresh directory without downloading",
    )
    p.add_argument(
        "--refresh",
        action="store_true",
        help="Download current bars and SEC facts into the local caches and use a separate input snapshot",
    )
    p.add_argument(
        "--expand",
        action="store_true",
        help="Compare denser sampling, longer history and new features against the fixed V5.1 reference",
    )
    p.add_argument(
        "--context",
        type=Path,
        help="ETF closes for expanded experiments or an ETF model (QQQ, IWM, TLT, GLD)",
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
    if args.expand and args.load:
        p.error("Use --expand to train or --load to reuse existing models")
    if args.context and not (args.expand or args.load):
        p.error("--context requires --expand or --load")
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
    if args.snapshot:
        if args.refresh or args.prices or args.filings or args.context:
            p.error("--snapshot takes the place of --refresh and individual CSV paths")
        args.prices = args.snapshot / "us.csv"
        args.filings = args.snapshot / "filings.csv"
        for path in (args.prices, args.filings):
            if not path.is_file():
                p.error(f"Incomplete input snapshot, missing {path}")
        if args.expand or args.load:
            etfs = args.snapshot / "etfs.csv"
            if etfs.is_file():
                args.context = etfs
            elif args.expand:
                print(
                    "No etfs.csv in snapshot. Skipping the optional ETF comparison.",
                    flush=True,
                )
        print("Reusing saved inputs from", args.snapshot, flush=True)
    if args.refresh:
        if args.prices or args.filings or args.context:
            p.error("--refresh cannot be combined with input files")
        from v4.run import collect

        snapshot = Path("results/v5-inputs") / datetime.now(UTC).strftime(
            "%Y%m%dT%H%M%SZ"
        )
        snapshot.mkdir(parents=True, exist_ok=False)
        print("Saving refreshed inputs in", snapshot, flush=True)
        use_etfs = args.expand
        if args.load:
            manifest = json.loads(
                (args.load / "model.json").read_text(encoding="utf-8")
            )
            if not isinstance(manifest, dict):
                raise TypeError("Invalid model manifest")
            use_etfs = (
                manifest.get("version") == "5.1+"
                and expanded_recipe(manifest) == expansion.CONTEXT
            )
        args.prices, args.filings = collect(
            True, snapshot, start="2010-01-01" if args.expand else "2015-01-01"
        )
        if use_etfs:
            from datetime import date, timedelta

            from v5.context import collect_context

            dates = pd.read_csv(args.prices, usecols=["date"]).date
            args.context = collect_context(
                snapshot / "etfs.csv",
                date.fromisoformat(dates.min()),
                date.fromisoformat(dates.max()) + timedelta(days=1),
            )
        print(
            "To reuse these inputs, replace --refresh with --snapshot",
            snapshot,
            flush=True,
        )
    else:
        args.prices = args.prices or Path("us.csv")
        args.filings = args.filings or Path("filings.csv")
    print(
        "Checking prices and SEC filing dates. Current constituents introduce survivorship bias.",
        flush=True,
    )
    inputs = {"prices": digest(args.prices), "filings": digest(args.filings)}
    if args.context:
        inputs["context"] = digest(args.context)
    prices, panel = read_panel(args.prices, args.filings)
    base = features(panel)
    if args.load:
        return load(args, prices, panel, base, inputs)
    folder.mkdir(parents=True, exist_ok=False)
    x = extended_features(panel, base)
    screen = direction(panel, x)
    if args.expand:
        richest = expansion.CONTEXT if args.context else expansion.FACTORS
        x = expansion.augment(panel, prices, x, richest, args.context)
    report, choice, specs = replay(
        panel, prices, base, x, screen, folder, args.jobs, args.expand
    )
    export(panel, x, screen, folder, report, choice, specs, inputs, prices, args.jobs)


if __name__ == "__main__":
    try:
        main()
    except CalledProcessError as error:
        raise SystemExit(
            "Data refresh stopped. Review the provider message before retrying."
        ) from error
    except (OSError, ValueError, TypeError) as error:
        raise SystemExit(f"StockPulse: {error}") from error
