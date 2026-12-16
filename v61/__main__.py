"""StockPulse V6.1 historical comparison and prospective paper journal."""

import argparse
import io
import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from subprocess import CalledProcessError

import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits

from download_history import NY, download
from v4.__main__ import START, TEST
from v4.run import collect
from v4.signals import prepare
from v5.artifacts import archive, digest
from v5.data import _filings, _prices
from v5.models import BPS, H
from v6.__main__ import save
from v6.events import overlay

from .coverage import check_coverage
from .dashboard import dashboard
from .earnings import build, earnings
from .journal import SESSION, _capture, prior_decisions, record
from .membership import BUNDLED, audit, membership_mask
from .selection import CONTROLS, LABELS, generate
from .study import replay, validate

VERSION = {"version": "6.1", "horizon": H, "bps": BPS, "start": START}


def read_events(panel, paths):
    parts = []
    for path in paths:
        frame = pd.read_csv(path, keep_default_na=False, dtype=str)
        if (
            set(frame) != {"ticker", "available_at", "kind", "signal"}
            or frame.empty
            or not isinstance(frame.index, pd.RangeIndex)
        ):
            raise ValueError("Invalid V6.1 event file")
        parts.append(frame)
    # One overlay for the entire feed. Duplicate observations count only once.
    return overlay(
        panel, io.StringIO(pd.concat(parts, ignore_index=True).to_csv(index=False))
    )


def read_policy(path):
    lock = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(lock, dict) or any(lock.get(k) != v for k, v in VERSION.items()):
        raise ValueError("Incompatible policy version, horizon or fees")
    if (
        not isinstance(lock.get("key"), str)
        or lock["key"] not in set(LABELS) - set(CONTROLS)
        or type(lock.get("historical")) is not bool
    ):
        raise ValueError("Unknown V6.1 policy")
    for k in ("asof", "first_session"):
        value = lock.get(k)
        if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
            raise ValueError("Invalid policy date")
    if lock["asof"] < TEST or lock["first_session"] >= "2019-01-01":
        raise ValueError("Invalid policy timeline")
    return lock


def matching_report(policy, lock):
    """Read the original study only when it belongs to this paper experiment."""
    report = json.loads(policy.with_name("report.json").read_text(encoding="utf-8"))
    if (
        not isinstance(report, dict)
        or report.get("key") != lock["key"]
        or report.get("end") != lock["asof"]
        or not lock.get("inputs")
        or report.get("inputs") != lock["inputs"]
        or type(report.get("equities")) is not int
        or report["equities"] < 1
    ):
        raise ValueError("The study report does not match this policy")
    return report


def load(root, member_path):
    if (root / "restored.json").exists() and member_path is None:
        raise ValueError("The restored snapshot requires --historical")
    prices = _prices(root / "us.csv")
    days = pd.DatetimeIndex(prices.loc[prices.ticker == "SPY", "date"].sort_values())
    if (
        days.empty
        or days[0] >= pd.Timestamp("2019-01-01")
        or (days >= TEST).sum() < 120
    ):
        raise ValueError(
            "Need history starting before 2019 and at least 120 sessions from 2025"
        )
    mask = None
    if member_path:
        names = np.array(sorted(set(prices.ticker) - {"SPY"}))
        mask = membership_mask(days, names, member_path)
        if not mask[days >= START].any(axis=1).all():
            raise ValueError("Membership data has gaps in the study window")
    panel = prepare(prices, _filings(root / "filings.csv"), members=mask)
    if not (
        panel.eligible
        & np.isfinite(panel.reports["roa"])
        & np.isfinite(panel.reports["growth"])
    ).any():
        raise ValueError("No eligible equities with timely growth and ROA")
    return prices, panel


