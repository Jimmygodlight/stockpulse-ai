"""Fetch adjusted daily US history without a BigQuery account.

Example: python download_history.py --output history.csv --start 2010-01-01 --end 2026-12-11

Dates are inclusive at the start and exclusive at the end. Yahoo Finance's
unofficial chart endpoint may rate-limit requests and revise its historical
adjustments. Retain the original CSV for reproducible comparisons.
"""

import argparse
import json
import sys
from datetime import date, datetime, time
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

DEFAULT_TICKERS = (
    "AAPL NVDA MSFT GOOGL SPY QQQ XLK SMH IWM ^VIX ^TNX GLD TLT "
    "JPM BAC GS V MA XOM CVX WMT COST KO JNJ PFE UNH DIS NFLX AMZN AMD INTC CSCO IBM"
).split()
NY = ZoneInfo("America/New_York")
COLUMNS = ["date", "ticker", "open", "high", "low", "close", "volume"]


def parse_chart(payload, ticker, start, end):
    chart = payload["chart"]
    if chart.get("error") or not chart.get("result"):
        raise ValueError(chart.get("error") or "No chart returned")
    series = chart["result"][0]
    if series["meta"]["symbol"] != ticker:
        raise ValueError("Unexpected symbol in response")

    indicators = series["indicators"]
    bars = pd.DataFrame(indicators["quote"][0], dtype=float)
    bars["adj"] = np.asarray(indicators["adjclose"][0]["adjclose"], dtype=float)
    timestamps = pd.to_datetime(series["timestamp"], unit="s", utc=True)
    bars["date"] = timestamps.tz_convert(NY).date
    bars["ticker"] = ticker
    bars = bars.loc[(bars.date >= start) & (bars.date < end), COLUMNS + ["adj"]]

    # Index holidays and not-yet-adjusted sessions can arrive as null bars.
    missing = bars.isna().any(axis=1)
    if missing.any():
        print(f"{ticker} omitted {missing.sum()} incomplete bars", file=sys.stderr)
        bars = bars.loc[~missing].copy()
    if bars.empty or not bars.date.is_unique:
        raise ValueError("No complete bars or duplicate session dates")
    prices = bars[["open", "high", "low", "close", "adj"]]
    if not np.isfinite(prices).all().all() or (prices <= 0).any().any():
        raise ValueError("Non-positive or non-finite price")
    if (bars.low > prices[["open", "close"]].min(axis=1)).any() or (
        bars.high < prices[["open", "close"]].max(axis=1)
    ).any():
        raise ValueError("Invalid OHLC range")
    if (bars.volume < 0).any() or (bars.volume % 1 != 0).any():
        raise ValueError("Expected non-negative whole volume")
    bars["volume"] = bars.volume.astype("int64")

    # Match yfinance auto_adjust. Volume stays in the provider's share units.
    ratio = bars.adj / bars.close
    for col in ("open", "high", "low"):
        bars[col] *= ratio
    bars["close"] = bars.pop("adj")
    # Avoid tiny rounding inversions when the unadjusted close equals high/low.
    bars["high"] = np.maximum(bars.high, bars.close)
    bars["low"] = np.minimum(bars.low, bars.close)
    return bars.sort_values("date")


def download(ticker, start, end):
    query = urlencode(
        {
            "period1": int(datetime.combine(start, time.min, NY).timestamp()),
            "period2": int(datetime.combine(end, time.min, NY).timestamp()),
            "interval": "1d",
        }
    )
    url = f"https://query2.finance.yahoo.com/v8/finance/chart/{quote(ticker, safe='')}?{query}"
    request = Request(url, headers={"User-Agent": "StockPulse-AI/1.0 (historical research)"})
    with urlopen(request, timeout=30) as response:
        return parse_chart(json.load(response), ticker, start, end)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", type=date.fromisoformat, default=date(2010, 1, 1))
    parser.add_argument(
        "--end", type=date.fromisoformat, help="Exclusive date, capped at today in New York"
    )
    parser.add_argument("--tickers", nargs="+", type=str.upper, default=DEFAULT_TICKERS)
    parser.add_argument("--output", type=Path, default=Path("history.csv"))
    args = parser.parse_args(argv)
    today = datetime.now(NY).date()
    end = min(args.end or today, today)
    if args.start >= end:
        parser.error("Start must precede the exclusive end and today's New York date")

    frames = []
    for ticker in dict.fromkeys(args.tickers):
        try:
            bars = download(ticker, args.start, end)
        except (OSError, ValueError, KeyError, TypeError, IndexError) as exc:
            parser.error(f"{ticker} download failed ({exc}). Output was left unchanged.")
        frames.append(bars)
        print(f"{ticker}  {bars.date.min()} to {bars.date.max()}  {len(bars)} sessions")

    # Replace a previous snapshot only after every symbol and the write succeed.
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", dir=args.output.parent, delete=False, newline="") as f:
        tmp = Path(f.name)
        try:
            pd.concat(frames, ignore_index=True).to_csv(f, index=False)
        except Exception:
            tmp.unlink(missing_ok=True)
            raise
    tmp.replace(args.output)


if __name__ == "__main__":
    main()
