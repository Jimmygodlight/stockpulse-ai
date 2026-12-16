"""Extract standalone year-over-year EPS comparisons from cached SEC filings."""

import argparse
import gzip
import json
import math
from collections import defaultdict
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from v4.fundamentals import FORMS

TAGS = (
    "EarningsPerShareDiluted",
    "EarningsPerShareBasicAndDiluted",
    "EarningsPerShareBasic",
)
LIFE = 63
FIELDS = ["ticker", "filed", "signal"]


def _quarters(rows):
    """Keep accession, period and filing day together, including on revisions."""
    filings = defaultdict(dict)
    for r in rows:
        if r.get("form") not in FORMS or not r.get("accn"):
            continue
        try:
            start, end, filed = (
                date.fromisoformat(r[k]) for k in ("start", "end", "filed")
            )
            value = float(r["val"])
        except (KeyError, TypeError, ValueError):
            continue
        if (
            end > filed
            or not 80 <= (end - start).days + 1 <= 100
            or not math.isfinite(value)
        ):
            continue
        doc = filings[(filed, r["accn"], r["form"].endswith("/A"))]
        key = (end, start)
        # Ambiguous values in the same document cannot be reliably assigned.
        doc[key] = value if doc.get(key, value) == value else None
    return filings


def _reports(payload):
    """Match both EPS values within a single document and on the same share basis."""
    gaap = payload.get("facts", {}).get("us-gaap", {})
    by_date = {}
    for priority, tag in enumerate(TAGS):
        rows = gaap.get(tag, {}).get("units", {}).get("USD/shares", [])
        for (filed, accn, amendment), doc in _quarters(rows).items():
            end, start = max(doc)
            current = doc[end, start]
            if (
                current is None
                or (filed - end).days > 100
                or sum(d == end for d, _ in doc) > 1
            ):
                continue
            prior = [
                v
                for (old, begin), v in doc.items()
                if 350 <= (end - old).days <= 380
                and abs((end - start).days - (old - begin).days) <= 8
            ]
            if len(prior) != 1 or prior[0] is None:
                continue
            previous = prior[0]
            signal = math.tanh(
                4 * (current - previous) / (abs(current) + abs(previous) + 0.20)
            )
            rank = (end, amendment, -priority, accn)
            if filed not in by_date or rank > by_date[filed][0]:
                by_date[filed] = (rank, signal)
    latest = date.min
    for filed, (rank, signal) in sorted(by_date.items()):
        if rank[0] >= latest:
            latest = rank[0]
            yield filed, signal


def build(constituents, cache):
    """Read the cached files that v4.fetch writes, sharing facts across classes."""
    members = pd.read_csv(constituents, keep_default_na=False)
    rows = []
    for cik, group in members.groupby("CIK"):
        path = Path(cache) / f"CIK{int(cik):010d}.json.gz"
        if not path.exists():
            continue
        with gzip.open(path, "rb") as stream:
            payload = json.load(stream)
        if int(payload["cik"]) != int(cik):
            raise ValueError(f"Unexpected CIK in {path}")
        for filed, signal in _reports(payload):
            rows.extend(
                (ticker.replace(".", "-"), filed, signal) for ticker in group.Symbol
            )
    result = pd.DataFrame(rows, columns=FIELDS)
    if result.empty or result.duplicated(["ticker", "filed"]).any():
        raise ValueError(
            "Expected nonempty EPS history with unique ticker and filing dates"
        )
    return result.sort_values(["ticker", "filed"], ignore_index=True)


def _read(path):
    frame = pd.read_csv(path, dtype=str, keep_default_na=False)
    if (
        set(frame) != set(FIELDS)
        or frame.empty
        or not isinstance(frame.index, pd.RangeIndex)
        or not frame.ticker.str.fullmatch(r"[A-Z][A-Z0-9-]{0,10}").all()
        or not frame.filed.str.fullmatch(r"\d{4}-\d{2}-\d{2}").all()
        or frame.duplicated(["ticker", "filed"]).any()
    ):
        raise ValueError(
            "Expected unique EPS rows ticker,filed,signal with ISO filing dates"
        )
    frame["filed"] = pd.to_datetime(frame.filed, format="%Y-%m-%d", errors="raise")
    frame["signal"] = pd.to_numeric(frame.signal, errors="coerce")
    if not frame.signal.between(-1, 1).all():
        raise ValueError("EPS signal must be finite and in [-1, 1]")
    return frame.sort_values("filed")


def earnings(panel, path=None):
    """Apply only earlier filings. Zero represents no signal or unchanged EPS."""
    effect = np.zeros(panel.close.shape)
    covered = np.zeros(effect.shape, dtype=bool)
    count = matched = 0
    if path is not None:
        frame = _read(path)
        count = len(frame)
        dates = panel.dates
        if dates.tz is not None:
            dates = dates.tz_convert("America/New_York").tz_localize(None)
        days = dates.to_numpy(dtype="datetime64[D]").astype(np.int64)
        columns = {ticker: i for i, ticker in enumerate(panel.names)}
        for ticker, data in frame.groupby("ticker"):
            if ticker not in columns:
                continue
            j = columns[ticker]
            filings = data.filed.to_numpy(dtype="datetime64[D]").astype(np.int64)
            last = np.searchsorted(filings, days, side="left") - 1
            usable = np.flatnonzero((last >= 0) & panel.eligible[:, j])
            age = days[usable] - filings[last[usable]]
            active = usable[age <= LIFE]
            index = last[active]
            effect[active, j] = data.signal.to_numpy()[index] * (
                (LIFE + 1 - age[age <= LIFE]) / LIFE
            )
            covered[active, j] = True
            matched += len(np.unique(index))
    return effect, {
        "events": count,
        "matched_events": matched,
        "tickers": int(covered.any(axis=0).sum()),
        "sessions": int(covered.any(axis=1).sum()),
        "covered_stock_days": int(covered.sum()),
        "eligible_stock_days": int(panel.eligible.sum()),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("constituents", type=Path)
    parser.add_argument("cache", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.output.exists():
            raise FileExistsError(
                f"Choose a new output path. Already saved {args.output}"
            )
        data = build(args.constituents, args.cache)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        data.to_csv(args.output, index=False, mode="x")
    except (ValueError, OSError) as exc:
        parser.exit(1, f"StockPulse: {exc}\n")
    print(
        f"Wrote {len(data):,} seasonal EPS observations for {data.ticker.nunique()} tickers to {args.output}"
    )


if __name__ == "__main__":
    main()
