"""Historical evaluation with a validation-only strategy and confidence cutoff."""

import argparse
import json
from hashlib import sha256
from pathlib import Path

import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits

from v3.__main__ import forecast_log, stress_test
from v3.portfolio import simulate
from v3.site import build_site

from .signals import HORIZONS, MODELS, orders, prepare, train
from .uncertainty import intervals

START = "2022-01-01"
TEST = "2025-01-01"


def evaluate(basket, prices, h, bps, threshold=None):
    replay = simulate(basket, prices, h, bps=bps)
    lookup = {(str(o.date.date()), o.ticker): float(o.probability) for o in basket.itertuples()}
    trades = replay["trades"]
    for t in trades:
        t["probability"] = lookup[t["signal_date"], t["ticker"]]
    if threshold is None:
        threshold = float(np.quantile([t["probability"] for t in trades], 0.90)) if trades else 1.01
    for t in trades:
        t["exceptional"] = t["probability"] >= threshold
    subset = [t["pnl"] > 0 for t in trades if t["exceptional"]]
    dates = sorted(set(t["signal_date"] for t in trades if t["exceptional"]))
    replay["metrics"].update(
        exceptional_dates=len(dates),
        exceptional_start=dates[0] if dates else None,
        exceptional_end=dates[-1] if dates else None,
        exceptional_count=len(subset),
        exceptional_rate=sum(subset) / len(subset) if subset else None,
    )
    replay["threshold"] = threshold
    return replay


def select(runs):
    """Reward returns and risk-adjusted performance on validation dates."""
    candidates = []
    for row in runs:
        m = row["validation"]
        if m["trades"] < 250 or m["halted"] or m["drawdown"] <= -0.20 or m["total_return"] <= 0:
            continue
        candidates.append((m["total_return"] + 0.25 * m["sharpe"], row["id"]))
    if not candidates:
        raise ValueError("No qualifying strategy. Do not promote a model.")
    return max(candidates)[1]


def latest_signals(panel, basket, threshold):
    out = []
    for order in basket[basket.date == panel.dates[-1]].itertuples():
        j = list(panel.names).index(order.ticker)
        stats = {k: panel.reports[k][-1, j] for k in ["roa", "growth", "filed"]}
        for k, value in stats.items():
            stats[k] = (
                None
                if pd.isna(value)
                else str(pd.Timestamp(value).date())
                if k == "filed"
                else float(value)
            )
        out.append(
            dict(
                ticker=order.ticker,
                sector=panel.sector[j],
                score=order.score,
                weight=order.weight,
                probability=order.probability,
                exceptional=order.probability >= threshold,
                **stats,
            )
        )
    return out


def sensitivities(orders, prices, h, bps):
    """Report alternative execution assumptions without reselecting the strategy."""
    rows = []
    for core, close in [(False, True), (True, False), (True, True)]:
        run = simulate(orders, prices, h, bps=bps, invest_residual=core, liquidate_at_end=close)
        stocks = [t for t in run["trades"] if t["ticker"] != "SPY"]
        spys = [t for t in run["trades"] if t["ticker"] == "SPY"]
        rows.append(
            dict(
                spy_residual=core,
                final_close=close,
                **run["metrics"],
                spy_count=len(spys),
                spy_wins=sum(t["pnl"] > 0 for t in spys),
                stock_wins=sum(t["pnl"] > 0 for t in stocks) / len(stocks) if stocks else None,
            )
        )
    return rows


