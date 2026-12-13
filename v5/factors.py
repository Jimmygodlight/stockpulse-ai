"""Close-of-session liquidity, range and point-in-time financial changes."""

import numpy as np
import pandas as pd

FACTOR_FEATURES = [
    "relative_volume",
    "volume_confirmation",
    "intraday_range",
    "close_pressure",
    "growth_acceleration",
    "margin_change_yoy",
    "filing_recency",
]


def _report_changes(panel, known):
    """Compare fiscal periods, never a fixed shift of the trading calendar.

    V5 rejects timeline regressions. Within one period, the last observed
    snapshot contains the amendments available before the next period.
    """
    periods = panel.reports["period"].astype("datetime64[D]").astype(np.int64)
    growth, margin = (np.full(periods.shape, np.nan) for _ in range(2))
    for j in range(periods.shape[1]):
        dates = np.flatnonzero(known[:, j])
        ends = periods[dates, j]
        if (np.diff(ends) < 0).any():
            raise ValueError("Report periods must be nondecreasing")
        for field, lower, upper, output in (
            ("growth", 75, 110, growth),
            ("margin", 350, 380, margin),
        ):
            prior = np.searchsorted(ends, ends - lower, side="right") - 1
            ok = (prior >= 0) & (ends - ends[prior] <= upper)
            current = dates[ok]
            old = dates[prior[ok]]
            values = panel.reports[field]
            output[current, j] = values[current, j] - values[old, j]
    return growth, margin


def factor_features(panel, prices):
    """Return a float32 (date, stock, feature) cube in FACTOR_FEATURES order.

    Ranks are centered within the eligible cross section. Missing observations
    and flat cross sections map to zero, including absent high and low fields.
    """
    from v5.models import eligible

    days = panel.dates.to_numpy(dtype="datetime64[D]")[:, None]
    filed = panel.reports["filed"].astype("datetime64[D]")
    known = (filed < days) & (panel.reports["period"] <= filed)
    universe = eligible(panel) & known

    def centered(values):
        values = np.asarray(values)
        mask = universe & np.isfinite(values)
        rank = pd.DataFrame(np.where(mask, values, np.nan)).rank(axis=1).to_numpy()
        size = mask.sum(axis=1)[:, None].clip(min=1)
        return np.where(mask, (2 * rank - size - 1) / size, 0).astype("float32")

    def wide(field):
        matrix = prices.pivot(index="date", columns="ticker", values=field)
        return pd.DataFrame(
            matrix.reindex(index=panel.dates, columns=panel.names).to_numpy(dtype=float)
        )

    close = pd.DataFrame(panel.close)
    volume = wide("volume")
    reference = volume.shift(5).rolling(60).mean()
    relative = volume.rolling(5).mean() / reference.where(reference > 0)
    total = volume.rolling(20).sum()
    confirmation = (np.sign(close.diff()) * volume).rolling(20).sum() / total.where(
        total > 0
    )
    result = np.zeros((*panel.close.shape, len(FACTOR_FEATURES)), dtype="float32")
    result[:, :, 0] = centered(relative)
    result[:, :, 1] = centered(confirmation)
    if {"high", "low"}.issubset(prices.columns):
        high, low = wide("high"), wide("low")
        width = high - low
        result[:, :, 2] = centered((width / close).rolling(20).mean())
        # Close location within the day's range weighted by shares traded.
        location = ((2 * close - high - low) / width.where(width > 0)).mask(
            width == 0, 0
        )
        pressure = (volume * location).rolling(20).sum() / total.where(total > 0)
        result[:, :, 3] = centered(pressure)
    growth, margin = _report_changes(panel, known)
    result[:, :, 4] = centered(growth)
    result[:, :, 5] = centered(margin)
    result[:, :, 6] = centered((filed - days) / np.timedelta64(1, "D"))
    return result
