"""Dated bulk daily closes when the Nasdaq screener has not settled.

Yahoo's spark endpoint is unofficial. Treat only its paired, dated close arrays
as observations. Summary changes can use a different session or extended hours.
"""

import json
import math
import re
from datetime import datetime
from http.client import IncompleteRead
from time import sleep
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

NY = ZoneInfo("America/New_York")
URL = "https://query1.finance.yahoo.com/v8/finance/spark"
BATCH = 20


def _batch(symbols):
    url = f"{URL}?symbols={','.join(symbols)}&range=5d&interval=1d"
    request = Request(
        url, headers={"User-Agent": "StockPulse-AI/1.0 (historical research)"}
    )
    with urlopen(request, timeout=15) as response:
        return json.load(response)


def _load(fetch, target):
    """One bounded retry on transient failures. Respect provider backoff."""
    for attempt in range(2):
        try:
            return fetch(target)
        except (OSError, IncompleteRead, json.JSONDecodeError) as exc:
            if isinstance(exc, HTTPError):
                if (exc.headers or {}).get("Retry-After") is not None:
                    raise
                if exc.code == 404:
                    return None
                if exc.code not in (408, 500, 502, 503, 504):
                    raise
            if attempt:
                return None
            sleep(2)


def download(symbols):
    if not symbols or any(
        not re.fullmatch(r"[A-Z][A-Z0-9-]{0,10}", t) for t in symbols
    ):
        raise ValueError("Invalid backup universe")
    quotes = {}
    failures = 0
    for start in range(0, len(symbols), BATCH):
        group = symbols[start : start + BATCH]
        if start:
            sleep(0.35)
        result = _load(_batch, group)
        if not isinstance(result, dict):
            failures += 1
            if failures >= 3:
                raise ValueError("Backup price service unavailable")
            continue
        for t in group:
            if t in result:
                quotes[t] = result[t]
        if start % 500 == 0:
            print(
                f"Backup closes requested for {start + len(group):,} of {len(symbols):,} stocks",
                flush=True,
            )
    return quotes


def _price(value):
    return type(value) in (int, float) and math.isfinite(value) and value > 0


def _quote(symbol, item, dates, prior_price):
    if not isinstance(item, dict) or item.get("symbol") != symbol:
        return None
    times, prices = item.get("timestamp"), item.get("close")
    if (
        not isinstance(times, list)
        or not isinstance(prices, list)
        or not times
        or len(times) != len(prices)
        or not all(type(t) is int for t in times)
        or not _price(prices[-1])
    ):
        return None
    try:
        days = [datetime.fromtimestamp(t, NY).date().isoformat() for t in times]
    except (OSError, OverflowError, ValueError):
        return None
    if days[-1] != dates[-1] or days != sorted(set(days)):
        return None
    price, move = prices[-1], None
    if days[-2:] == dates[-2:] and _price(prices[-2]):
        before = prices[-2]
        # A restated previous close can indicate a split. Keep the new quote,
        # but suppress the ranking until the primary source can confirm it.
        if prior_price is None or abs(before / prior_price - 1) <= 0.05:
            ratio = price / before
            if math.isfinite(ratio) and ratio > 0:
                move = round(ratio - 1, 8)
                if move <= -1:
                    move = None
    return price, move


def _chart(ticker):
    url = (
        "https://query2.finance.yahoo.com/v8/finance/chart/"
        + ticker
        + "?interval=1d&range=5d&events=div,splits"
    )
    request = Request(
        url, headers={"User-Agent": "StockPulse-AI/1.0 (historical research)"}
    )
    with urlopen(request, timeout=15) as response:
        return json.load(response)


def _confirm(ticker, chart, dates, previous):
    """Flat spark lines can be stale carry-forwards. Require a traded bar."""
    try:
        item = chart["chart"]["result"][0]
        if item["meta"]["symbol"] != ticker:
            return None
        bars = item["indicators"]["quote"][0]
        times = item["timestamp"]
        volumes = bars["volume"]
        closes = bars["close"]
        if not times or any(
            not isinstance(values, list) or len(times) != len(values)
            for values in (volumes, closes, bars["low"], bars["high"])
        ):
            return None
        if not _price(volumes[-1]) or not float(volumes[-1]).is_integer():
            return None
        if (
            not _price(closes[-1])
            or not _price(bars["low"][-1])
            or not _price(bars["high"][-1])
        ):
            return None
        if not bars["low"][-1] <= closes[-1] <= bars["high"][-1]:
            return None
        prices = [
            round(v, 4 if v < 100 else 2) if _price(v) and _price(n) else None
            for v, n in zip(closes, volumes)
        ]
        confirmed = {"symbol": ticker, "timestamp": times, "close": prices}
        return _quote(ticker, confirmed, dates, previous)
    except (KeyError, TypeError, IndexError, ValueError):
        return None


def _check_move(move):
    return move is None or move == 0 or abs(move) >= 0.5


def confirm(prior, dates, quotes):
    extra = {}
    needs_check = []
    for row in prior["stocks"]:
        ticker = row["ticker"]
        previous = row["price"] if row.get("asof", prior["asof"]) == dates[-2] else None
        pair = _quote(ticker, quotes.get(ticker), dates, previous)
        if pair is not None and not _check_move(pair[1]):
            continue
        needs_check.append(ticker)
    if len(needs_check) > 400:
        raise ValueError("Too many missing or suspect backup prices")
    errors = 0
    for ticker in needs_check:
        sleep(0.35)
        extra[ticker] = _load(_chart, ticker)
        if not extra[ticker]:
            errors += 1
            if errors >= 10:
                raise ValueError("Backup bar verification unavailable")
    return extra


def build(prior, dates, quotes, extra):
    """Keep the Nasdaq directory intact. Never advance a missing quote's date."""
    rows = []
    ranked = 0
    for row in prior["stocks"]:
        ticker = row["ticker"]
        observed = row.get("asof", prior["asof"])
        previous = row["price"] if observed == dates[-2] else None
        quote = _quote(ticker, quotes.get(ticker), dates, previous)
        if quote is None or _check_move(quote[1]):
            quote = _confirm(ticker, extra.get(ticker), dates, previous)
        item = {k: row[k] for k in ("ticker", "name", "sector", "cap")}
        if quote is None:
            item.update(asof=observed, price=row["price"], day=row["day"], volume=None)
        else:
            price, move = quote
            item.update(price=price, day=move, volume=None)
            ranked += move is not None
        rows.append(item)
    if ranked < max(3000, 0.95 * len(rows)):
        raise ValueError(
            f"Backup coverage too low ({ranked} of {len(rows)} usable moves)"
        )
    print(f"Yahoo Finance backup | {dates[-1]} | {ranked:,} validated daily moves")
    return {
        "asof": dates[-1],
        "provider": "yahoo",
        "metadataAsOf": prior.get("metadataAsOf", prior["asof"]),
        "stocks": rows,
    }
