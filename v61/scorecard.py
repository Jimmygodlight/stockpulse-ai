"""Value frozen V6.1 forecasts without fitting models or recording new signals."""

import argparse
import json
from datetime import datetime, time, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

from download_history import NY, download
from v5.artifacts import digest
from v5.models import BPS, H

from .__main__ import matching_report, read_policy
from .journal import BOOKS, SESSION, _capture, _identity, _load, _score

DEFAULT = Path(__file__).resolve().parents[1] / "evaluation/v6.1/policy.json"


def read_decisions(policy, journal, now):
    lock = read_policy(policy)
    report = matching_report(policy, lock)
    try:
        limits = {k: report["full"][k]["threshold"] for k in BOOKS}
        if not all(type(v) in (int, float) and 0 <= v <= 1.01 for v in limits.values()):
            raise ValueError("Invalid study threshold")
    except (KeyError, TypeError) as exc:
        raise ValueError("Missing original validation thresholds") from exc
    identity = _identity(digest(policy), lock["asof"])
    log, _ = _load(journal, identity, now.astimezone(NY).date().isoformat())
    if not log:
        raise ValueError("Empty paper journal. Supply a directory of frozen decisions.")
    for day, point in log.items():
        stamp = datetime.fromisoformat(point["captured_at"])
        _capture(pd.Timestamp(day), stamp)
        if stamp > now:
            raise ValueError("Future observation in paper journal")
    return log, limits


def schedule(log):
    first = pd.Timestamp(min(log))
    last = pd.Timestamp(max(log))
    return {
        "first_signal": str(first.date()),
        "last_signal": str(last.date()),
        "logged_days": len(log),
        "first_open": str((first + SESSION).date()),
        "first_maturity": str((first + H * SESSION).date()),
        "last_maturity": str((last + H * SESSION).date()),
    }


def _symbols(points):
    return {p["ticker"] for point in points for k in BOOKS for p in point[k]}


def refresh(log, now):
    """Only fetch the benchmark and logged symbols, through yesterday in New York."""
    first = pd.Timestamp(min(log))
    last = pd.Timestamp(max(log))
    day = pd.Timestamp(now.astimezone(NY).date())
    through = min(last + H * SESSION, day - SESSION)
    if through <= first and first == last:
        return None
    if through < last:
        raise ValueError("Wait until midnight New York for the latest logged close")
    end = through.date() + timedelta(days=1)
    frames = []
    for symbol in ["SPY", *sorted(_symbols(log.values()))]:
        frame = download(symbol, first.date(), end)
        if symbol == "SPY" and pd.Timestamp(frame.date.max()) != through:
            raise ValueError(
                f"Missing the latest completed SPY quote for {through.date()}"
            )
        frames.append(frame)
    return pd.concat(frames, ignore_index=True)


def _completed(fills, threshold, spy):
    """Compare each completed fill to equal dollars in SPY over the same dates."""
    high = [t for t in fills if t["forecast"] >= threshold]
    fee = BPS / 10000
    spread = []
    wins = sum(t["pnl"] > 0 for t in high)
    for t in fills:
        gross = spy.at[t["exit_date"], "close"] / spy.at[t["entry_date"], "open"]
        benchmark = gross * (1 - fee) / (1 + fee) - 1
        spread.append(t["pnl"] - t["cost"] * benchmark)
    return {
        "threshold": threshold,
        "exceptional_count": len(high),
        "exceptional_dates": len({t["signal_date"] for t in high}),
        "exceptional_wins": wins,
        "exceptional_rate": wins / len(high) if high else None,
        "beat_spy": sum(bool(delta > 1e-10) for delta in spread),
        "matched_spy_gap": float(sum(spread) / sum(t["cost"] for t in fills))
        if fills
        else None,
    }


