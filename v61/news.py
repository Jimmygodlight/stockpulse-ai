"""Convert dated, issuer-tagged headlines to conservative daily V6 news signals."""

import argparse
import json
import re
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd

from v6.events import _TIMESTAMP

NY = ZoneInfo("America/New_York")
TICKER = re.compile(r"[A-Z][A-Z0-9-]{0,10}")
# fmt: off
POSITIVE = {
    "beat", "beats", "beating", "exceed", "exceeds", "exceeded", "outperform",
    "outperforms", "outperformed", "upgrade", "upgrades", "upgraded", "raise",
    "raises", "raised", "surge", "surges", "surged", "soar", "soars", "soared",
    "jump", "jumps", "jumped", "rise", "rises", "rising", "rose", "rally",
    "rallies", "rallied", "climb", "climbs", "climbed", "grow", "grows", "growth",
    "grew", "boost", "boosts", "boosted", "rebound", "rebounds", "rebounded",
    "gain", "gains", "gained", "expand", "expands", "expanded", "expansion",
    "strong", "stronger", "robust", "bullish", "approval", "approved",
}
NEGATIVE = {
    "miss", "misses", "missed", "missing", "shortfall", "underperform",
    "underperforms", "underperformed", "downgrade", "downgrades", "downgraded",
    "cut", "cuts", "cutting", "slashes", "slashed", "lowered", "plunge",
    "plunges", "plunged", "drop", "drops", "dropped", "fall", "falls", "falling",
    "fell", "sink", "sinks", "sank", "decline", "declines", "declined", "warning",
    "warns", "weak", "weaker", "weakness", "slowdown", "slows", "slowing",
    "slump", "slumps", "slumped", "loss", "losses", "tumble", "tumbles",
    "tumbled", "bearish", "bankruptcy", "layoffs", "layoff", "fraud", "probe",
    "recall", "recalls", "lawsuit",
}
NEGATION = {
    "no", "not", "never", "without", "won't", "can't", "doesn't", "didn't",
    "isn't",
}
# fmt: on
COLUMNS = ["available_at", "ticker", "kind", "signal"]


def sentiment(headline):
    """Average signed finance terms. An unrecognized or balanced title scores zero."""
    words = re.findall(r"[a-z]+(?:'[a-z]+)?", headline.lower().replace("’", "'"))
    signs = []
    for index, word in enumerate(words):
        sign = int(word in POSITIVE) - int(word in NEGATIVE)
        if sign and NEGATION.isdisjoint(words[max(0, index - 3) : index]):
            signs.append(sign)
    return sum(signs) / len(signs) if signs else 0.0


def _day(value):
    if not re.fullmatch(_TIMESTAMP, value):
        raise ValueError("News timestamps need seconds and a time zone")
    return datetime.fromisoformat(value).astimezone(NY).date()


def _csv_rows(path):
    table = pd.read_csv(path, keep_default_na=False, dtype=str)
    if set(table) != {"available_at", "ticker", "headline"} or not isinstance(
        table.index, pd.RangeIndex
    ):
        raise ValueError("Expected available_at,ticker,headline")
    for row in table.itertuples(index=False):
        if not TICKER.fullmatch(row.ticker) or not row.headline.strip():
            raise ValueError("Invalid news ticker or empty headline")
        yield _day(row.available_at), row.ticker, row.headline


def _archive(path, query):
    try:
        import duckdb
    except ImportError as exc:
        raise ValueError("Install duckdb to read optional Parquet archives") from exc
    if not Path(path).is_file():
        raise FileNotFoundError(path)
    try:
        with duckdb.connect(config={"threads": 2}) as con:
            data = con.execute(query, [str(path)])
            while chunk := data.fetchmany(8192):
                yield from chunk
    except duckdb.Error as exc:
        raise ValueError(f"Cannot read headline archive {path}: {exc}") from exc


