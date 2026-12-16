"""Reject incomplete new price panels before ranking paper candidates."""

import numpy as np
import pandas as pd

from .journal import SESSION
from .membership import membership_mask


def check_coverage(prices, lock, historical=None, *, expected_equities=None):
    """Check validated prices from the locked close through the latest session."""
    asof = pd.Timestamp(lock["asof"])
    recent = prices.loc[prices.date >= asof, ["date", "ticker", "volume"]]
    spy = recent.loc[recent.ticker.eq("SPY")].sort_values("date")
    days = pd.date_range(asof, prices.date.max(), freq=SESSION)
    if (
        len(days) < 2
        or days[0] != asof
        or not pd.DatetimeIndex(spy.date).as_unit("ns").equals(days.as_unit("ns"))
    ):
        raise ValueError(f"Missing or unexpected SPY sessions since {asof.date()}")
    days = days[1:]
    stale = spy.loc[(spy.date > asof) & ~(spy.volume > 0)]
    if not stale.empty:
        raise ValueError(f"No positive volume for SPY on {stale.date.iloc[0].date()}")

    # Look at the whole symbol list so even a stock stale since the lock is checked.
    meta = prices.drop_duplicates("ticker").set_index("ticker").drop("SPY")
    names = meta.index
    if historical is None:
        if expected_equities is not None and len(names) < expected_equities:
            raise ValueError(
                f"Expected at least {expected_equities} equities, got {len(names)}"
            )
        added = pd.to_datetime(meta.added).to_numpy()
        active = days.to_numpy()[:, None] >= added
    else:
        active = membership_mask(days, names, historical)

    volume = recent.pivot(index="date", columns="ticker", values="volume")
    quoted = volume.reindex(index=days, columns=names).gt(0).to_numpy()
    missing = np.argwhere(active & ~quoted)
    if len(missing):
        i, j = missing[0]
        raise ValueError(
            f"Missing positive-volume quote for {names[j]} on {days[i].date()} "
            f"({len(missing)} incomplete stock sessions). Refresh before recording."
        )
