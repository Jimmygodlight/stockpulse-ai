"""Optional adjusted ETF closes and stock-specific cross-asset momentum."""

import os
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import pandas as pd

from download_history import download

TICKERS = ("QQQ", "IWM", "TLT", "GLD")
CONTEXT_FEATURES = [f"{ticker.lower()}_relative_momentum" for ticker in TICKERS] + [
    "defensive_rotation_trend"
]


def _aligned(frame, dates, tickers):
    """Select exact dates. Never fill holes with stale or future ETF prices."""
    frame = frame.loc[frame.ticker.isin(tickers), ["ticker", "date", "close"]].copy()
    frame["date"] = pd.to_datetime(frame.date, format="%Y-%m-%d", errors="raise")
    frame = frame.loc[frame.date.isin(dates)]
    if frame.duplicated(["date", "ticker"]).any():
        raise ValueError("Duplicate ETF ticker and session")
    frame["close"] = pd.to_numeric(frame.close, errors="coerce")
    quotes = frame.pivot(index="date", columns="ticker", values="close").reindex(
        index=dates, columns=list(tickers)
    )
    bad = ~np.isfinite(quotes) | (quotes <= 0)
    if bad.any().any():
        i, j = np.argwhere(bad.to_numpy())[0]
        raise ValueError(
            f"Missing or invalid {tickers[j]} close on {dates[i].date()}. "
            "Provide positive adjusted closes for every SPY session."
        )
    return quotes


def _trend(log_relative):
    # Approximate quarterly move in units of trailing volatility. Bound extreme moves.
    sigma = log_relative.diff().rolling(126).std().clip(lower=0.001)
    return np.tanh(log_relative.diff(63) / (sigma * np.sqrt(63))).fillna(0)


def context_features(panel, prices, path):
    """Use only data through the signal close. No raw closes enter the model.

    Each stock's relative exposure is the 126-session correlation between its
    daily return over SPY and that ETF's daily return over SPY, in log units.
    Multiply exposures by ETF relative trends. The final interaction measures
    stock momentum during equity leadership over a bond/gold basket.
    """
    frame = pd.read_csv(
        path, usecols=["ticker", "date", "close"], keep_default_na=False
    )
    quotes = _aligned(frame, panel.dates, TICKERS)
    spy = np.log(_aligned(prices, panel.dates, ("SPY",))["SPY"])
    relative = np.log(quotes).sub(spy, axis=0)
    stocks = (
        np.log(pd.DataFrame(panel.close, index=panel.dates)).sub(spy, axis=0).diff()
    )
    result = np.empty((*panel.close.shape, len(CONTEXT_FEATURES)), dtype=np.float32)
    trend = _trend(relative)
    for j, ticker in enumerate(TICKERS):
        returns = relative[ticker].diff()
        exposure = stocks.rolling(126).corr(returns)
        exposure = exposure.where(np.isfinite(exposure), 0).clip(-1, 1)
        result[:, :, j] = exposure.to_numpy() * trend[ticker].to_numpy()[:, None]
    leadership = _trend(-(relative["TLT"] + relative["GLD"]) / 2)
    result[:, :, -1] = panel.factors["price"] * leadership.to_numpy()[:, None]
    return result


def collect_context(output: Path, start: date, end: date):
    """Download [start, end) to a new CSV. Publish only after all requests succeed."""
    output = Path(output)
    if start >= end:
        raise ValueError("Context start must precede exclusive end")
    if output.exists():
        raise FileExistsError(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as scratch:
        staged = Path(scratch) / "etfs.csv"
        quotes = pd.concat(
            [download(name, start, end) for name in TICKERS], ignore_index=True
        )
        quotes.to_csv(staged, index=False)
        os.link(staged, output)
    return output
