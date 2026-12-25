"""Refresh the stock directory without modifying the model or its journal."""

import argparse
import json
import math
from datetime import date, datetime, timedelta
from http.client import IncompleteRead
from pathlib import Path
from tempfile import TemporaryDirectory

import pandas as pd

from download_history import download

from . import backup, market
from .feed import _quote
from .refresh import NY, SESSION, _close

BUNDLED = Path(__file__).with_name("public") / "market.json"
YEAR = 253
MONTH = 22


def _dates(day):
    if not isinstance(day, str) or date.fromisoformat(day).isoformat() != day:
        raise ValueError("Require an ISO close date")
    dates = (
        pd.date_range(end=day, periods=YEAR, freq=SESSION).strftime("%Y-%m-%d").tolist()
    )
    if dates[-1] != day:
        raise ValueError("Not a scheduled US equity session")
    return dates


def _price(v):
    return type(v) in (int, float) and math.isfinite(v) and v > 0


def benchmark(dates):
    """Fetch an independent adjusted SPY chart without advancing the model."""
    start = date.fromisoformat(dates[0])
    end = date.fromisoformat(dates[-1]) + timedelta(days=1)
    bars = download("SPY", start, end)
    # download validates the requested symbol, OHLC and share volume. Reject
    # even one missing day rather than shifting a year of dates onto other bars.
    if (
        len(dates) != YEAR
        or bars.date.astype(str).tolist() != dates
        or not bars.ticker.eq("SPY").all()
        or not bars.volume.gt(0).all()
    ):
        raise ValueError("Missing or unexpected SPY sessions")
    row = _quote("SPY", "SPDR S&P 500 ETF Trust", "Benchmark", bars.close.to_numpy())
    if not all(map(_price, row["prices"])):
        raise ValueError("Invalid SPY prices")
    return {
        "ticker": "SPY",
        "provider": "yahoo",
        "asof": dates[-1],
        "dates": dates,
        "prices": row["prices"],
        "volatility": row["volatility"],
    }


def _with_benchmark(snapshot, prior):
    # SPY is an ETF, outside the Nasdaq stock directory. An outage here must
    # never prevent publication of independently verified US stock prices.
    try:
        chart = benchmark(snapshot["dates"])
    except (
        OSError,
        IncompleteRead,
        KeyError,
        ValueError,
        TypeError,
        IndexError,
        OverflowError,
        AttributeError,
    ):
        print(f"No new SPY chart for {snapshot['asof']}. Keeping validated stocks.")
        chart = prior.get("benchmark") if prior else None
        if not (
            isinstance(chart, dict)
            and chart.get("ticker") == "SPY"
            and chart.get("provider") == "yahoo"
            and chart.get("asof") == snapshot["asof"]
            and chart.get("dates") == snapshot["dates"]
            and isinstance(chart.get("prices"), list)
            and len(chart["prices"]) == YEAR
            and all(map(_price, chart["prices"]))
        ):
            return snapshot
    return {**snapshot, "benchmark": chart}


def _index(snapshot, *, saved=False):
    rows = snapshot.get("stocks")
    if not isinstance(rows, list) or not rows:
        raise ValueError("No market quotes")
    result = {}
    for row in rows:
        if not isinstance(row, dict) or not row:
            raise ValueError("Invalid market row")
        ticker, day = row.get("ticker"), row.get("day")
        if (
            not isinstance(ticker, str)
            or not ticker
            or ticker in result
            or not _price(row.get("price"))
            or not (
                (snapshot.get("provider") == "yahoo" and day is None)
                or (type(day) in (int, float) and math.isfinite(day) and day > -1)
            )
            or (
                "asof" in row
                and (
                    snapshot.get("provider") != "yahoo"
                    or not isinstance(row["asof"], str)
                    or date.fromisoformat(row["asof"]).isoformat() != row["asof"]
                    or row["asof"] >= snapshot["asof"]
                )
            )
        ):
            raise ValueError("Invalid or duplicate market quote")
        if saved:
            prices = row.get("prices")
            if (
                not isinstance(prices, list)
                or not 1 <= len(prices) <= YEAR
                or not all(map(_price, prices))
                or prices[-1] != row["price"]
            ):
                raise ValueError(f"Inconsistent stored history for {ticker}")
        result[ticker] = row
    return result


def _linked(previous, row):
    # The initial adjusted history is rounded to cents (four decimals under
    # $1). For sub-dollar shares permit up to five basis points of provider
    # rounding. A split or other unresolved discrepancy starts a new trail.
    rounding = 0.00501 if previous >= 1 else max(0.0000501, previous * 0.0005)
    ratio = 1 + row["day"]
    return (
        abs(previous * ratio - row["price"]) <= rounding * ratio + previous * 0.00000051
    )


