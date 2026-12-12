"""Build issuer snapshots at SEC filing dates, without backdating restatements.

Each report is available for use only AFTER the reported filing date. The
Company Facts feed gives no time of day. Revenue growth compares matching
durations, including 52/53-week years. ROA uses end-of-period assets.
"""

import argparse
import gzip
import json
import math
from collections import defaultdict
from datetime import date
from pathlib import Path

import pandas as pd

TAGS = {
    "assets": ("Assets",),
    "liabilities": ("Liabilities",),
    "equity": (
        "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
        "StockholdersEquity",
    ),
    "income": ("NetIncomeLoss", "ProfitLoss"),
    "revenue": (
        # For REITs, contract revenue may exclude most operating income.
        "Revenues",
        "RevenuesNetOfInterestExpense",
        "SalesRevenueNet",
    ),
    "leases": ("OperatingLeaseLeaseIncome", "LeaseIncome"),
    "contract": (
        "RevenueFromContractWithCustomerExcludingAssessedTax",
        "RevenueFromContractWithCustomerIncludingAssessedTax",
    ),
}
FORMS = {"10-K", "10-Q", "10-K/A", "10-Q/A"}
FIELDS = ["ticker", "filed", "period", "roa", "growth", "margin", "leverage"]


def observations(payload):
    """Map publication day to reported values, independent of JSON array order."""
    gaap = payload.get("facts", {}).get("us-gaap", {})
    by_day = defaultdict(dict)
    for field, tags in TAGS.items():
        for priority, tag in enumerate(tags):
            for item in gaap.get(tag, {}).get("units", {}).get("USD", []):
                if item.get("form") not in FORMS:
                    continue
                try:
                    filed = date.fromisoformat(item["filed"])
                    end = date.fromisoformat(item["end"])
                    val = float(item["val"])
                    quarters = 0
                    if field in ("revenue", "income", "contract", "leases"):
                        days = (end - date.fromisoformat(item["start"])).days + 1
                        quarters = round(days / 91.31)
                        if not 1 <= quarters <= 4 or abs(days - 91.31 * quarters) > 15:
                            continue
                except (TypeError, KeyError, ValueError):
                    continue
                if end > filed or not math.isfinite(val):
                    continue
                key = (end, quarters, field)
                # Prefer an amendment, then the highest-priority available tag.
                quality = (item["form"].endswith("/A"), -priority, item.get("accn", ""))
                previous = by_day[filed].get(key)
                if previous is None or previous[0] < quality:
                    by_day[filed][key] = (quality, val)
                elif previous[0] == quality and previous[1] != val:
                    # Conflicting amounts under the same accession and tag.
                    by_day[filed][key] = (quality, None)
    return by_day


def revenue(item, n):
    # ASC 606 contract sales can omit rental income entirely. Drop the
    # proxy if rental income exceeds it and no consolidated total is tagged.
    if (n, "revenue") in item:
        return item[n, "revenue"]
    contract = item.get((n, "contract"))
    if contract is not None and contract >= item.get((n, "leases"), 0):
        return contract
    return None


def snapshots(payload):
    daily = observations(payload)
    known = defaultdict(dict)
    latest = None
    for filed in sorted(daily):
        for (end, quarters, field), (_, value) in daily[filed].items():
            if value is not None:
                known[end][quarters, field] = value
        if not known:
            continue
        end = max(known)
        if end == latest and all(k[0] < end for k in daily[filed]):
            continue
        latest = end
        current = known[end]
        assets = current.get((0, "assets"))
        debt = current.get((0, "liabilities"))
        equity = current.get((0, "equity"))
        if debt is None and assets is not None and equity is not None:
            debt = assets - equity
        # Prefer matched cumulative income/revenue, then longer periods.
        q = max(
            range(1, 5),
            key=lambda n: (int((n, "income") in current) + int(revenue(current, n) is not None), n),
        )
        income, sales = current.get((q, "income")), revenue(current, q)
        roa = leverage = margin = growth = None
        if assets is not None and assets > 0:
            if income is not None:
                roa = income * 4 / q / assets
            if debt is not None:
                leverage = debt / assets
        if sales is not None and sales > 0:
            if income is not None:
                margin = income / sales
            prior = [
                d for d in known if 350 <= (end - d).days <= 380 and (revenue(known[d], q) or 0) > 0
            ]
            if prior:
                prev = min(prior, key=lambda d: abs((end - d).days - 365))
                growth = sales / revenue(known[prev], q) - 1
        if any(x is not None for x in (roa, growth, margin, leverage)):
            yield dict(
                filed=filed, period=end, roa=roa, growth=growth, margin=margin, leverage=leverage
            )


def build(constituents, cache):
    members = pd.read_csv(constituents, keep_default_na=False)
    rows = []
    for cik, group in members.groupby("CIK"):
        path = cache / f"CIK{int(cik):010d}.json.gz"
        if not path.exists():
            continue
        with gzip.open(path, "rb") as stream:
            payload = json.load(stream)
        if int(payload["cik"]) != int(cik):
            raise ValueError(f"Unexpected CIK in {path}")
        reports = list(snapshots(payload))
        for ticker in group.Symbol:
            rows.extend(dict(ticker=ticker.replace(".", "-"), **r) for r in reports)
    out = pd.DataFrame(rows, columns=FIELDS)
    if out.empty or out.duplicated(["ticker", "filed"]).any():
        raise ValueError("Expected a nonempty filing history and unique ticker/date pairs")
    return out.sort_values(["ticker", "filed"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("constituents", type=Path)
    parser.add_argument("cache", type=Path)
    parser.add_argument("--output", type=Path, default=Path("filings.csv"))
    args = parser.parse_args()
    df = build(args.constituents, args.cache)
    df.to_csv(args.output, index=False)
    print(f"{len(df):,} reports covering {df.ticker.nunique()} tickers")
    print(df[FIELDS[3:]].notna().mean().round(3))


if __name__ == "__main__":
    main()
