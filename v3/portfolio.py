"""Long-only paper execution on a SPY session calendar, using adjusted USD prices.

Signals use completed bars. A positive horizon buys at the next open and sells
at the close of the Hth session. Zero buys at the next close and sells at the
following open. Use orders from a point-in-time universe, never a panel pruned
using the availability or returns of future bars.
"""

from dataclasses import dataclass
from numbers import Integral

import numpy as np
import pandas as pd


@dataclass
class Position:
    ticker: str
    sleeve: int
    entry: int
    exit: int
    price: float
    shares: float
    cost: float


def _calendar(prices):
    bars = prices[["date", "ticker", "open", "close"]].copy()
    bars["date"] = pd.to_datetime(bars.date)
    if bars[["date", "ticker"]].isna().any().any() or bars.duplicated(["date", "ticker"]).any():
        raise ValueError("Each symbol requires a unique, non-null session date")
    spy = bars.loc[bars.ticker == "SPY"].sort_values("date")
    dates = pd.DatetimeIndex(spy.date)
    if len(dates) < 2 or not bars.date.isin(dates).all():
        raise ValueError("Require at least two SPY sessions and no dates outside its calendar")
    if not (np.isfinite(spy[["open", "close"]]) & (spy[["open", "close"]] > 0)).all().all():
        raise ValueError("Invalid SPY benchmark prices")
    return bars, dates, spy


def _orders(picks, dates):
    if picks.empty:
        return {}
    orders = picks[["date", "ticker"]].copy()
    orders["date"] = pd.to_datetime(orders.date)
    if not orders.date.isin(dates).all() or orders.ticker.isna().any():
        raise ValueError("Signals must have a symbol and a date on the SPY calendar")
    if orders.duplicated().any() or orders.ticker.eq("SPY").any():
        raise ValueError("Supply distinct stock picks only. SPY is the benchmark.")
    orders["weight"] = (
        picks.weight if "weight" in picks else 1.0 / orders.groupby("date").ticker.transform("size")
    )
    if (
        not orders.weight.between(0, 1).all()
        or (orders.groupby("date").weight.sum() > 1.00000001).any()
    ):
        raise ValueError("Invalid allocation or leverage")
    groups = {}
    for d, t, w in orders.itertuples(index=False, name=None):
        groups.setdefault(d, []).append((t, w))
    if any(len(names) > 3 for names in groups.values()):
        raise ValueError("At most three picks per signal date")
    return groups


def _add_spy(orders, fractions):
    if fractions is not None and (
        not isinstance(fractions, pd.Series)
        or not isinstance(fractions.index, pd.DatetimeIndex)
        or not fractions.index.is_unique
        or fractions.index.hasnans
        or fractions.dtype.kind not in "iuf"
        or fractions.isna().any()
        or not fractions.between(0, 1).all()
        or not pd.Index(list(orders)).isin(fractions.index).all()
    ):
        raise ValueError("Supply one SPY fraction in [0, 1] per signal date")
    for day, basket in orders.items():
        used = sum(w for _, w in basket)
        if fractions is not None and used == 0:
            continue
        fraction = 1.0 if fractions is None else float(fractions.at[day])
        weight = (1.0 - used) * fraction
        if weight > 1e-10:
            basket.append(("SPY", weight))


