"""Dated end-of-day quotes for discovery, independent of the V6 trading universe."""

import json
import re
import time
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from http.client import IncompleteRead
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import Request, urlopen

URL = "https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=10000&offset=0"
SECTORS = {
    "Technology": "Information Technology",
    "Finance": "Financials",
    "Basic Materials": "Materials",
    "Telecommunications": "Communication Services",
    "Miscellaneous": "Other",
}
# Nasdaq includes listed products other than stocks in its equities screener.
# Keep common shares of operating REITs. Exclude investment trusts and funds.
EXCLUDE = re.compile(
    r"\b(?:warrants?|rights?|units?|notes?|preferreds?|preference|pfd|redeemable|"
    r"acquisitions?|merger corp|blank checks?|SPAC|subordinated|debentures?|"
    r"bonds?|debt|funds?|ETFs?|ETNs?|ETRACS|STRATS|ZONES|ADW|trust certificates?|"
    r"royalty trust|closed.end|limited partnership|equity linked|tennessee valley authority|"
    r"fltg? rate|municipals|investment portfolio)\b|%",
    re.IGNORECASE,
)
# Some exchange-traded funds are labelled as ordinary common stock in the
# screener. These exceptions have no fund marker or reliable industry field.
KNOWN_FUNDS = frozenset(["ASA", "DXYZ", "IVAI", "PDCC", "SPMC"])
# Keep optional cap and volume consistent with Number.isSafeInteger in market.js.
MAX_SAFE_INTEGER = 2**53 - 1
# Only the listed instrument determines eligibility. A Brazilian ADR, for
# example, can represent a unit of the issuer's local preferred shares.
ADR_DETAILS = re.compile(
    r"(\b(?:American Deposit[ao]ry (?:Shares?|Receipts?)|ADRs?|ADS))[, ]+[(]?each\b.*$",
    re.IGNORECASE,
)
LABEL = re.compile(
    r"\s+(?:(?:american |sponsored |unsponsored )*(?:deposit[ao]ry (?:shares?|receipts?)|ADRs?|ADS)|"
    r"(?:class [A-Z0-9-]+ )?(?:(?:subordinate |non-)?voting )?(?:ordinary |common |capital )?(?:stock|shares?)|"
    r"(?:NY|New York) Registry Shares?|Trading under the legal name)\b.*$",
    re.IGNORECASE,
)


def _number(value):
    try:
        text = str(value).strip().lstrip("$").replace(",", "").rstrip("%")
        if not re.fullmatch(r"[+-]?[0-9]{1,16}(?:[.][0-9]{1,10})?", text):
            return None
        n = Decimal(text)
        return n if n.is_finite() else None
    except InvalidOperation:
        return None


def _positive(value):
    n = _number(value)
    if n is None or not 1 <= n <= MAX_SAFE_INTEGER or n != n.to_integral_value():
        return None
    return int(n)


def _quote(row):
    price = _number(row.get("lastsale"))
    net = _number(row.get("netchange"))
    if row.get("netchange") == "UNCH":
        net = Decimal(0)
    if price is None or net is None or price <= 0 or price <= net:
        return None
    day = net / (price - net)
    # Source percentages are rounded. Check for mismatched fields before ranking.
    pct = _number(row.get("pctchange"))
    if pct is not None and abs(day * 100 - pct) > Decimal("0.0051"):
        return None
    return price, day


def _data(response):
    if (
        not isinstance(response, dict)
        or not isinstance(response.get("data"), dict)
        or not isinstance(response.get("status", {}), dict)
        or response.get("status", {}).get("rCode", 200) != 200
    ):
        raise ValueError("Invalid Nasdaq screener response")
    return response["data"]


def _symbol(row):
    raw = row.get("symbol")
    if not isinstance(raw, str):
        return ""
    return raw.strip().upper().replace("/", "-").replace(".", "-")


def _label(value):
    return value.strip() if isinstance(value, str) else ""


def _metadata(enriched):
    """Ignore malformed optional data and ambiguous joins for a symbol."""
    rows = _data(enriched).get("rows") if enriched is not None else []
    if not isinstance(rows, list):
        return {}
    result = {}
    for row in rows:
        if isinstance(row, dict):
            ticker = _symbol(row)
            result[ticker] = row if ticker not in result else {}
    return result


def _company(ticker, name, industry):
    if (
        not name
        or EXCLUDE.search(name)
        or ticker in KNOWN_FUNDS
        or industry
        in {"Blank Checks", "Trusts Except Educational Religious and Charitable"}
    ):
        return False
    if "beneficial interest" in name.lower() and industry not in {
        "Real Estate",
        "Real Estate Investment Trusts",
        "Home Furnishings",
    }:
        return False
    if re.search(r"\btrust\b", name, re.IGNORECASE):
        return industry in {
            "Real Estate Investment Trusts",
            "Real Estate",
            "Major Banks",
            "Building operators",
        } or bool(
            re.search(
                r"\b(?:realty|real estate|properties|REIT|bank)\b", name, re.IGNORECASE
            )
        )
    return True


