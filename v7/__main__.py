"""Compare V7 with V6 and SPY using a saved StockPulse price and filing snapshot."""

import argparse
from datetime import UTC, datetime
from pathlib import Path

import pandas as pd
from threadpoolctl import threadpool_limits

from v4.__main__ import START, TEST
from v5.artifacts import archive, digest
from v5.models import BPS, H
from v6.__main__ import save
from v6.strategy import market
from v61.__main__ import load
from v61.journal import SESSION
from v61.membership import BUNDLED, audit

from .cash import dynamic
from .dashboard import dashboard
from .forecast import forecast
from .gate import LABELS
from .selection import ALTERNATIVES, MIN_EXCESS, MIN_NET, SWITCH, decisions
from .study import policies, replay, validate


def allocation(policy, days):
    """Planned fractions of the daily sleeve, before execution and the portfolio halt."""
    picks, fractions = policy
    stocks = (
        picks.groupby("date").weight.sum().reindex(days, fill_value=0.0).clip(upper=1)
    )
    unused = 1 - stocks
    spy = (
        unused * fractions.reindex(days).where(stocks > 0, 0)
        if fractions is not None
        else 0.0
    )
    return pd.DataFrame(
        {"stocks": stocks, "spy": spy, "cash": unused - spy}, index=days
    )


def research(snapshot, historical, folder):
    if folder.exists() or folder.with_name(folder.name + ".zip").exists():
        raise FileExistsError(f"Choose a new output directory. Already saved {folder}")
    print(f"Checking {snapshot} and the SPY calendar.", flush=True)
    prices, panel = load(snapshot, historical)
    expected = pd.date_range(START, panel.dates[-1], freq=SESSION)
    if (
        not panel.dates[panel.dates >= START]
        .as_unit("ns")
        .equals(expected.as_unit("ns"))
    ):
        raise ValueError(
            "Missing or unexpected SPY sessions since 2022. Check prices and the exchange calendar."
        )
    inputs = {
        "prices": digest(snapshot / "us.csv"),
        "filings": digest(snapshot / "filings.csv"),
    }
    if historical:
        inputs["membership"] = digest(historical)
    coverage = audit(panel.dates, panel.names, historical or BUNDLED)
    print(
        f"Fitting on completed {H}-session returns for {len(panel.names)} stocks. Prices through {panel.dates[-1].date()}.",
        flush=True,
    )
    state = market(panel, prices)
    base, screen = decisions(panel, state, forecast(panel, prices))
    books = policies(base, screen, dynamic(state))
    selection, validation = validate(books, prices)
    key = selection["challenger"]
    print(
        f"2022–24 validation selected {LABELS[selection['key']]}. Testing {LABELS[key]} against V6 and SPY.",
        flush=True,
    )
    report, curve, trades = replay(books, prices, selection, validation)
    report.update(
        version="7.0",
        historical=bool(historical),
        equities=len(panel.names),
        membership=coverage,
        inputs=inputs,
        price_rows=len(prices),
        status="Research on previously studied dates. Historical membership and revisions can bias returns.",
    )
    approved = report["gate"]["key"]
    policy = {
        "version": "7.0",
        "asof": report["end"],
        "key": approved,
        "validation_challenger": key,
        "decision": report["gate"]["decision"],
        "bps": BPS,
        "horizon": H,
        "inputs": inputs,
        "historical": bool(historical),
        "screen": {
            "min_net": MIN_NET,
            "min_excess": MIN_EXCESS,
            "switch": SWITCH,
            "alternatives": ALTERNATIVES,
        },
    }
    days = panel.dates[panel.dates >= TEST]
    plans = allocation(books[key], days)
    plans["dynamic_fraction"] = books["cash"][1].reindex(days)
    plans["reference_stocks"] = allocation(books["v6"], days).stocks
    latest = books[approved][0]
    latest = latest.loc[latest.date == days[-1]].copy()
    latest["rule"] = approved
    policy["last_plan"] = allocation(books[approved], days[-1:]).iloc[0].to_dict()
    folder.mkdir(parents=True)
    save(folder / "report.json", report)
    save(folder / "policy.json", policy)
    plans.to_csv(folder / "allocation.csv", index_label="date")
    latest.to_csv(folder / "latest.csv", index=False)
    screen[screen.date >= TEST].to_csv(folder / "screen.csv", index=False)
    pd.DataFrame(curve).to_csv(folder / "curve.csv", index=False)
    for name, ledger in trades.items():
        pd.DataFrame(ledger).to_csv(folder / f"{name}-trades.csv", index=False)
    dashboard(folder, report, curve)
    path = archive(folder)
    for c in report["costs"]:
        print(
            f"{c['bps']} bps per side | V7 {c['v7']['total_return']:.2%} | V6 {c['v6']['total_return']:.2%} | SPY {c['spy']:.2%} | V7 drawdown {c['v7']['drawdown']:.2%}"
        )
    print(report["gate"]["decision"], *report["gate"]["reasons"], sep="\n")
    print(report["status"])
    print(f"Open dashboard.html in the ZIP. Save it before deleting a VM.\n{path}")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--snapshot",
        type=Path,
        required=True,
        help="Saved directory containing us.csv and filings.csv",
    )
    parser.add_argument(
        "--historical",
        type=Path,
        nargs="?",
        const=BUNDLED,
        metavar="CSV",
        help="Apply dated membership to a restored snapshot",
    )
    parser.add_argument(
        "--output", type=Path, help="New folder, default results/v7/<timestamp>"
    )
    args = parser.parse_args(argv)
    folder = args.output or Path("results/v7") / datetime.now(UTC).strftime(
        "%Y%m%dT%H%M%S%fZ"
    )
    with threadpool_limits(limits=1):
        research(args.snapshot, args.historical, folder)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as exc:
        raise SystemExit(f"StockPulse: {exc}") from None
    except KeyboardInterrupt:
        raise SystemExit("Interrupted. Reuse the same input snapshot.") from None
