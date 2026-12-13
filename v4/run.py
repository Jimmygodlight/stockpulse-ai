"""Resume the V4 data collection, train and backtest, then export a public summary."""

import argparse
import json
import os
import subprocess
import sys
from datetime import date, datetime, timezone
from pathlib import Path

from download_history import NY
from v4.signals import MODELS

START = "2015-01-01"
BEGIN = "<!-- stockpulse:latest:start -->"
END = "<!-- stockpulse:latest:end -->"


def cached_end(cache, today):
    """A new NY date would change every cache key, even for an overnight retry."""
    ends = []
    for spy in cache.glob(f"SPY_{START}_*.csv"):
        try:
            end = date.fromisoformat(spy.stem.split("_")[-1])
        except ValueError:
            continue
        if date.fromisoformat(START) < end <= today and str(end) == spy.stem.split("_")[-1]:
            ends.append(end)
    return max(ends, default=today)


def run_module(module, *args):
    subprocess.run([sys.executable, "-m", module, *map(str, args)], check=True)


def collect(fresh, destination=None, *, start=START):
    today = datetime.now(NY).date()
    end = today if fresh else cached_end(Path("bars"), today)
    count = sum(1 for _ in Path("bars").glob(f"*_{start}_{end}.csv"))
    print(f"[1/4] Prices through the day before {end}. Found {count} cached files.", flush=True)
    print("Progress counts cached stocks too. A single skipped stock need not stop the run.", flush=True)
    prices, filings = "us.csv", "filings.csv"
    if destination is not None:
        prices, filings = destination / prices, destination / filings
    output_args = ["--output", prices] if destination is not None else []
    run_module("v3.universe", "--start", start, "--end", end, *output_args)
    print("[2/4] SEC Company Facts. Your contact goes to the SEC and stays out of the report.", flush=True)
    members = "bars/constituents.csv"
    run_module("v4.fetch", members, "--prompt", *(["--refresh"] if fresh else []))
    print("[3/4] Building financial histories by filing date.", flush=True)
    run_module("v4.fundamentals", members, "facts", "--output", filings)
    return prices, filings


def summary(result, completed, machine):
    """Limit public output to aggregate research results and run context."""
    (chosen,) = [r for r in result["runs"] if r["id"] == result["selected"]]
    val, test = chosen["validation"], chosen["metrics"]
    label = MODELS[result["selected"].rsplit("-", 1)[0]]
    trades = result["trades"]
    subset = [t for t in trades if t["exceptional"]]
    if len(trades) != test["trades"] or len(subset) != test["exceptional_count"]:
        raise ValueError("Trade counts disagree with the selected strategy")

    def pct(rate):
        return "—" if rate is None else f"{rate:.2%}"

    def wins(group):
        return f"{sum(t['pnl'] > 0 for t in group):,} / {len(group):,}"

    note = "No high-confidence trades qualified in the test period."
    if subset:
        note = (
            f"High-confidence signals covered **{len(subset) / len(trades):.2%}** of trades "
            f"across {test['exceptional_dates']} signal dates "
            f"({test['exceptional_start']} to {test['exceptional_end']}). "
            "Overlapping positions can share the same market move."
        )

    return f"""**{label} · {chosen['horizon']} trading sessions**<br>
{machine} · Completed {completed:%Y-%m-%d %H:%M} UTC

V4 compared {len(result['runs'])} strategies across {result['universe']:,} stocks using 2022–24 validation data.
The historical test ran from {result['start']} to {result['asof']}.
Simulated costs were {result['bps'] / 100:g}% per side.

| Metric | Validation | Test |
| :--- | ---: | ---: |
| Net return | {pct(val['total_return'])} | **{pct(test['total_return'])}** |
| SPY return | {pct(val['spy_return'])} | {pct(test['spy_return'])} |
| Max drawdown | {pct(val['drawdown'])} | {pct(test['drawdown'])} |
| Profitable trades | {pct(val['win_rate'])} | **{pct(test['win_rate'])}** |
| High-confidence wins | {pct(val['exceptional_rate'])} | **{pct(test['exceptional_rate'])}** |

**Test wins** · {wins(trades)} overall · {wins(subset)} high confidence

> {note}
"""


def update_readme(path, block):
    text = path.read_text(encoding="utf-8")
    if text.count(BEGIN) != 1 or text.count(END) != 1 or text.index(BEGIN) > text.index(END):
        raise ValueError("Expected one ordered pair of StockPulse report markers")
    before, after = text.split(BEGIN)[0], text.split(END)[1]
    path.write_text(f"{before}{BEGIN}\n\n{block.strip()}\n\n{END}{after}", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    inputs = parser.add_mutually_exclusive_group()
    inputs.add_argument("--inputs", nargs=2, metavar=("PRICES", "FILINGS"), help="Use saved CSVs offline")
    inputs.add_argument("--fresh", action="store_true", help="Use today's cutoff and refresh SEC data")
    parser.add_argument("--gce", action="store_true", help="Label this run as a Google Cloud VM run")
    parser.add_argument("--update-readme", action="store_true", help="Update only the local README block")
    args = parser.parse_args()
    prices, filings = args.inputs or collect(args.fresh)
    print("Fitting models and simulating trades." if args.inputs else "[4/4] Fitting models and simulating trades.", flush=True)
    output = Path("results/v4-runs") / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    run_module("v4", prices, filings, "--output", output)
    result = json.loads((output / "data.json").read_text(encoding="utf-8"))
    dashboard = output / "StockPulse.html"
    if not dashboard.stat().st_size:
        raise ValueError("Empty dashboard")
    label = "Offline replay" if args.inputs else "Local run"
    if args.gce:
        cpus = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else os.cpu_count()
        label = f"Google Cloud VM (reported) · {cpus} vCPUs available"
    block = summary(result, datetime.now(timezone.utc), label)
    report = output / "summary.md"
    report.write_text(block, encoding="utf-8")
    print(f"Dashboard: {dashboard.resolve()}\nReport: {report.resolve()}\n")
    print(block)
    if args.update_readme:
        update_readme(Path("README.md"), block)
        print("Updated README.md locally. Review the diff before publishing.")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit("Interrupted. Rerun the same command to reuse cached downloads.")
    except subprocess.CalledProcessError as exc:
        sys.exit(f"Stopped during {exc.cmd[2]}. Check the previous messages. No report published.")
