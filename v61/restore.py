"""Extend an existing V5 snapshot with former members for V6.1 historical mode."""

import argparse
import shutil
from datetime import date, timedelta
from getpass import getpass
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory

import pandas as pd

from download_history import COLUMNS
from v3.universe import bars_for
from v4 import fetch, fundamentals
from v5.artifacts import digest
from v5.data import _prices
from v6.__main__ import save

from . import earnings, membership

FORMER = Path(__file__).with_name("former.csv")


def _extend(source, target, data):
    """Retain every original decimal and add a missing final newline when necessary."""
    columns = list(pd.read_csv(source, nrows=0).columns)
    if set(columns) != set(data.columns):
        raise ValueError(f"Unexpected columns in {source}")
    shutil.copyfile(source, target)
    with target.open("rb+") as stream:
        stream.seek(-1, 2)
        if stream.read(1) != b"\n":
            stream.write(b"\n")
    data.to_csv(target, columns=columns, header=False, index=False, mode="a")


def _candidates(former, current, existing, first, last):
    table = pd.read_csv(former, keep_default_na=False)
    if (
        set(table.columns) != {"Symbol", "CIK", "GICS Sector"}
        or not table.Symbol.str.fullmatch("[A-Z][A-Z0-9-]{0,10}").all()
        or table.Symbol.duplicated().any()
        or table.CIK.duplicated().any()
        or not table.CIK.astype(str).str.fullmatch("[1-9][0-9]{0,9}").all()
        or table["GICS Sector"].str.strip().eq("").any()
    ):
        raise ValueError("Invalid former issuer identifiers")
    intervals = membership._read(membership.BUNDLED)
    overlap = intervals.loc[
        (intervals.start <= last) & (intervals.end > first)
    ].groupby("ticker")
    table["added"] = table.Symbol.map(overlap.start.min()).dt.strftime("%Y-%m-%d")
    table["exit"] = table.Symbol.map(overlap.end.max()).dt.strftime("%Y-%m-%d")
    current_map = current.set_index("Symbol").CIK.to_dict()
    for row in table.itertuples():
        if row.Symbol in current_map and current_map[row.Symbol] != row.CIK:
            raise ValueError(f"CIK conflict for {row.Symbol}")
    table = table.loc[
        ~table.Symbol.isin(existing)
        & ~table.CIK.isin(current.CIK)
        & table.added.notna()
    ]
    if table.empty:
        raise ValueError("No additional issuers overlap the snapshot window")
    return table


def _get_bars(ticker, cache, sessions, offline):
    start = date(sessions[0].year, 1, 1)
    end = sessions[-1].date() + timedelta(days=1)
    path = cache / f"{ticker}_{start}_{end}.csv"
    if offline and not path.is_file():
        raise FileNotFoundError(path)
    bars = bars_for(cache, ticker, start, end)
    bars = bars.loc[bars.date >= str(sessions[0].date())].sort_values("date")
    dates = pd.DatetimeIndex(bars.date)
    if dates.empty or not dates.equals(sessions[sessions >= dates[0]]):
        raise ValueError(f"{ticker} prices incomplete through {sessions[-1].date()}")
    return bars


def _get_facts(ciks, cache, offline):
    contact = None
    for cik in ciks:
        path = cache / f"CIK{cik:010d}.json.gz"
        if path.is_file():
            continue
        if offline:
            raise FileNotFoundError(path)
        if contact is None:
            contact = getpass(
                "Name or organisation and email for the SEC (input hidden): "
            ).strip()
            if "@" not in contact or "\r" in contact or "\n" in contact:
                raise ValueError(
                    "Enter your public SEC contact, including an email address"
                )
        if not fetch.download(cik, cache, contact):
            raise ValueError(
                f"SEC download failed for CIK {cik}. Reuse this cache to resume."
            )


