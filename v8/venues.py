"""Build the widget symbol index with python -m v8.venues.

Nasdaq Trader's consolidated directory supplies the listing exchange. SEC
exchange names cross-check the listing family, but cannot distinguish NYSE
American or Arca from NYSE. Never guess a venue for a missing listing.
"""

import argparse
import csv
import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen

PUBLIC = Path(__file__).with_name("public")
DIRECTORY = "https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt"
SEC = "https://www.sec.gov/files/company_tickers_exchange.json"
# https://www.nasdaqtrader.com/trader.aspx?id=symboldirdefs
PREFIX = {"Q": "NASDAQ", "N": "NYSE", "A": "AMEX", "P": "AMEX"}


def build(tickers: set[str], directory: str, sec: dict) -> dict[str, str]:
    if sec.get("fields") != ["cik", "name", "ticker", "exchange"] or not sec.get(
        "data"
    ):
        raise ValueError("Unexpected SEC ticker directory")
    families = {}
    for _, _, ticker, exchange in sec["data"]:
        families.setdefault(ticker, set()).add(exchange)
    lines = directory.splitlines()
    if not lines or not lines[-1].startswith("File Creation Time:"):
        raise ValueError("Incomplete Nasdaq Trader directory")
    result = {}
    for row in csv.DictReader(lines[:-1], delimiter="|"):
        symbol = row["Symbol"]
        if not re.fullmatch(r"[A-Z][A-Z0-9]*(?:[.][A-Z0-9]+)?", symbol):
            continue
        ticker = symbol.replace(".", "-")
        exchange = row["Listing Exchange"]
        if (
            ticker not in tickers
            or exchange not in PREFIX
            or row["Test Issue"] != "N"
            or row["ETF"] != ("Y" if ticker == "SPY" else "N")
        ):
            continue
        family = "Nasdaq" if exchange == "Q" else "NYSE"
        if ticker in families and family not in families[ticker]:
            continue
        if ticker in result:
            raise ValueError(f"Ambiguous listing for {ticker}")
        result[ticker] = f"{PREFIX[exchange]}:{symbol}"
    return result


def read(path: Path | None, url: str) -> str:
    if path:
        return path.read_text(encoding="utf-8-sig")
    request = Request(
        url,
        headers={
            "User-Agent": "StockPulse AI Research (https://github.com/Jimmygodlight/stockpulse-ai)"
        },
    )
    with urlopen(request, timeout=30) as response:
        return response.read().decode("utf-8-sig")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--market", type=Path, default=PUBLIC / "market.json")
    parser.add_argument("--output", type=Path, default=PUBLIC / "venues.json")
    parser.add_argument("--directory", type=Path, help="Local nasdaqtraded.txt")
    parser.add_argument("--sec", type=Path, help="Local company_tickers_exchange.json")
    args = parser.parse_args()
    tickers = {s["ticker"] for s in json.loads(args.market.read_text())["stocks"]} | {
        "SPY"
    }
    result = build(
        tickers, read(args.directory, DIRECTORY), json.loads(read(args.sec, SEC))
    )
    if result.get("SPY") != "AMEX:SPY" or len(result) < 0.90 * len(tickers):
        parser.error("Incomplete venue coverage. Keeping the existing index.")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.output.parent) as folder:
        updated = Path(folder) / "venues.json"
        updated.write_text(
            json.dumps(result, separators=(",", ":"), sort_keys=True) + "\n"
        )
        updated.replace(args.output)
    print(f"Mapped {len(result):,} of {len(tickers):,} symbols including SPY.")
    print("Unresolved", sorted(tickers - result.keys()))


if __name__ == "__main__":
    main()
