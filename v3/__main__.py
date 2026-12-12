"""Run the V3 research terminal locally on a cached snapshot of daily bars."""

import argparse
import json
from pathlib import Path

import pandas as pd
from threadpoolctl import threadpool_limits

from .model import HORIZONS, POLICIES, inputs, momentum, picks, predict
from .portfolio import simulate
from .site import build_site


def choose(runs):
    # Lock the mandate on validation only. No test-period metric participates.
    qualified = [
        r
        for r in runs
        if not r["validation"]["halted"]
        and r["validation"]["trades"] >= 100
        and r["validation"]["total_return"] > 0
    ]
    if not qualified:
        return None
    return max(qualified, key=lambda r: r["validation"]["sharpe"])["id"]


def forecast_log(output, selected, prices, bps):
    """Save first observed research signals by date and replay completed cohorts."""
    folder = output / "forward"
    folder.mkdir(exist_ok=True)
    today = prices.date.max().date().isoformat()
    snapshot = folder / (today + ".json")
    if not snapshot.exists():
        names = [(r["ticker"], r["weight"]) for r in selected["rankings"] if r["picked"]]
        with snapshot.open("x") as f:
            json.dump(dict(id=selected["id"], date=today, tickers=names, bps=bps), f)
    archive = [json.loads(p.read_text()) for p in sorted(folder.glob("*.json"))]
    if any(a["id"] != selected["id"] or a["bps"] != bps for a in archive):
        raise ValueError("Use a new output folder for a changed strategy or fee")
    history = prices[prices.date >= archive[0]["date"]]
    days = sorted(history.loc[history.ticker == "SPY", "date"].dt.strftime("%Y-%m-%d"))
    if any(a["date"] not in days for a in archive):
        raise ValueError("Missing archived dates in price history")
    h = selected["horizon"]
    orders = pd.DataFrame(
        [(a["date"], t, w) for a in archive for t, w in a["tickers"]],
        columns=["date", "ticker", "weight"],
    )
    pending = orders.date.isin(days[-(h or 2) :]).sum()
    replay = {"trades": []}
    if len(days) > 1:
        replay = simulate(orders, history, h, bps=bps)
    return {
        "recordings": len(archive),
        "pending": int(pending),
        "completed": len(replay["trades"]),
        "metrics": replay.get("metrics"),
        "trades": replay["trades"],
    }


def stress_test(orders, prices, horizon, bps):
    """Use the original selections for all scenarios so only execution costs change."""
    cash_match = orders.groupby("date", as_index=False).weight.sum().assign(ticker="INDEX")
    benchmark = prices[prices.ticker == "SPY"]
    benchmark = pd.concat([benchmark, benchmark.assign(ticker="INDEX")], ignore_index=True)
    return [
        {
            "bps": cost,
            **simulate(orders, prices, horizon, bps=cost)["metrics"],
            "same_weights_spy": simulate(cash_match, benchmark, horizon, bps=cost)["metrics"][
                "total_return"
            ],
        }
        for cost in sorted({0, 5, 10, 20, 50, bps})
    ]


def run(prices, output, bps=5, record=False):
    panel = inputs(prices)
    dates, names = panel[:2]
    sectors = prices.groupby("ticker").sector.last().to_dict()
    validation = prices[prices.date.between("2022-01-01", "2024-12-31")]
    test = prices[prices.date >= "2025-01-01"]
    if dates.min() >= pd.Timestamp("2020-01-01") or dates.max() < pd.Timestamp("2025-03-01"):
        raise ValueError("Require pre-2020 history and data through at least March 2025")
    runs, orders = [], {}
    strength = momentum(panel)
    for h in HORIZONS:
        print(f"Fitting daily models for horizon {h}", flush=True)
        predictions = predict(panel, h, bps)
        for ranker, priority in [("ensemble", predictions["priority"]), ("momentum", strength)]:
            predictions["priority"] = priority
            latest = pd.DataFrame({k: v[-1] for k, v in predictions.items()}, index=names).dropna()
            latest.index.name = "ticker"
            latest["sector"] = latest.index.map(sectors)
            latest = latest.sort_values("priority", ascending=False, kind="stable").reset_index()
            for policy in POLICIES:
                key = f"{ranker}-{h}-{policy}"
                basket = picks(panel, predictions, policy, "2022-01-01")
                orders[key] = basket[basket.date >= "2025-01-01"]
                valid = simulate(basket[basket.date < "2025-01-01"], validation, h, bps=bps)
                latest["picked"] = latest.ticker.isin(
                    basket.loc[basket.date == dates[-1], "ticker"]
                )
                runs.append(
                    dict(
                        id=key,
                        ranker=ranker,
                        policy=policy,
                        horizon=h,
                        validation=valid["metrics"],
                        rankings=latest.to_dict("records"),
                    )
                )
    selected = choose(runs)
    summary = []
    for r in runs:
        r.update(simulate(orders[r["id"]], test, r["horizon"], bps=bps))
        for period, fields in [("validation", r["validation"]), ("test", r["metrics"])]:
            summary.append(
                dict(period=period, model=r["id"], selected=selected == r["id"], **fields)
            )
    output.mkdir(exist_ok=True, parents=True)
    pd.DataFrame(summary).to_csv(output / "metrics.csv", index=False)
    report = dict(
        asof=str(dates.max().date()),
        start=str(test.date.min().date()),
        universe=len(names),
        selected=selected,
        bps=bps,
        runs=runs,
    )
    if selected:
        winner = next(r for r in runs if r["id"] == selected)
        print(selected, winner["metrics"])
        report["costs"] = stress_test(orders[selected], test, winner["horizon"], bps)
        pd.DataFrame(report["costs"]).to_csv(output / "costs.csv", index=False)
        if record:
            report["forward"] = forecast_log(output, winner, prices, bps)
    else:
        print("No qualifying strategy on validation. No paper signals logged.")
    tmp = output / "data.json.tmp"
    tmp.write_text(json.dumps(report, allow_nan=False, separators=(",", ":")))
    tmp.replace(output / "data.json")
    build_site(output)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prices", type=Path)
    parser.add_argument("--output", type=Path, default=Path("results/v3"))
    parser.add_argument("--bps", type=float, default=5)
    parser.add_argument(
        "--record", action="store_true", help="Record latest signal for subsequent paper replay"
    )
    args = parser.parse_args()
    if not 0 <= args.bps < 10000:
        parser.error("Invalid one-way trading cost")
    prices = pd.read_csv(args.prices, parse_dates=["date"], keep_default_na=False)
    with threadpool_limits(1):
        run(prices, args.output, args.bps, args.record)


if __name__ == "__main__":
    main()
