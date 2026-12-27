"""Build a static, credential-free close snapshot from the existing research models."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits

from v5.models import eligible
from v6.strategy import adjusted, market
from v7.forecast import forecast
from v61.__main__ import load
from v61.coverage import check_coverage
from v61.journal import SESSION

from .paper import ASOF, dashboard

HISTORY = 253  # 252 close-to-close returns
MAX_FILING_AGE = pd.Timedelta(90, unit="D")


def _companies(path, panel):
    names = pd.read_csv(path, dtype=str, keep_default_na=False)
    if not {"Symbol", "Security", "CIK"} <= set(names):
        raise ValueError("Roster needs Symbol, Security and CIK")
    names.index = names.Symbol.str.replace(".", "-", regex=False)
    # Original 503-stock list includes HUBB, excluded from the validated dataset.
    if "HUBB" not in panel.names:
        names = names.drop("HUBB", errors="ignore")
    if (
        not names.index.is_unique
        or set(names.index) != set(panel.names)
        or not names.Security.str.strip().ne("").all()
        or not names.CIK.str.fullmatch(r"[0-9]{1,10}").all()
    ):
        raise ValueError("Need one named company and CIK per snapshot ticker")
    return names.loc[panel.names]


def _check(prices, panel, record):
    # Check the entire current rolling training window, as in V7. A missing
    # SPY session would otherwise shift the horizon for every stock at once.
    start = "2022-01-01"
    expected = pd.date_range(start, panel.dates[-1], freq=SESSION)
    if (
        not panel.dates[panel.dates >= start]
        .as_unit("ns")
        .equals(expected.as_unit("ns"))
    ):
        raise ValueError("Missing or unexpected SPY sessions since 2022")
    check_coverage(prices, {"asof": ASOF})
    # Report the latest filing actually used, never the retrieval date or a
    # later record in the source CSV. Each company also has its own as-of date.
    latest = pd.DatetimeIndex(panel.reports["filed"][-1]).max()
    if pd.isna(latest) or not eligible(panel)[-1].any():
        raise ValueError("No timely growth and ROA data for this close")
    if record and panel.dates[-1] - latest > MAX_FILING_AGE:
        raise ValueError("Latest usable filing is over 90 days old. Refresh SEC data.")
    return latest.date().isoformat()


def _number(value, digits=6):
    return round(float(value), digits) if np.isfinite(value) else None


def _quote(ticker, name, sector, closes):
    recent = closes[-64:]
    risk = np.std(recent[1:] / recent[:-1] - 1, ddof=1) * np.sqrt(252)
    return {
        "ticker": ticker,
        "name": name,
        "sector": sector,
        "prices": [_number(v, 2) for v in closes[-HISTORY:]],
        "volatility": _number(risk),
    }


def _explain(panel, j, prediction):
    """Explain the additive V6 rank, separately from the fitted forecast."""
    if not panel.eligible[-1, j]:
        return "Outside the V6 screen. It requires index membership, 253 closes and 20 sessions of positive volume."
    growth = panel.reports["growth"][-1, j]
    if not np.isfinite(growth) or not np.isfinite(panel.reports["roa"][-1, j]):
        return "V6 needs recent filings with both revenue growth and return on assets. At least one is unavailable."
    trend = 0.60 * panel.factors["price"][-1, j]
    sales = 0.30 * panel.accounts[-1, j, 0]
    quality = panel.factors["growth"][-1, j] - trend - sales
    terms = {
        "Price trend": trend,
        "Revenue growth": sales,
        "Financial quality": quality,
    }
    first, second = sorted(terms, key=lambda k: abs(terms[k]), reverse=True)[:2]

    def contribution(label):
        value = terms[label]
        if abs(value) < 0.005:
            return f"{label} has little effect on the V6 score."
        suffix = (
            (" to" if value > 0 else " from") + " the V6 score"
            if label == first
            else ""
        )
        verb = "adds" if value > 0 else "subtracts"
        return f"{label} {verb} {abs(value):.2f}{suffix}."

    gap = round(100 * prediction.excess[-1, j], 2)
    if gap == 0:
        comparison = "V7 projects a 40-session return close to SPY's after costs."
    else:
        unit = "point" if abs(gap) == 1 else "points"
        direction = "above" if gap > 0 else "below"
        comparison = (
            f"V7 estimates a 40-session return {abs(gap):.2f} percentage {unit} "
            f"{direction} SPY after costs."
        )
    return f"{contribution(first)} {contribution(second)} {comparison}"


def _stocks(prices, panel, companies, prediction):
    spy = prices.loc[prices.ticker.eq("SPY")].sort_values("date").close.to_numpy()
    fields = ("win", "net", "beat", "excess")
    rows = [
        {
            **_quote("SPY", "SPDR S&P 500 ETF Trust", "Benchmark", spy),
            **dict.fromkeys((*fields, "score", "growth", "roa", "filed", "cik")),
            "eligible": False,
            "explanation": "SPY tracks the S&P 500. V7 compares each stock with this fund over the same 40 sessions after estimated costs.",
        }
    ]
    pool = eligible(panel)[-1]
    for j, ticker in enumerate(panel.names):
        company = companies.iloc[j]
        filed = panel.reports["filed"][-1, j]
        estimates = {
            key: _number(getattr(prediction, key)[-1, j]) if pool[j] else None
            for key in fields
        }
        if pool[j] and None in estimates.values():
            raise ValueError(f"Incomplete model estimates for {ticker}")
        rows.append(
            {
                **_quote(ticker, company.Security, panel.sector[j], panel.close[:, j]),
                **estimates,
                "score": _number(panel.factors["growth"][-1, j]) if pool[j] else None,
                "growth": _number(panel.reports["growth"][-1, j]),
                "roa": _number(panel.reports["roa"][-1, j]),
                "filed": None
                if pd.isna(filed)
                else pd.Timestamp(filed).date().isoformat(),
                "cik": company.CIK.zfill(10),
                "eligible": bool(pool[j]),
                "explanation": _explain(panel, j, prediction),
            }
        )
    return rows


def build(
    snapshot: Path, roster: Path, journal: Path, output: Path, *, record: bool = False
) -> None:
    """Replace the published JSON only after validating all quotes and model outputs."""
    with threadpool_limits(limits=1):
        prices, panel = load(snapshot, None)
        companies = _companies(roster, panel)
        filed = _check(prices, panel, record)
        state = market(panel, prices)
        prediction = forecast(panel, prices)
        stocks = _stocks(prices, panel, companies, prediction)
        sizes = adjusted(panel, "volatility", state).size
        picks, paper = dashboard(
            panel, prices, prediction, sizes, journal, record=record
        )
    last = state.iloc[-1]
    feed = {
        "asof": panel.dates[-1].date().isoformat(),
        "filingsAsOf": filed,
        "dates": panel.dates[-HISTORY:].strftime("%Y-%m-%d").tolist(),
        "market": {
            "regime": last.regime,
            "volatility": _number(last.volatility),
            "breadth": _number(last.breadth),
            "above200": bool(last.above_200),
        },
        "stocks": stocks,
        "picks": picks,
        "paper": paper,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as scratch:
        temp = Path(scratch) / "data.json"
        temp.write_text(
            json.dumps(feed, allow_nan=False, ensure_ascii=False, separators=(",", ":"))
            + "\n",
            encoding="utf-8",
        )
        temp.replace(output)
