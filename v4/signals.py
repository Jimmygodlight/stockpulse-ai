"""Cross-sectional ranking. Data for a session is available after its close."""

from dataclasses import dataclass

import numpy as np
import pandas as pd

from v3.model import fit_daily, net_label

HORIZONS = (10, 20, 40)
MODELS = {
    "price": "Price only",
    "growth": "Growth + momentum",
    "quality": "Quality + momentum",
    "learned": "Learned blend",
}


@dataclass
class Panel:
    dates: pd.DatetimeIndex
    names: np.ndarray
    sector: np.ndarray
    close: np.ndarray
    opening: np.ndarray
    base: np.ndarray
    accounts: np.ndarray
    factors: dict
    eligible: np.ndarray
    size: np.ndarray
    reports: dict


def asof_reports(filings, dates, names):
    """Use the most recent complete snapshot strictly before the signal date."""
    frame = filings.copy()
    for field in ("filed", "period"):
        frame[field] = pd.to_datetime(frame[field])
    if frame.duplicated(["filed", "ticker"]).any() or (frame.period > frame.filed).any():
        raise ValueError("Invalid filing timeline")
    frame = frame.sort_values("filed")
    index = pd.DataFrame({"date": dates})
    cols = ["filed", "period", "roa", "growth", "margin", "leverage"]
    grouped = {ticker: group for ticker, group in frame.groupby("ticker")}
    result = {k: [] for k in cols}
    for name in names:
        row = pd.merge_asof(
            index,
            grouped.get(name, frame.iloc[:0]),
            left_on="date",
            right_on="filed",
            direction="backward",
            allow_exact_matches=False,
            tolerance=pd.Timedelta(185, unit="D"),
        )
        stale = (row.date - row.period).dt.days > 270
        for k in cols:
            result[k].append(row[k].mask(stale).to_numpy())
    return {k: np.column_stack(values) for k, values in result.items()}


def prepare(prices, filings, *, members=None):
    if (
        prices.duplicated(["date", "ticker"]).any()
        or not (prices[["open", "close"]] > 0).all().all()
    ):
        raise ValueError("Duplicate dates or invalid prices")
    spy = prices[prices.ticker == "SPY"].set_index("date").sort_index().close
    days = spy.index
    if not prices.date.isin(days).all() or len(days) < 500:
        raise ValueError("Check SPY calendar and price history")
    symbols = np.array(sorted(set(prices.ticker) - {"SPY"}))
    meta = prices.groupby("ticker")[["sector", "added"]].first().reindex(symbols)
    added = pd.to_datetime(meta.added, errors="raise").to_numpy()

    def wide(field):
        return prices.pivot(index="date", columns="ticker", values=field).reindex(
            index=days, columns=symbols
        )

    c, o, v = wide("close"), wide("open"), wide("volume")
    r = c.pct_change(fill_method=None)
    risk = r.rolling(63).std().clip(lower=0.004)
    # A historical universe must apply before all cross-sectional ranks and fits.
    if members is None:
        members = days.to_numpy()[:, None] >= added[None, :]
    elif members.shape != c.shape or members.dtype != bool:
        raise ValueError("Expected a boolean membership mask aligned with sessions and tickers")
    valid = members & (c.rolling(253).count() == 253) & (v > 0)
    valid &= v.rolling(20).min() > 0
    reports = asof_reports(filings, days, symbols)

    def rank(series):
        f = pd.DataFrame(series, index=days, columns=symbols).where(valid)
        return (f.rank(axis=1, pct=True) * 2 - 1).fillna(0.0).to_numpy()

    mom12 = rank((c.shift(21) / c.shift(252) - 1) / r.rolling(126).std())
    mom6 = rank((c.shift(5) / c.shift(126) - 1) / risk)
    close_high = rank(c / c.rolling(252).max())
    reversal = rank(c / c.shift(5) - 1)
    volatility = rank(risk)
    trend = 0.50 * mom12 + 0.35 * mom6 + 0.15 * close_high
    growth, profit, margin, leverage = [
        rank(reports[k]) for k in ("growth", "roa", "margin", "leverage")
    ]
    quality = 0.5 * profit + 0.25 * margin - 0.25 * leverage
    # Missing fundamentals are neutral in the feature matrix. Filters below
    # require observations for the metrics that define each portfolio.
    factors = {
        "price": trend,
        "growth": 0.60 * trend + 0.30 * growth + 0.10 * quality,
        "quality": 0.45 * trend + 0.40 * quality + 0.15 * growth,
    }
    stress = spy.pct_change().rolling(21).std().clip(upper=0.05) * 50
    market = (spy / spy.rolling(200).mean() - 1).clip(-0.25, 0.25) * 4

    def broad(s):
        return np.broadcast_to(s.to_numpy()[:, None], c.shape)

    base = np.stack(
        [
            np.ones(c.shape),
            mom12,
            mom6,
            close_high,
            reversal,
            volatility,
            broad(stress),
            broad(market),
            broad(market) * volatility,
            broad(stress) * reversal,
        ],
        axis=-1,
    )
    accounts = np.stack(
        [growth, profit, margin, leverage, growth * trend, quality * trend], axis=-1
    )
    # Maximum one third of the daily sleeve per stock; no leverage.
    size = (0.30 / (np.sqrt(252) * risk)).clip(upper=1).mul(
        np.where(spy >= spy.rolling(200).mean(), 1.0, 0.5), axis=0
    ) / 3
    return Panel(
        days,
        symbols,
        meta.sector.to_numpy(),
        c.to_numpy(),
        o.to_numpy(),
        base,
        accounts,
        factors,
        valid.to_numpy(),
        size.to_numpy(),
        reports,
    )


def train(panel, h, bps, financials):
    # Rolling ridge coefficients on matured same-horizon labels only.
    y = net_label(panel.close, panel.opening, h, bps)
    x = panel.base
    if financials:
        x = np.concatenate((x, panel.accounts), axis=2)
    valid = panel.eligible & np.isfinite(y) & np.isfinite(x).all(axis=2)
    outcomes = np.stack([np.where(valid, np.clip(y, -0.4, 0.4), 0.0), valid & (y > 0)], axis=-1)
    est = fit_daily(x, outcomes, valid, lag=h, window=1260)
    return est[:, :, 0], np.clip(est[:, :, 1], 0, 1)


def orders(panel, h, model, estimate, start):
    ret, prob = estimate
    if model == "learned":
        score = pd.DataFrame(ret).where(panel.eligible).rank(axis=1, pct=True).to_numpy() * 2 - 1
    else:
        score = panel.factors[model]
    valid = panel.eligible & np.isfinite(score) & (ret > 0) & (prob >= 0.5)
    if model != "price":
        valid &= np.isfinite(panel.reports["roa"])
    if model == "growth":
        valid &= np.isfinite(panel.reports["growth"])
    order = np.argsort(np.where(valid, -score, np.inf), axis=1, kind="stable")
    # Spread repeated picks across issuers and sectors. This depends only on
    # previous signals, never on whether a holding eventually earned a profit.
    last = np.full(len(panel.names), -h)
    rows = []
    for i in range(panel.dates.searchsorted(start), len(panel.dates)):
        sectors = set()
        for j in order[i]:
            if not valid[i, j]:
                break
            if i - last[j] < max(1, h // 4) or panel.sector[j] in sectors:
                continue
            last[j] = i
            sectors.add(panel.sector[j])
            rows.append((panel.dates[i], panel.names[j], panel.size[i, j], prob[i, j], score[i, j]))
            if len(sectors) == 3:
                break
    return pd.DataFrame(rows, columns=["date", "ticker", "weight", "probability", "score"])