def simulate(
    picks,
    prices,
    horizon,
    capital=10000,
    bps=5,
    limit=0.20,
    *,
    invest_residual=False,
    liquidate_at_end=False,
    residual_fractions=None,
):
    """Backtest preselected orders. All reported returns are fractions.

    Capital starts in H independent cash sleeves (one for overnight). Each
    sleeve reinvests only its own realized proceeds with signal-time weights
    (equal weights if unspecified). Unfilled orders keep their cash. Fractional shares, no
    interest or funding, proportional costs on both sides. Once a closing
    drawdown reaches the limit, no new entries occur, but exits stay fixed.
    Overnight losses realized at the open can halt that day's close entries.
    A halt cannot guarantee a drawdown cap.
    For positive horizons only, invest_residual sends any unallocated portion
    of a nonempty order basket to SPY at the same execution times and fees.
    Alternatively, residual_fractions is a Series indexed by signal date. Each
    value sends that fraction of the planned residual to SPY. Missing fills
    stay cash. A schedule may span more dates than the simulation.
    liquidate_at_end marks remaining positions as exits at the final close.
    """
    if not isinstance(horizon, Integral) or horizon < 0:
        raise ValueError("Horizon must be a nonnegative session count")
    if (
        not np.isfinite([capital, bps, limit]).all()
        or capital <= 0
        or not (0 <= bps < 10000 and 0 < limit <= 1)
    ):
        raise ValueError("Check capital, trading costs and drawdown limit")
    bars, dates, spy = _calendar(prices)
    orders = _orders(picks, dates)
    if horizon == 0 and (invest_residual or liquidate_at_end or residual_fractions is not None):
        raise ValueError("Sensitivity scenarios require a positive holding period")
    if invest_residual and residual_fractions is not None:
        raise ValueError("Choose either invest_residual or residual_fractions")
    if invest_residual or residual_fractions is not None:
        _add_spy(orders, residual_fractions)
    labels = dates.strftime("%Y-%m-%d").tolist()
    fee = float(bps) / 10000
    capital = float(capital)
    benchmark = capital * spy.close.to_numpy(float) / (float(spy.open.iloc[1]) * (1 + fee))
    benchmark[0] = capital
    benchmark[-1] *= 1 - fee

    # Keep missing entries separate from missing marks. A missing held bar
    # must fail loudly rather than retroactively removing a losing position.
    columns, names = pd.factorize(bars.ticker)
    by_name = {symbol: j for j, symbol in enumerate(names)}
    quotes = np.full((len(dates), len(names), 2), np.nan)
    quotes[dates.get_indexer(bars.date), columns] = bars[["open", "close"]].to_numpy(
        float, na_value=np.nan
    )

    def quote(i, name, at_open):
        if name not in by_name:
            return None
        x = quotes[i, by_name[name], 0 if at_open else 1]
        return float(x) if np.isfinite(x) and x > 0 else None

    sleeves = max(1, int(horizon))
    cash = [capital / sleeves] * sleeves
    holdings, trades = [], []
    curve = [{"date": labels[0], "value": capital, "spy": capital}]
    peak, drawdown = capital, 0.0
    halted = False
    skipped, unfilled = 0, 0
    halt_date = None

    def settle(pos, i, price):
        proceeds = pos.shares * price * (1 - fee)
        cash[pos.sleeve] += proceeds
        trades.append(
            {
                "ticker": pos.ticker,
                "signal_date": labels[pos.entry - 1],
                "entry_date": labels[pos.entry],
                "exit_date": labels[i],
                "entry_price": pos.price,
                "exit_price": price,
                "shares": pos.shares,
                "cost": pos.cost,
                "pnl": proceeds - pos.cost,
                "net_return": proceeds / pos.cost - 1,
            }
        )

    for i in range(1, len(dates)):
        if horizon == 0 and holdings:
            for pos in holdings:
                price = quote(i, pos.ticker, True)
                if price is None:
                    raise ValueError(f"Missing exit open for {pos.ticker} on {labels[i]}")
                settle(pos, i, price)
            holdings = []
            if not halted and sum(cash) <= peak * (1 - limit):
                halted, halt_date = True, labels[i]

        picks_today = orders.get(dates[i - 1], [])
        exit_day = i + 1 if horizon == 0 else i + horizon - 1
        if liquidate_at_end:
            exit_day = min(exit_day, len(dates) - 1)
        if exit_day >= len(dates) or halted:
            skipped += len(picks_today)
        elif picks_today:
            sleeve = (i - 1) % sleeves
            available = cash[sleeve]
            for name, weight in picks_today:
                allocation = available * weight
                if allocation == 0:
                    continue
                cash[sleeve] -= allocation
                price = quote(i, name, horizon > 0)
                if price is None:
                    cash[sleeve] += allocation
                    unfilled += 1
                    continue
                shares = allocation / (price * (1 + fee))
                holdings.append(Position(name, sleeve, i, exit_day, price, shares, allocation))

        marked, active = 0.0, []
        for pos in holdings:
            price = quote(i, pos.ticker, False)
            if price is None:
                raise ValueError(f"Missing held close for {pos.ticker} on {labels[i]}")
            if pos.exit == i:
                settle(pos, i, price)
            else:
                marked += pos.shares * price
                active.append(pos)
        holdings = active
        nav = sum(cash) + marked
        peak = max(peak, nav)
        drawdown = min(drawdown, nav / peak - 1)
        if not halted and nav <= peak * (1 - limit):
            halted, halt_date = True, labels[i]
        curve.append({"date": labels[i], "value": nav, "spy": float(benchmark[i])})

    pnl = [t["pnl"] for t in trades]
    gains, losses = sum(x for x in pnl if x > 0), -sum(x for x in pnl if x < 0)
    levels = np.array([item["value"] for item in curve])
    daily = levels[1:] / levels[:-1] - 1
    vol = daily.std(ddof=1) if len(daily) > 1 else 0
    metrics = {
        "total_return": float(levels[-1] / capital - 1),
        "sharpe": float(np.sqrt(252) * daily.mean() / vol) if vol > 1e-12 else 0.0,
        "drawdown": drawdown,
        "win_rate": sum(x > 0 for x in pnl) / len(pnl) if pnl else None,
        "trades": len(pnl),
        "profit_factor": gains / losses if losses else None,
        "spy_return": float(benchmark[-1] / capital - 1),
        "halted": halted,
        "halt_date": halt_date,
        "unfilled": unfilled,
        "skipped": skipped + len(orders.get(dates[-1], [])),
    }
    return {"metrics": metrics, "curve": curve, "trades": trades}