def inputs(args, root, panel):
    paths = {"prices": root / "us.csv", "filings": root / "filings.csv"}
    extras = {}
    stats = {"events": None, "earnings": None}
    if args.historical:
        paths["membership"] = args.historical
    if args.earnings:
        paths["earnings"] = args.earnings
        signals, stats["earnings"] = earnings(panel, args.earnings)
        extras["earnings"] = 0.06 * signals
    if args.events:
        paths.update({f"events_{i}": path for i, path in enumerate(args.events)})
        extras["events"], stats["events"] = read_events(panel, args.events)
    return extras, stats, paths


def write_report(folder, report, runs, full, panel, book, policy):
    folder.mkdir(parents=True)
    curve = pd.DataFrame(runs["v4"]["curve"])[["date", "spy"]]
    for k, run in runs.items():
        curve[k] = [r["value"] for r in run["curve"]]
        pd.DataFrame(run["trades"]).to_csv(folder / f"{k}-trades.csv", index=False)
        pd.DataFrame(full[k]["trades"]).to_csv(folder / f"{k}-full.csv", index=False)
    curve.to_csv(folder / "curve.csv", index=False)
    latest = book[book.date == panel.dates[-1]].copy()
    latest["sector"] = latest.ticker.map(dict(zip(panel.names, panel.sector)))
    latest.rename(columns={"date": "signal_date"}).to_csv(
        folder / "latest.csv", index=False
    )
    save(folder / "policy.json", policy)
    save(folder / "report.json", report)
    dashboard(folder, report)
    return archive(folder)


def check_refresh(lock, dates, now):
    """Avoid a full universe refresh when the benchmark is missing or too late."""
    expected = pd.Timestamp(now.astimezone(NY).date()) - SESSION
    if expected <= pd.Timestamp(lock["asof"]):
        raise ValueError(f"Need a completed session after {lock['asof']}")
    _capture(expected, now)
    last = pd.Timestamp(dates.max())
    if last != expected:
        raise ValueError(
            f"Latest complete SPY quote is {last.date()}. Need {expected.date()} "
            "before the next open. Skipped bulk refresh and paper recording."
        )


