"""Read the V4 daily bar and financial snapshot exports for V5."""

import numpy as np
import pandas as pd

from v4.signals import prepare

RATIOS = ("roa", "growth", "margin", "leverage")


def _read(path, required, *, missing=None):
    # 'NA' is a valid ticker. Only blank financial ratios represent missing data.
    frame = pd.read_csv(
        path,
        keep_default_na=False,
        dtype={"ticker": str, "sector": str},
        na_values=missing,
    )
    absent = sorted(set(required) - set(frame))
    if absent:
        raise ValueError(f"{path} is missing columns {', '.join(absent)}")
    if (
        frame.empty
        or not pd.Series(frame.ticker.unique())
        .str.fullmatch(r"[A-Z][A-Z0-9-]{0,10}")
        .all()
    ):
        raise ValueError(f"Empty data or invalid ticker in {path}")
    return frame


def _days(values, field):
    dates = pd.to_datetime(values, format="%Y-%m-%d", errors="coerce")
    if dates.isna().any():
        raise ValueError(f"Expected a valid YYYY-MM-DD date in {field}")
    return dates


def _outside_range(frame):
    return (frame.high < np.maximum(frame.open, frame.close)) | (
        frame.low > np.minimum(frame.open, frame.close)
    )


def _verify_ohlc(frame, path):
    """Recheck suspect bars from the source decimals before rejecting them.

    The fast CSV converter can reverse adjacent floats. Match the cache's
    round-trip converter for those bars only. Leave all other model inputs
    unchanged and never widen a bad range or drop a bar.
    """
    suspect = _outside_range(frame)
    if not suspect.any():
        return
    if hasattr(path, "seek"):
        path.seek(0)
    fields = ["open", "high", "low", "close"]
    # Read in chunks to keep peak memory bounded on full-universe exports.
    with pd.read_csv(
        path,
        usecols=fields,
        keep_default_na=False,
        float_precision="round_trip",
        dtype={field: float for field in fields},
        chunksize=65536,
    ) as reader:
        for part in reader:
            rows = part.index[suspect.iloc[part.index].to_numpy()]
            if rows.empty:
                continue
            exact = part.loc[rows, fields]
            valid = (np.isfinite(exact) & (exact > 0)).all(axis=1) & ~_outside_range(
                exact
            )
            if not valid.all():
                i = valid[~valid].index[0]
                values = ", ".join(f"{key}={exact.at[i, key]!s}" for key in fields)
                raise ValueError(
                    f"Invalid OHLC range for {frame.at[i, 'ticker']} on "
                    f"{frame.at[i, 'date']:%Y-%m-%d} ({values})"
                )
            frame.loc[rows, fields] = exact
    if _outside_range(frame).any():
        raise ValueError("Price file changed during OHLC validation")


def _prices(path):
    frame = _read(
        path, ("ticker", "date", "open", "close", "volume", "sector", "added")
    )
    frame["date"] = _days(frame.date, "date")
    if ("high" in frame) != ("low" in frame):
        raise ValueError("Supply both high and low when including OHLC ranges")
    for field in ("open", "close", "high", "low", "volume"):
        if field not in frame:
            continue
        values = pd.to_numeric(frame[field], errors="coerce").astype(float, copy=False)
        if not np.isfinite(values).all():
            raise ValueError(f"Missing or non-finite {field}")
        if field == "volume":
            if (values < 0).any() or (values % 1 != 0).any():
                raise ValueError("Expected non-negative whole volume")
        elif (values <= 0).any():
            raise ValueError(f"Non-positive {field}")
        frame[field] = values
    if "high" in frame:
        _verify_ohlc(frame, path)

    # V4 takes metadata from the first row for each ticker. Do not let row
    # order retroactively change a stock's membership or sector.
    meta = frame[["ticker", "sector", "added"]].drop_duplicates()
    meta = meta.loc[meta.ticker != "SPY"]
    if (
        meta.empty
        or meta.ticker.duplicated().any()
        or meta.sector.str.strip().eq("").any()
    ):
        raise ValueError("Require one sector and one added date per equity")
    _days(meta.added, "added")
    return frame


def _filings(path):
    frame = _read(
        path,
        ("ticker", "filed", "period", *RATIOS),
        missing={k: [""] for k in RATIOS},
    )
    for field in ("period", "filed"):
        frame[field] = _days(frame[field], field)
    if (frame.period > frame.filed).any() or frame.duplicated(
        ["ticker", "filed"]
    ).any():
        raise ValueError("Invalid filing timeline or ambiguous same-day snapshots")
    for field in RATIOS:
        values = pd.to_numeric(frame[field], errors="coerce")
        if (~np.isfinite(values) & frame[field].notna()).any():
            raise ValueError(f"Non-numeric or non-finite {field}")
        frame[field] = values
    # Retain dated amendments to the latest period. A later filing for an
    # older quarter cannot replace a more recent financial period. cummax
    # uses the prefix only, so future revisions cannot change past features.
    frame = frame.sort_values("filed")
    latest = frame.groupby("ticker").period.cummax()
    return frame.loc[frame.period == latest]


def read_panel(prices_path, filings_path):
    """Validate daily CSVs, then join filings strictly before each signal."""
    prices = _prices(prices_path)
    panel = prepare(prices, _filings(filings_path))
    if not (panel.eligible & np.isfinite(panel.reports["roa"])).any():
        raise ValueError("No eligible stocks with matching, timely ROA filings")
    return prices, panel
