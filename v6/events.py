"""Optional, point-in-time additions to the V4 growth and momentum score."""

import numpy as np
import pandas as pd

# Maximum rank adjustment and lifetime in New York calendar days.
RULES = {
    "earnings_surprise": (0.045, 45),
    "analyst_revision": (0.035, 21),
    "news_sentiment": (0.020, 5),
}
_TIMESTAMP = (
    r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?"
    r"(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)"
)


def _read(path):
    frame = pd.read_csv(path, dtype=str, keep_default_na=False)
    if (
        set(frame) != {"available_at", "ticker", "kind", "signal"}
        or frame.empty
        or not isinstance(frame.index, pd.RangeIndex)
    ):
        raise ValueError("Expected events with columns available_at,ticker,kind,signal")
    if not frame.ticker.str.fullmatch(r"[A-Z][A-Z0-9-]{0,10}").all():
        raise ValueError("Invalid event ticker")
    if not frame.kind.isin(RULES).all():
        raise ValueError("Unknown event kind")
    frame["signal"] = pd.to_numeric(frame.signal, errors="coerce")
    if not frame.signal.between(-1, 1).all():
        raise ValueError("Event signal must be finite and in [-1, 1]")

    if not frame.available_at.str.fullmatch(_TIMESTAMP).all():
        raise ValueError("Expected available_at with seconds and an explicit time zone")
    frame["available_at"] = pd.to_datetime(
        frame.available_at, format="ISO8601", utc=True, errors="coerce"
    )
    if frame.available_at.isna().any():
        raise ValueError("Invalid event available_at")

    # A vendor may send the same observation twice with different UTC offsets.
    frame = frame.drop_duplicates()
    if frame.duplicated(["ticker", "kind", "available_at"]).any():
        raise ValueError(
            "Conflicting signals at the same instant for one ticker and kind"
        )
    frame = frame.sort_values("available_at")
    frame["day"] = frame.available_at.dt.tz_convert("America/New_York").dt.tz_localize(
        None
    )
    return frame


def overlay(panel, path=None):
    """Return a bounded additive score and descriptive input coverage.

    The latest update for each ticker and kind replaces prior values.
    Coverage counts only observations active on eligible stock sessions.
    Never use full-history coverage to modify earlier decisions.
    """
    effect = np.zeros(panel.close.shape, dtype=float)
    covered = np.zeros(panel.close.shape, dtype=bool)
    by_kind = {kind: 0 for kind in RULES}
    events = 0
    if path is not None:
        frame = _read(path)
        events = len(frame)
        dates = panel.dates
        if dates.tz is not None:
            dates = dates.tz_convert("America/New_York").tz_localize(None)
        days = dates.to_numpy(dtype="datetime64[D]").astype(np.int64)
        columns = {ticker: i for i, ticker in enumerate(panel.names)}
        for (ticker, kind), batch in frame.groupby(["ticker", "kind"], sort=False):
            if ticker not in columns:
                continue
            j = columns[ticker]
            weight, ttl = RULES[kind]
            updates = batch.day.to_numpy(dtype="datetime64[D]").astype(np.int64)
            # The left insertion point excludes every update on the signal date.
            latest = np.searchsorted(updates, days, side="left") - 1
            rows = np.flatnonzero((latest >= 0) & panel.eligible[:, j])
            age = days[rows] - updates[latest[rows]]
            active = age <= ttl
            rows = rows[active]
            index = latest[rows]
            decay = (ttl + 1 - age[active]) / ttl
            effect[rows, j] += weight * batch.signal.to_numpy()[index] * decay
            covered[rows, j] = True
            by_kind[kind] += int(np.unique(index).size)

    stats = {
        "events": events,
        "matched_events": sum(by_kind.values()),
        "by_kind": by_kind,
        "tickers": int(covered.any(axis=0).sum()),
        "sessions": int(covered.any(axis=1).sum()),
        "covered_stock_days": int(covered.sum()),
        "eligible_stock_days": int(panel.eligible.sum()),
    }
    return np.clip(effect, -0.10, 0.10, out=effect), stats