def evaluate(log, limits, prices, now):
    """Use the same sleeve simulator as the journal, through the last due exit."""
    history = prices[["ticker", "date", "open", "close"]].copy()
    history["date"] = pd.to_datetime(history.date, format="%Y-%m-%d", errors="raise")
    selected = history.ticker.isin(_symbols(log.values()) | {"SPY"})
    last = pd.Timestamp(max(log))
    due = last + H * SESSION
    history = history.loc[selected & history.date.between(min(log), due)].copy()
    through = history.date.max()
    if pd.isna(through) or through < last:
        raise ValueError("Prices must cover the full journal")
    if datetime.combine(through.date(), time(16), NY) > now:
        raise ValueError("Wait until the last supplied market close is complete")
    days = pd.date_range(min(log), through, freq=SESSION)
    spy = pd.DatetimeIndex(history.loc[history.ticker == "SPY", "date"].sort_values())
    if (
        not spy.as_unit("ns").equals(days.as_unit("ns"))
        or not history.date.isin(days).all()
    ):
        raise ValueError("Missing or unexpected SPY calendar dates")
    quotes = history[["open", "close"]].astype(float)
    if (
        history.duplicated(["date", "ticker"]).any()
        or not np.isfinite(quotes).all().all()
        or (quotes <= 0).any().any()
    ):
        raise ValueError("Require unique, finite, positive adjusted prices")
    history[["open", "close"]] = quotes
    # A missing quote must never turn a scheduled fill into idle cash.
    available = set(zip(history.date, history.ticker))
    for day, point in log.items():
        i = days.get_loc(pd.Timestamp(day))
        for ticker in _symbols([point]):
            for session in days[i + 1 : i + 1 + H]:
                if (session, ticker) not in available:
                    raise ValueError(f"Missing {ticker} quote for {session.date()}")
    sessions = days.strftime("%Y-%m-%d").tolist()
    benchmark = history.loc[history.ticker == "SPY"].set_index("date")
    results = {}
    for name in BOOKS:
        result = _score(log, name, history, sessions, include_fills=True)
        result.update(_completed(result.pop("fills"), limits[name], benchmark))
        results[name] = result
    marked = results["v4"]["if_closed_today"]
    return {
        **schedule(log),
        "unrecorded_sessions": days.get_loc(last) + 1 - len(log),
        "through": str(through.date()),
        "spy_return": marked["spy_return"] if marked else None,
        **results,
    }


def render(result):
    def percent(x):
        return "—" if x is None else f"{x:+.2%}"

    def points(x):
        return "—" if x is None else f"{100 * x:+.2f} pp"

    def wins(count, total):
        return "—" if not total else f"{count}/{total} ({count / total:.1%})"

    labels = {"v4": "V4", "v6": "V6", "v61": "V6.1"}
    lines = [
        f"StockPulse  ·  Paper forecasts  ·  Recorded sessions {result['logged_days']}",
        f"First signal {result['first_signal']}  |  Next open {result['first_open']}  |  First scheduled exit {result['first_maturity']}",
    ]
    if "status" in result:
        lines.append(
            "  |  ".join(
                f"{labels[k]}  {n} signals" for k, n in result["signals"].items()
            )
        )
        lines.append(result["status"])
        return "\n".join(lines)
    if result["unrecorded_sessions"]:
        lines.append(
            f"Sessions without decisions between the first and last record {result['unrecorded_sessions']} (held in cash)"
        )
    lines.extend(
        [
            f"Through {result['through']}  |  Full investment in SPY {percent(result['spy_return'])}",
            "Portfolio if sold at the last supplied close, including cash and costs",
        ]
    )
    for k, name in labels.items():
        mark = result[k]["if_closed_today"] or {}
        lines.append(
            f"{name:<5}  net {percent(mark.get('total_return')):>8}   drawdown {percent(mark.get('drawdown')):>8}   pending {result[k]['pending']}"
            + ("   HALTED" if mark.get("halted") else "")
        )
    lines.append(f"Completed {H}-session trades only")
    for k, name in labels.items():
        stats = result[k]
        lines.append(
            f"{name:<5}  wins {wins(stats['wins'], stats['trades']):>15}   high confidence {wins(stats['exceptional_wins'], stats['exceptional_count']):>15}   vs matched SPY {points(stats['matched_spy_gap'])}"
        )
    lines.append(
        "Matched SPY uses the same dollars, entry opens, exit closes and fees. A dash means no observation."
    )
    return "\n".join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--policy",
        type=Path,
        default=DEFAULT,
        help="Policy with its original report.json",
    )
    parser.add_argument(
        "--journal",
        type=Path,
        default=DEFAULT.parent / "paper",
        help="Directory of dated paper decisions",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Include detailed metrics and probability scores",
    )
    source = parser.add_mutually_exclusive_group()
    source.add_argument(
        "--prices", type=Path, help="Adjusted price CSV with date,ticker,open,close"
    )
    source.add_argument(
        "--refresh", action="store_true", help="Download only journal symbols and SPY"
    )
    args = parser.parse_args(argv)
    now = datetime.now(NY)
    log, limits = read_decisions(args.policy, args.journal, now)
    prices = None
    if args.prices:
        prices = pd.read_csv(
            args.prices,
            usecols=["ticker", "date", "open", "close"],
            keep_default_na=False,
        )
    elif args.refresh:
        prices = refresh(log, now)
    if prices is None:
        result = {
            **schedule(log),
            "signals": {k: sum(len(p[k]) for p in log.values()) for k in BOOKS},
            "status": "Waiting for a completed entry session."
            if args.refresh
            else "Schedule only. Use --refresh or --prices to value the journal.",
        }
    else:
        result = evaluate(log, limits, prices, now)
    print(
        json.dumps(result, indent=2, allow_nan=False) if args.json else render(result)
    )


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, IndexError, TypeError) as exc:
        raise SystemExit(f"StockPulse: {exc}") from None