def fmp_rows(rows, names):
    """FMP tags can be noisy. Require a ticker or issuer-name match in the title."""
    aliases = {}
    for symbol, name in names.items():
        name = re.split(
            r"[, (]+(?:Inc\b|Corp\b|Corporation\b|International\b|Ltd\b|plc\b|Class\b)",
            name,
            flags=re.IGNORECASE,
        )[0]
        if len(name) >= 4:
            aliases[symbol] = re.compile(r"\b" + re.escape(name) + r"\b", re.IGNORECASE)
    for ticker, stamp, title in rows:
        if not (ticker and title and stamp and TICKER.fullmatch(ticker)):
            continue
        explicit = any(
            ticker in match
            for match in re.findall(
                r"[$]([A-Z][A-Z0-9-]{0,10})\b|\((?:[A-Z]+:\s*)?([A-Z][A-Z0-9-]{0,10})\)",
                title,
            )
        )
        if explicit or (ticker in aliases and aliases[ticker].search(title)):
            yield _day(stamp) + timedelta(days=1), ticker, title


def nasdaq_rows(rows):
    """Keep a single stock tag matching the primary issuer. Ignore search metadata."""
    for symbol, stamp, title, tags in rows:
        if not (symbol and stamp and title and tags):
            continue
        ticker = symbol.upper()
        if not TICKER.fullmatch(ticker):
            continue
        if json.loads(tags) != [{"symbol": ticker, "type": "stocks"}]:
            continue
        day = datetime.strptime(stamp, "%b %d, %Y").date()
        yield day + timedelta(days=1), ticker, title


def convert(
    output, *, csv=None, fmp=None, nasdaq=None, members=None, filings=None, through=None
):
    """Deduplicate within ticker and NY availability date, then aggregate once."""
    if output.exists():
        raise FileExistsError(output)
    allowed = (
        set(pd.read_csv(filings, usecols=["ticker"], keep_default_na=False).ticker)
        if filings
        else None
    )
    feeds = []
    if csv:
        feeds.append(_csv_rows(csv))
    if fmp:
        names = {}
        if members:
            table = pd.read_csv(
                members, usecols=["Symbol", "Security"], keep_default_na=False
            )
            names = table.set_index("Symbol").Security.to_dict()
        feeds.append(
            fmp_rows(
                _archive(
                    fmp,
                    "SELECT DISTINCT symbol,publishedDate,title FROM read_parquet(?)",
                ),
                names,
            )
        )
    if nasdaq:
        feeds.append(
            nasdaq_rows(
                _archive(
                    nasdaq,
                    "SELECT DISTINCT primarysymbol,publish_date,title,on_symbol_json FROM read_parquet(?) WHERE primarysymbol <> ''",
                )
            )
        )
    groups = defaultdict(dict)
    for feed in feeds:
        for day, ticker, title in feed:
            if (through and day > through) or (
                allowed is not None and ticker not in allowed
            ):
                continue
            score = sentiment(title)
            if score:
                key = " ".join(re.findall(r"\w+", title.casefold()))
                groups[day, ticker][key] = score
    if not groups:
        raise ValueError("No matching headlines with directional terms")
    rows = []
    for (day, ticker), scores in sorted(groups.items()):
        stamp = datetime.combine(day, time(23, 59, 59), NY)
        signal = sum(sorted(scores.values())) / len(scores)
        rows.append((stamp.isoformat(), ticker, "news_sentiment", signal))
    output.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(rows, columns=COLUMNS).to_csv(output, index=False, mode="x")
    return sum(map(len, groups.values())), len(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--csv", type=Path, help="available_at,ticker,headline")
    parser.add_argument("--fmp", type=Path, help="Financial Modeling Prep RSS Parquet")
    parser.add_argument("--nasdaq", type=Path, help="AlphaDojo stock news Parquet")
    parser.add_argument(
        "--members", type=Path, help="Constituents CSV for FMP issuer names"
    )
    parser.add_argument("--filings", type=Path, help="Limit to tickers in filings.csv")
    parser.add_argument(
        "--through",
        type=date.fromisoformat,
        help="Inclusive New York availability date",
    )
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not any((args.csv, args.fmp, args.nasdaq)):
        parser.error("Supply --csv, --fmp or --nasdaq")
    try:
        count, days = convert(**vars(args))
    except (OSError, ValueError) as exc:
        parser.exit(1, f"StockPulse: {exc}\n")
    print(
        f"Converted {count:,} distinct scored titles to {days:,} daily signals in {args.output}"
    )


if __name__ == "__main__":
    main()