class DelayedClose(ValueError):
    """Nasdaq still reports the previous close."""


def _table(dated, expected):
    data = _data(dated)
    try:
        stamp = (
            datetime.strptime(data["asof"], "Last price as of %b %d, %Y")
            .date()
            .isoformat()
        )
        rows = data["table"]["rows"]
        total = int(data["totalrecords"])
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError("Missing Nasdaq market date or table") from exc
    if not isinstance(rows, list) or not rows or len(rows) != total:
        raise ValueError("Incomplete Nasdaq screener table")
    if stamp != expected:
        error = DelayedClose if stamp < expected else ValueError
        raise error(f"Nasdaq session {stamp} does not match expected {expected}")
    return stamp, rows


def build(dated: dict, enriched: dict | None, expected: str) -> dict:
    """Take quotes only from the dated table. Join optional metadata by symbol and quote."""
    stamp, rows = _table(dated, expected)
    metadata = _metadata(enriched)
    stocks, seen = [], set()
    for row in rows:
        if not isinstance(row, dict) or not row:
            raise ValueError("Malformed Nasdaq quote")
        ticker = _symbol(row)
        if ticker == "SPY" or not re.fullmatch("[A-Z][A-Z0-9-]{0,10}", ticker):
            continue
        if ticker in seen:
            raise ValueError(f"Duplicate Nasdaq ticker {ticker}")
        seen.add(ticker)
        values = _quote(row)
        if not values:
            continue
        price, day = values
        # The CSV-style download has no market date, so never use its quote.
        info = metadata.get(ticker, {})
        if info and _quote(info) != values:
            info = {}
        industry = _label(info.get("industry"))
        if not isinstance(row.get("name"), str):
            continue
        name = " ".join(row["name"].split())
        name = ADR_DETAILS.sub(r"\1", name)
        # Nasdaq uses a historical label containing "Pfd" for BNS ordinary shares.
        if ticker == "BNS" and name == "Bank Nova Scotia Halifax Pfd 3 Ordinary Shares":
            name = "Bank of Nova Scotia"
        if not _company(ticker, name, industry):
            continue
        sector = _label(info.get("sector")) or "Other"
        if industry in {"Real Estate Investment Trusts", "Real Estate"}:
            sector = "Real Estate"
        elif industry == "Auto Manufacturing":
            sector = "Consumer Discretionary"
        elif industry == "Broadcasting":
            sector = "Communication Services"
        stocks.append(
            {
                "ticker": ticker,
                "name": LABEL.sub("", name).strip(" ,") or name,
                "sector": SECTORS.get(sector, sector),
                "price": float(price),
                "day": float(round(day, 6)),
                "cap": _positive(row.get("marketCap")),
                "volume": _positive(info.get("volume")),
            }
        )
    if not stocks:
        raise ValueError("No usable Nasdaq stock prices")
    return {"asof": stamp, "stocks": stocks}


def _download(url):
    request = Request(
        url,
        headers={
            "User-Agent": "StockPulse-AI/1.0 (equity research)",
            "Accept": "application/json",
        },
    )
    with urlopen(request, timeout=25) as response:
        return json.load(response)


def _current_close(expected):
    if date.fromisoformat(expected).isoformat() != expected:
        raise ValueError("Expected an ISO close date")
    # Check the provider's own session date before requesting any metadata.
    # Stop on rate limits or Retry-After and defer to the next scheduled run.
    for wait in (5, 25, None):
        try:
            dated = _download(URL)
            _table(dated, expected)
            return dated
        except (DelayedClose, OSError, IncompleteRead) as exc:
            if wait is None:
                raise
            if isinstance(exc, HTTPError) and (
                exc.code not in (408, 500, 502, 503, 504)
                or (exc.headers or {}).get("Retry-After") is not None
            ):
                raise
            reason = str(exc) or type(exc).__name__
            print(f"{reason}. Retrying Nasdaq in {wait}s.", flush=True)
            time.sleep(wait)


def refresh(output: Path, expected: str) -> None:
    """Fetch the full market close and atomically publish a validated snapshot."""
    dated = _current_close(expected)
    try:
        enriched = _download(URL + "&download=true")
        _data(enriched)
    except (OSError, IncompleteRead, ValueError):
        print("Sector and volume download unavailable. Using dated quotes only.")
        enriched = None
    feed = build(dated, enriched, expected)
    if len(feed["stocks"]) < 3000:
        raise ValueError("Insufficient Nasdaq coverage to publish market movers")
    output.parent.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(dir=output.parent) as folder:
        temp = Path(folder) / "market.json"
        temp.write_text(
            json.dumps(feed, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            + "\n",
            encoding="utf-8",
        )
        temp.replace(output)
    print(f"{expected} | {len(feed['stocks']):,} Nasdaq screener listings")
