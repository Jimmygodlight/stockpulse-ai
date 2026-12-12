"""Cache adjusted daily bars for the current S&P 500 and SPY benchmark.

python -m v3.universe --output us.csv --cache bars --start 2015-01-01

The cache pins the constituent list on first use. Today's members and sectors
introduce survivorship and look-ahead bias. This is a research universe, not
historical index membership. Choose a fresh cache for a new snapshot.
"""

import argparse
import sys
import time
from datetime import date, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError
from urllib.request import urlopen

import pandas as pd

from download_history import COLUMNS, NY, download

CONSTITUENTS = (
    "https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv"
)


def members(cache):
    """Order alphabetically within sectors, cycling sectors for smaller runs."""
    snapshot = cache / "constituents.csv"
    if not snapshot.exists():
        with urlopen(CONSTITUENTS, timeout=30) as response:
            data = response.read()
        if not data.startswith(b"Symbol,Security,GICS Sector,"):
            raise ValueError("Unrecognized S&P constituent file")
        snapshot.write_bytes(data)
    stocks = pd.read_csv(snapshot, keep_default_na=False).sort_values("Symbol")
    symbols = stocks["Symbol"].str.replace(".", "-", regex=False)
    if (
        symbols.empty
        or not symbols.str.fullmatch("[A-Z][A-Z0-9-]{0,10}").all()
        or not symbols.is_unique
        or "SPY" in symbols.values
        or stocks["GICS Sector"].eq("").any()
    ):
        raise ValueError("Invalid or duplicate US symbols, or missing sectors")
    stocks["Symbol"] = symbols
    stocks["round"] = stocks.groupby("GICS Sector").cumcount()
    stocks = stocks.sort_values(["round", "GICS Sector"])
    return list(zip(stocks.Symbol, stocks["GICS Sector"]))


def bars_for(cache, ticker, start, end):
    path = cache / f"{ticker}_{start}_{end}.csv"
    if not path.exists():
        time.sleep(0.1)
        frame = download(ticker, start, end)
        with NamedTemporaryFile(mode="w", dir=cache, delete=False, newline="") as f:
            frame.to_csv(f, index=False)
        Path(f.name).replace(path)
    # Use the same precision on cache hits and newly downloaded symbols.
    bars = pd.read_csv(path, usecols=COLUMNS, float_precision="round_trip")
    if (
        bars.empty
        or not bars.ticker.eq(ticker).all()
        or not bars.date.is_unique
        or not bars.date.between(str(start), str(end), inclusive="left").all()
    ):
        raise ValueError(f"Invalid cached data in {path}")
    return bars[COLUMNS]


def collect(cache, output, start, end, limit=None):
    cache.mkdir(parents=True, exist_ok=True)
    output.parent.mkdir(parents=True, exist_ok=True)
    universe = [("SPY", "Benchmark")] + members(cache)[:limit]
    membership = pd.read_csv(cache / "constituents.csv", keep_default_na=False)
    membership["Symbol"] = membership.Symbol.str.replace(".", "-", regex=False)
    added = membership.set_index("Symbol").get("Date added", {})
    failed = []
    count = 0
    print("Using current members and sectors. Historical results have survivorship bias.")
    with NamedTemporaryFile(mode="w", dir=output.parent, delete=False, newline="") as f:
        tmp = Path(f.name)
    try:
        with tmp.open("w", newline="") as f:
            for i, (ticker, sector) in enumerate(universe):
                try:
                    bars = bars_for(cache, ticker, start, end)
                except (OSError, ValueError, TypeError, KeyError, IndexError) as exc:
                    if i == 0 or isinstance(exc, HTTPError) and exc.code in (401, 403, 429):
                        raise RuntimeError(
                            f"Stopped at {ticker}. Check provider availability."
                        ) from exc
                    print(f"Skipping {ticker} ({exc})", file=sys.stderr)
                    failed.append(ticker)
                    continue
                bars["sector"] = sector
                bars["added"] = added.get(ticker, "")
                bars.to_csv(f, index=False, header=i == 0)
                count += len(bars)
                if i % 25 == 0:
                    print(f"Processed {i} of {len(universe) - 1} equities", flush=True)
        success = len(universe) - 1 - len(failed)
        if not success:
            raise ValueError("No equities downloaded")
        tmp.replace(output)
    finally:
        tmp.unlink(missing_ok=True)
    print(f"Wrote {count:,} observations for SPY and {success} equities to {output}")
    if failed:
        print(f"Missing {len(failed)} equities ({', '.join(failed)})", file=sys.stderr)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("us.csv"))
    parser.add_argument("--cache", type=Path, default=Path("bars"))
    parser.add_argument("--start", type=date.fromisoformat, default=date(2015, 1, 1))
    parser.add_argument(
        "--end", type=date.fromisoformat, help="Exclusive date, capped at today in New York"
    )
    parser.add_argument("--limit", type=int, help="Maximum equities to request, excluding SPY")
    args = parser.parse_args(argv)
    today = datetime.now(NY).date()
    end = min(args.end or today, today)
    if args.start >= end:
        parser.error("Start must precede the exclusive end and today's New York date")
    if args.limit is not None and args.limit < 1:
        parser.error("Limit must be positive")
    collect(args.cache, args.output, args.start, end, args.limit)


if __name__ == "__main__":
    main()
