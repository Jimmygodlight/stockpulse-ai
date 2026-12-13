"""Compare V4 with a validation-selected challenger or track a locked pair."""

import argparse
import json
from datetime import UTC, date, datetime
from pathlib import Path
from subprocess import CalledProcessError

import pandas as pd
from threadpoolctl import threadpool_limits

from v4.__main__ import START, TEST, latest_signals
from v4.run import collect
from v5.artifacts import archive, digest
from v5.data import read_panel
from v5.models import BPS, H

from .dashboard import dashboard
from .forward import record
from .rates import BUNDLED, NY
from .strategy import LABELS, baskets, market, replay, validate

VERSION = "6.0"


def save(path, data):
    path.write_text(
        json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )


def read_policy(path):
    policy = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(policy, dict) or any(
        policy.get(k) != v
        for k, v in {
            "version": VERSION,
            "bps": BPS,
            "horizon": H,
            "start": START,
        }.items()
    ):
        raise ValueError("Incompatible V6 policy")
    if not isinstance(policy.get("key"), str) or policy["key"] not in set(LABELS) - {
        "v4"
    }:
        raise ValueError("Unknown V6 policy")
    end = policy.get("asof")
    if (
        not isinstance(end, str)
        or date.fromisoformat(end).isoformat() != end
        or end < TEST
    ):
        raise ValueError("Invalid policy cutoff")
    first = policy.get("first_session")
    if (
        not isinstance(first, str)
        or date.fromisoformat(first).isoformat() != first
        or first >= "2019-01-01"
    ):
        raise ValueError("Invalid policy history start")
    return policy


def forward(args, panel, prices, state):
    policy = read_policy(args.policy)
    key = policy["key"]
    close = panel.dates[-1]
    if close <= pd.Timestamp(policy["asof"]):
        raise ValueError(
            f"Need a completed session after {policy['asof']}. Try --refresh after a new close."
        )
    now = datetime.now(NY)
    if close.date() > now.date() or (close.date() == now.date() and now.hour < 16):
        raise ValueError("Cannot journal a future or unfinished session")
    if policy.get("first_session") != panel.dates[0].date().isoformat():
        raise ValueError("Supply the same history start as the locked policy")
    if pd.Timestamp(policy["asof"]) not in panel.dates:
        raise ValueError("Missing research cutoff in SPY calendar")
    if key == "macro" and state.two_year.iloc[[-1, -64]].isna().any():
        raise ValueError(
            "Refresh Treasury data with python -m v6.rates and pass --rates"
        )
    if key != "events" and args.events:
        raise ValueError("The locked policy does not use --events")
    fingerprint = digest(args.policy)
    folder = args.journal or Path("results/v6-paper") / fingerprint
    pair, _ = baskets(panel, prices, state, args.events, key)
    today = [pair[k].loc[pair[k].date == close] for k in ("v4", key)]
    result = record(folder, fingerprint, policy["asof"], prices, *today)
    print(json.dumps(result, allow_nan=False, indent=2))
    print(f"Paired paper journal in {folder.resolve()}")


def export(folder, panel, state, picks, selected, report, runs):
    curve = pd.DataFrame(runs["v4"]["curve"]).rename(columns={"value": "v4"})
    curve["v6"] = [r["value"] for r in runs["v6"]["curve"]]
    curve[["date", "v4", "v6", "spy"]].to_csv(folder / "curve.csv", index=False)
    state = state.loc[START:].copy()
    for name, key in (("v4", "v4"), ("v6", selected)):
        pd.DataFrame(runs[name]["trades"]).to_csv(
            folder / f"{name}-trades.csv", index=False
        )
        state[name + "_allocation"] = (
            picks[key].groupby("date").weight.sum().reindex(state.index, fill_value=0)
        )
    state.to_csv(folder / "regimes.csv", index_label="date")
    cutoff = next(r["threshold"] for r in report["candidates"] if r["key"] == selected)
    latest = latest_signals(panel, picks[selected], cutoff)
    frame = pd.DataFrame(
        latest,
        columns=[
            "ticker",
            "sector",
            "weight",
            "score",
            "probability",
            "growth",
            "roa",
            "filed",
            "exceptional",
        ],
    ).rename(columns={"probability": "win_estimate"})
    frame["signal_date"] = report["end"]
    frame.to_csv(folder / "latest.csv", index=False)
    save(folder / "report.json", report)
    save(
        folder / "policy.json",
        {
            "version": VERSION,
            "key": selected,
            "asof": report["end"],
            "first_session": report["first_session"],
            "start": START,
            "horizon": H,
            "bps": BPS,
            "inputs": report["inputs"],
        },
    )
    dashboard(folder, report)