def experiment(prices, filings, bps):
    panel = prepare(prices, filings)
    val = prices[(prices.date >= START) & (prices.date < TEST)]
    test = prices[prices.date >= TEST]
    if prices.date.min() >= pd.Timestamp("2019-01-01") or test.date.nunique() < 120:
        raise ValueError(
            "Need prices starting before 2019 and at least 120 test sessions from 2025"
        )
    if not np.isfinite(panel.reports["roa"]).any():
        raise ValueError("No usable filings found")
    runs = []
    baskets = {}
    earlier = {}
    for h in HORIZONS:
        print(f"Scoring {h} sessions", flush=True)
        base = train(panel, h, bps, False)
        extended = train(panel, h, bps, True)
        for key, title in MODELS.items():
            ident = f"{key}-{h}"
            basket = orders(panel, h, key, base if key == "price" else extended, START)
            validation = evaluate(basket[basket.date < TEST], val, h, bps)
            runs.append(
                dict(
                    id=ident,
                    horizon=h,
                    model=title,
                    validation=validation["metrics"],
                    threshold=validation["threshold"],
                )
            )
            baskets[ident] = basket[basket.date >= TEST]
            earlier[ident] = basket[basket.date < TEST]
    selected = select(runs)
    result = dict(
        asof=str(test.date.max().date()),
        start=str(test.date.min().date()),
        universe=len(panel.names),
        issuers=int(np.isfinite(panel.reports["roa"]).any(axis=0).sum()),
        bps=bps,
        selected=selected,
        runs=runs,
    )
    for row in runs:
        h, ident = row["horizon"], row["id"]
        basket = baskets[ident]
        replay = evaluate(basket, test, h, bps, row["threshold"])
        row["metrics"] = replay["metrics"]
        if ident == selected:
            result.update(
                threshold=row["threshold"],
                curve=replay["curve"],
                trades=replay["trades"],
                intervals=intervals(replay["curve"], replay["trades"], h * 2),
                latest=latest_signals(panel, basket, row["threshold"]),
                costs=stress_test(basket, test, h, bps),
                sensitivities=sensitivities(basket, test, h, bps),
                sensitivity_validation=sensitivities(earlier[ident], val, h, bps),
            )
            result["residual_costs"] = [
                dict(bps=fee, **simulate(basket, test, h, bps=fee, invest_residual=True)["metrics"])
                for fee in sorted({0, 5, 10, 20, 50, bps})
            ]
            print(ident, row["metrics"], flush=True)
    return result


def save(result, output):
    output.mkdir(exist_ok=True, parents=True)
    rows = [
        dict(
            id=r["id"],
            selected=r["id"] == result["selected"],
            period=p,
            threshold=r["threshold"],
            **r[k],
        )
        for r in result["runs"]
        for p, k in [("validation", "validation"), ("test", "metrics")]
    ]
    pd.DataFrame(rows).to_csv(output / "metrics.csv", index=False)
    for name in [
        "costs",
        "trades",
        "latest",
        "sensitivities",
        "sensitivity_validation",
        "residual_costs",
    ]:
        pd.DataFrame(result[name]).to_csv(output / f"{name}.csv", index=False)
    data = output / "data.json.tmp"
    data.write_text(json.dumps(result, allow_nan=False, separators=(",", ":")))
    data.replace(output / "data.json")
    build_site(output, Path(__file__).with_name("web"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prices", type=Path)
    parser.add_argument("filings", type=Path)
    parser.add_argument("--output", type=Path, default=Path("results/v4"))
    parser.add_argument("--bps", type=float, default=5.0)
    parser.add_argument(
        "--record", action="store_true", help="Archive current paper signals, on fresh data only"
    )
    args = parser.parse_args()
    prices = pd.read_csv(args.prices, parse_dates=["date"], keep_default_na=False)
    filings = pd.read_csv(args.filings)
    with threadpool_limits(1):
        result = experiment(prices, filings, args.bps)
    result["inputs"] = {
        k: sha256(f.read_bytes()).hexdigest()
        for k, f in [("prices", args.prices), ("filings", args.filings)]
    }
    if args.record:
        row = next(r for r in result["runs"] if r["id"] == result["selected"])
        forecasts = [dict(t, picked=not row["metrics"]["halted"]) for t in result["latest"]]
        args.output.mkdir(exist_ok=True, parents=True)
        result["forward"] = forecast_log(
            args.output, dict(row, rankings=forecasts), prices, args.bps
        )
    save(result, args.output)


if __name__ == "__main__":
    main()