def run(args):
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    lock = read_policy(args.policy) if args.policy else None
    if lock and bool(args.historical) != lock["historical"]:
        raise ValueError("Match the locked policy's membership mode")
    folder = args.output or Path("results/v61") / stamp
    if not lock and (
        folder.exists() or folder.with_name(folder.name + ".zip").exists()
    ):
        raise FileExistsError(f"Choose a new output path. Already saved {folder}")
    root = args.snapshot or Path(".")
    if args.refresh:
        if lock:
            now = datetime.now(NY)
            end = now.date()
            benchmark = download("SPY", end - timedelta(days=14), end)
            check_refresh(lock, benchmark.date, now)
        root = Path("results/v61-inputs") / stamp
        root.mkdir(parents=True)
        print(f"Saving prices and filings in {root}", flush=True)
        collect(True, root, start=lock["first_session"] if lock else "2010-01-01")
    print(f"Checking input history from {root}", flush=True)
    prices, panel = load(root, args.historical)
    if lock:
        if panel.dates[-1] <= pd.Timestamp(lock["asof"]):
            raise ValueError(f"Need a completed session after {lock['asof']}")
        _capture(panel.dates[-1], None)
        if (
            panel.dates[0].date().isoformat() != lock["first_session"]
            or pd.Timestamp(lock["asof"]) not in panel.dates
        ):
            raise ValueError("Missing locked history in SPY calendar")
        expected = None
        if args.policy.with_name("report.json").is_file():
            expected = matching_report(args.policy, lock)["equities"]
        check_coverage(prices, lock, args.historical, expected_equities=expected)
    if args.sec:
        args.earnings = Path("results/v61-inputs") / stamp / "earnings.csv"
        args.earnings.parent.mkdir(parents=True, exist_ok=True)
        build(Path("bars/constituents.csv"), Path("facts")).to_csv(
            args.earnings, index=False, mode="x"
        )
    extras, stats, paths = inputs(args, root, panel)
    print(
        f"Fitting on matured labels | {len(panel.names)} equities | {len(prices):,} bars",
        flush=True,
    )
    if lock:
        fingerprint = digest(args.policy)
        folder = args.journal or Path("results/v61-paper") / fingerprint
        prior = prior_decisions(folder, fingerprint, lock["asof"], panel.dates[-1])
        books, _ = generate(panel, prices, extras, lock["key"], prior=prior)
        today = {
            name: books[key].loc[books[key].date == panel.dates[-1]]
            for name, key in (("v4", "v4"), ("v6", "v6"), ("v61", lock["key"]))
        }
        result = record(folder, fingerprint, lock["asof"], prices, today)
        print(json.dumps(result, allow_nan=False, indent=2))
        print(f"Paired observations in {folder.resolve()}")
        return
    books, coverage = generate(panel, prices, extras)
    key, rows = validate(books, prices)
    print(f"V6.1 locked on validation | {LABELS[key]}", flush=True)
    report, runs, full = replay(books, prices, key, rows)
    policy = {
        **VERSION,
        "key": key,
        "asof": report["end"],
        "first_session": panel.dates[0].date().isoformat(),
        "historical": bool(args.historical),
        "inputs": {k: digest(path) for k, path in paths.items()},
    }
    report.update(
        **stats,
        validation_days=coverage,
        price_rows=len(prices),
        equities=len(panel.names),
        inputs=policy["inputs"],
        membership=audit(panel.dates, panel.names, args.historical or BUNDLED),
        membership_mode="Historical intervals" if args.historical else "Snapshot",
    )
    path = write_report(folder, report, runs, full, panel, books[key], policy)
    m = report["v61"]
    win = "n/a" if m["win_rate"] is None else f"{m['win_rate']:.2%}"
    print(
        f"{report['start']} to {report['end']} | sold at final close | V6.1 {m['trades']:,} trades | wins {win} | drawdown {m['drawdown']:.2%}"
    )
    print(
        f"Net V6.1 {m['total_return']:.2%} | V6 {report['v6']['total_return']:.2%} | V4 {report['v4']['total_return']:.2%} | SPY {m['spy_return']:.2%}"
    )
    print(
        f"Only complete 40-session trades | V6.1 {report['full']['v61']['total_return']:.2%} | V6 {report['full']['v6']['total_return']:.2%}"
    )
    print(report["status"])
    print(f"Download before VM deletion: {path}")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument(
        "--snapshot", type=Path, help="Directory with us.csv and filings.csv"
    )
    source.add_argument(
        "--refresh",
        action="store_true",
        help="Refresh price and SEC inputs through yesterday in New York",
    )
    parser.add_argument(
        "--historical",
        type=Path,
        nargs="?",
        const=BUNDLED,
        metavar="CSV",
        help="Use dated index membership, optionally with your own intervals",
    )
    eps = parser.add_mutually_exclusive_group()
    eps.add_argument(
        "--earnings", type=Path, help="Quarterly signals from python -m v61.earnings"
    )
    eps.add_argument(
        "--sec",
        action="store_true",
        help="Extract seasonal earnings from local facts/ and bars/constituents.csv",
    )
    parser.add_argument(
        "--events",
        type=Path,
        action="append",
        help="Repeat for multiple timestamped V6 event files",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--output", type=Path, help="New research directory with adjacent ZIP"
    )
    mode.add_argument(
        "--policy",
        type=Path,
        help="Record current signals from a locked policy instead of running a study",
    )
    parser.add_argument(
        "--journal", type=Path, help="Directory for prospective paper signals"
    )
    args = parser.parse_args(argv)
    if args.journal and not args.policy:
        parser.error("--journal requires --policy")
    with threadpool_limits(limits=1):
        run(args)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, CalledProcessError) as exc:
        raise SystemExit(f"StockPulse: {exc}") from None
    except KeyboardInterrupt:
        raise SystemExit(
            "Interrupted. Reuse a complete snapshot with --snapshot."
        ) from None