def research(args, panel, prices, state, root, stamp):
    folder = args.output or Path("results/v6") / stamp
    if folder.exists() or folder.with_name(folder.name + ".zip").exists():
        raise FileExistsError(f"Choose a new output directory. Already saved {folder}")
    picks, coverage = baskets(panel, prices, state, args.events)
    key, rows = validate(picks, prices)
    print(f"V6 challenger locked on validation | {LABELS[key]}", flush=True)
    report, runs = replay(picks, prices, key, rows)
    inputs = {
        "prices": root / "us.csv",
        "filings": root / "filings.csv",
        "rates": args.rates or BUNDLED,
    }
    if args.events:
        inputs["events"] = args.events
    report.update(
        inputs={name: digest(path) for name, path in inputs.items()},
        events=coverage,
        regime=state.regime.iloc[-1],
        equities=len(panel.names),
        price_rows=len(prices),
        first_session=panel.dates[0].date().isoformat(),
        missing_rates=int(state.loc[START:, "observed"].isna().sum()),
        status="Historical replay on previously studied dates. V4 remains the reference.",
    )
    if report["missing_rates"]:
        print(
            f"Warning: {report['missing_rates']} sessions since 2022 lack recent Treasury data. Tightening defaults to false."
        )
    folder.mkdir(parents=True)
    export(folder, panel, state, picks, key, report, runs)
    path = archive(folder)
    ref, m = report["v4"], report["v6"]
    wins = "n/a" if m["win_rate"] is None else f"{m['win_rate']:.2%}"
    print(
        f"{report['start']} to {report['end']} | V6 {m['trades']:,} trades | wins {wins} | drawdown {m['drawdown']:.2%}"
    )
    print(
        f"Net V6 {m['total_return']:.2%} | V4 {ref['total_return']:.2%} | SPY {m['spy_return']:.2%}"
    )
    alt = report["liquidation_return"]
    print(
        f"Closing pending positions at the last close | V6 {alt['v6']:.2%} | V4 {alt['v4']:.2%}"
    )
    print(report["status"])
    print(f"Download before VM deletion: {path}")


def run(args):
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    root = args.snapshot or Path(".")
    if args.refresh:
        if args.policy:
            start = read_policy(args.policy)["first_session"]
        else:
            start = "2010-01-01"
        root = Path("results/v6-inputs") / stamp
        root.mkdir(parents=True)
        print(f"Saving refreshed data in {root}", flush=True)
        collect(True, root, start=start)
    print(f"Checking {root} | current members introduce survivorship bias.", flush=True)
    prices, panel = read_panel(root / "us.csv", root / "filings.csv")
    if (
        panel.dates[0] >= pd.Timestamp("2019-01-01")
        or (panel.dates >= TEST).sum() < 120
    ):
        raise ValueError(
            "Need history from before 2019 and 120 or more sessions from 2025"
        )
    state = market(panel, prices, args.rates)
    print("Fitting V4 with completed 40-session outcomes.", flush=True)
    if args.policy:
        forward(args, panel, prices, state)
    else:
        research(args, panel, prices, state, root, stamp)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    data = parser.add_mutually_exclusive_group()
    data.add_argument(
        "--snapshot",
        type=Path,
        help="Directory with us.csv and filings.csv (default current directory)",
    )
    data.add_argument(
        "--refresh",
        action="store_true",
        help="Collect a separate price and filings snapshot through yesterday in New York",
    )
    parser.add_argument(
        "--rates", type=Path, help="Updated Treasury CSV from python -m v6.rates"
    )
    parser.add_argument(
        "--events", type=Path, help="Point-in-time scores in v6/EVENTS.md format"
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--output",
        type=Path,
        help="New directory for the research report and adjacent ZIP",
    )
    mode.add_argument(
        "--policy",
        type=Path,
        help="Record the latest pair with a locked policy.json instead of selecting again",
    )
    parser.add_argument(
        "--journal", type=Path, help="Directory for paired observations with --policy"
    )
    args = parser.parse_args()
    if args.journal and not args.policy:
        parser.error("--journal requires --policy")
    try:
        with threadpool_limits(limits=1):
            run(args)
    except (ValueError, OSError, CalledProcessError) as exc:
        parser.exit(1, f"StockPulse: {exc}\n")
    except KeyboardInterrupt:
        parser.exit(
            130, "Interrupted. Completed snapshots can be reused with --snapshot.\n"
        )


if __name__ == "__main__":
    main()
