"""Matched stock and SPY forecasts made after the signal-day close."""

from dataclasses import dataclass

import numpy as np
import pandas as pd

from v3.model import fit_daily, net_label
from v4.signals import train
from v5.models import BPS, H, eligible

WINDOW = 1260


@dataclass(frozen=True)
class Forecast:
    """Per date and stock, net return, win probability, spread and P(beat SPY)."""

    net: np.ndarray
    win: np.ndarray
    excess: np.ndarray
    beat: np.ndarray


def _benchmark(panel, prices):
    spy = prices.loc[prices.ticker == "SPY", ["date", "open", "close"]]
    spy = spy.set_index("date").sort_index()
    quotes = spy.to_numpy(dtype=float)
    if (
        not spy.index.equals(panel.dates)
        or not np.isfinite(quotes).all()
        or (quotes <= 0).any()
    ):
        raise ValueError("Require one valid SPY open and close per panel session")
    return spy


def _spread(panel, spy):
    stock = net_label(panel.close, panel.opening, H, BPS)
    market = net_label(spy.close.to_numpy(), spy.open.to_numpy(), H, BPS)
    return stock - market[:, None]


def relative_labels(panel, prices):
    """Stock minus SPY after fees, both from the next open to close t + H."""
    return _spread(panel, _benchmark(panel, prices))


def _features(panel, spy):
    close = pd.DataFrame(panel.close, index=panel.dates)
    market = spy.close.pct_change(fill_method=None)
    relative = close.pct_change(fill_method=None).sub(market, axis=0)
    # Equity beta minus one. Floor the denominator when the benchmark is flat.
    variance = market.rolling(126).var().clip(lower=1e-8)
    beta = relative.rolling(126).cov(market).div(variance, axis=0)
    quarter = close.pct_change(63, fill_method=None).sub(
        spy.close.pct_change(63, fill_method=None), axis=0
    )
    # Scale a 25-point difference to one unit, similar to the V6 rank inputs.
    extra = np.stack([beta, 4 * quarter], axis=2).clip(-2, 2)
    return np.concatenate([panel.base, panel.accounts, extra], axis=2)


def forecast(panel, prices):
    """Keep V6's absolute forecast and fit a separate pair against SPY.

    The target date t enters the rolling equations only at the close of t + H.
    Missing outcomes exclude a training row, never today's investable stocks.
    """
    spy = _benchmark(panel, prices)
    net, win = train(panel, H, BPS, True)
    x = _features(panel, spy)
    spread = _spread(panel, spy)
    available = eligible(panel) & np.isfinite(x).all(axis=2)
    valid = available & np.isfinite(spread)
    targets = np.stack(
        [
            np.where(valid, spread.clip(-0.40, 0.40), 0.0),
            valid & (spread > 0),
        ],
        axis=2,
    )
    pred = fit_daily(x, targets, valid, lag=H, window=WINDOW)
    pred[~available] = np.nan

    # Shrink towards even odds with one holding period of neutral dates.
    # A broad market move can affect hundreds of stocks on the same day.
    dates = (
        pd.Series(valid.any(axis=1))
        .rolling(WINDOW, min_periods=1)
        .sum()
        .shift(H, fill_value=0)
        .to_numpy()[:, None]
    )
    beat = 0.5 + (pred[:, :, 1].clip(0, 1) - 0.5) * dates / (dates + H)
    return Forecast(net, win, pred[:, :, 0].clip(-0.40, 0.40), beat)