def restore(snapshot, output, cache, facts, members, *, offline=False, former=FORMER):
    """Build a new snapshot. A failed download can leave reusable cache entries."""
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    if (snapshot / "restored.json").exists():
        raise ValueError("Start from a current-member snapshot")
    prices = snapshot / "us.csv"
    filings = snapshot / "filings.csv"
    bars = pd.read_csv(prices, usecols=["date", "ticker"], keep_default_na=False)
    sessions = membership._calendar(
        bars.loc[bars.ticker == "SPY", "date"].sort_values()
    )
    if sessions.empty:
        raise ValueError("Missing SPY sessions")
    existing = set(bars.ticker)
    del bars
    current = pd.read_csv(members, keep_default_na=False, usecols=["Symbol", "CIK"])
    current["Symbol"] = current.Symbol.str.replace(".", "-", regex=False)
    if current.Symbol.duplicated().any() or existing - {"SPY"} - set(current.Symbol):
        raise ValueError("Current member list does not match snapshot")
    current = current.loc[current.Symbol.isin(existing)]
    if not current.CIK.astype(str).str.fullmatch("[1-9][0-9]{0,9}").all():
        raise ValueError("Invalid CIK in current member list")
    for cik in current.CIK.unique():
        path = facts / f"CIK{cik:010d}.json.gz"
        if not path.is_file():
            raise FileNotFoundError(path)
    existing.update(
        pd.read_csv(filings, usecols=["ticker"], keep_default_na=False).ticker
    )
    extra = _candidates(former, current, existing, sessions[0], sessions[-1])
    if not offline:
        cache.mkdir(exist_ok=True, parents=True)
    recovered = []
    for ticker, _, sector, added, stop in extra.itertuples(index=False, name=None):
        part = _get_bars(ticker, cache, sessions, offline)
        if part.date.iloc[0] >= stop:
            raise ValueError(
                f"{ticker} quotes start after its last membership interval"
            )
        recovered.append(part[COLUMNS].assign(sector=sector, added=added))
    additional = pd.concat(recovered, ignore_index=True)
    # Give generated and cached bars the same precision and OHLC checks as the main replay.
    _prices(StringIO(additional.to_csv(index=False)))
    _get_facts(extra.CIK, cache, offline)
    companies = extra[["Symbol", "CIK"]].to_csv(index=False)
    reports = fundamentals.build(StringIO(companies), cache)
    reports = reports.loc[reports.filed <= sessions[-1].date()]
    if set(reports.ticker) != set(extra.Symbol):
        raise ValueError("Missing former company financial histories")
    eps = pd.concat(
        [
            earnings.build(StringIO(current.to_csv(index=False)), facts),
            earnings.build(StringIO(companies), cache),
        ],
        ignore_index=True,
    ).sort_values(["ticker", "filed"])
    eps = eps.loc[eps.filed <= sessions[-1].date()]
    manifest = {
        "requires_historical": True,
        "restored": extra.Symbol.tolist(),
        "first": str(sessions[0].date()),
        "last": str(sessions[-1].date()),
        "original_prices_sha256": digest(prices),
        "original_filings_sha256": digest(filings),
        "former_sha256": digest(former),
        "added_price_rows": len(additional),
        "added_reports": len(reports),
        "earnings_rows": len(eps),
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as tmp:
        stage = Path(tmp) / "snapshot"
        stage.mkdir()
        _extend(prices, stage / "us.csv", additional)
        _extend(filings, stage / "filings.csv", reports)
        eps.to_csv(stage / "earnings.csv", index=False)
        save(stage / "restored.json", manifest)
        stage.rename(output)
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--cache", type=Path, default=Path("results/v61-former"))
    parser.add_argument("--facts", type=Path, default=Path("facts"))
    parser.add_argument("--members", type=Path, default=Path("bars/constituents.csv"))
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Require cached former-member prices and filings",
    )
    args = parser.parse_args()
    try:
        report = restore(**vars(args))
    except (ValueError, OSError, KeyError, EOFError) as exc:
        parser.exit(1, f"StockPulse: {exc}\n")
    print(
        f"Restored {len(report['restored'])} issuers to {args.output}. Use --historical for V6.1."
    )


if __name__ == "__main__":
    main()