def enrich(market: dict, prior: dict | None, seed: dict | None = None) -> dict:
    """Append only observed contiguous closes. Each prices array ends on asof.

    A one-time optional seed contains the preceding 252 session labels and
    adjusted quotes. Retain only a continuous suffix following any missing days.
    """
    if not isinstance(market, dict) or not market:
        raise ValueError("Invalid quote snapshot")
    dates = _dates(market.get("asof"))
    previous, history = {}, {}
    if prior is not None:
        if seed is not None:
            raise ValueError("Cannot seed over a published market file")
        if not isinstance(prior, dict) or prior.get("dates") != _dates(
            prior.get("asof")
        ):
            raise ValueError("Invalid prior market calendar")
        if prior["asof"] > dates[-1]:
            raise ValueError("Refusing to roll back market data")
        previous = _index(prior, saved=True)
    if seed is not None:
        if seed.get("dates") != dates[:-1] or not isinstance(seed.get("series"), dict):
            raise ValueError("Seed must end on the previous session")
        history = seed["series"]

    rows = []
    for ticker, row in _index(market).items():
        old = previous.get(ticker)
        item = {**row}
        trail = []
        if old:
            if old.get("longHistory"):
                item["longHistory"] = True
            observed = old.get("asof", prior["asof"])
            if observed == dates[-1]:
                trail = old["prices"][:-1]  # replace, never append twice
            elif observed == dates[-2]:
                trail = old["prices"]
        elif ticker in history:
            values = history[ticker]
            if not isinstance(values, list) or len(values) != YEAR - 1:
                raise ValueError(f"Unaligned seed for {ticker}")
            item["longHistory"] = True
            for price in reversed(values):
                if not _price(price):
                    break
                trail.append(price)
            trail.reverse()
        if trail and (
            "asof" in row or row["day"] is None or not _linked(trail[-1], row)
        ):
            trail = []
        limit = YEAR if item.get("longHistory") else MONTH
        item["prices"] = [*trail[1 - limit :], row["price"]]
        rows.append(item)
    result = {"asof": dates[-1], "dates": dates, "stocks": rows}
    if market.get("provider") == "yahoo":
        result.update(provider="yahoo", metadataAsOf=market["metadataAsOf"])
    return result


def publish(output: Path) -> None:
    expected = _close(datetime.now(NY)).isoformat()
    source = output if output.exists() else BUNDLED
    prior = None
    if source.exists():
        prior = json.loads(source.read_text(encoding="utf-8"))
        if not isinstance(prior, dict) or not prior:
            raise ValueError("Invalid prior market file")
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as scratch:
        new = Path(scratch) / "market.json"
        try:
            market.refresh(new, expected)
        except (
            market.DelayedClose,
            OSError,
            IncompleteRead,
            json.JSONDecodeError,
        ) as exc:
            if prior is None or prior.get("dates") != _dates(prior.get("asof")):
                raise
            symbols = list(_index(prior, saved=True))
            if prior["asof"] > expected:
                raise ValueError("Refusing to roll back market data") from exc
            if prior["asof"] == expected:
                # A later run may have SPY even when the equity file is final.
                updated = _with_benchmark(prior, prior)
                if updated != prior:
                    _write(new, output, updated)
                elif not output.exists():
                    new.write_bytes(source.read_bytes())
                    new.replace(output)
                print(
                    f"Retaining verified {expected} market close. Nasdaq is unavailable."
                )
                return
            print(
                f"Nasdaq unavailable ({exc}). Checking dated Yahoo Finance closes.",
                flush=True,
            )
            dates = _dates(expected)
            quotes = backup.download(symbols)
            extra = backup.confirm(prior, dates, quotes)
            snapshot = backup.build(prior, dates, quotes, extra)
        else:
            snapshot = json.loads(new.read_text(encoding="utf-8"))
        if not isinstance(snapshot, dict) or snapshot.get("asof") != expected:
            raise ValueError("Unexpected market date")
        result = enrich(snapshot, prior)
        _write(new, output, _with_benchmark(result, prior))


def _write(new, output, result):
    new.write_text(
        json.dumps(result, allow_nan=False, ensure_ascii=False, separators=(",", ":"))
        + "\n",
        encoding="utf-8",
    )
    new.replace(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.suffix.lower() != ".json":
        parser.error("Choose a .json file for the market snapshot.")
    try:
        publish(args.output)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"Market update failed: {exc}\n")


if __name__ == "__main__":
    main()
