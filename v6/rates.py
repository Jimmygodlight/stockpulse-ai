"""Lagged US Treasury daily par yields, in percentage points.

Use the bundled CSV offline. To collect a separate, updated snapshot:
python -m v6.rates --end 2026-12-11 --output results/treasury-new.csv

The Treasury's annual public files can reflect later corrections. Lagging the
observation date prevents same-session lookahead but cannot recover old vintages.
"""

import argparse
from datetime import date, datetime
from io import BytesIO
from pathlib import Path
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

BUNDLED = Path(__file__).with_name("treasury.csv")
SOURCE = (
    "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/"
    "daily-treasury-rates.csv/{year}/all?type=daily_treasury_yield_curve"
    "&field_tdr_date_value={year}&page&_format=csv"
)
NY = ZoneInfo("America/New_York")
YIELDS = ["two_year", "ten_year"]
MAX_AGE = pd.Timedelta(7, unit="D")


def _validate(table, fmt):
    observed = pd.to_datetime(table["observed"], format=fmt, errors="coerce")
    if table.empty or observed.isna().any() or observed.duplicated().any():
        raise ValueError("Expected valid, unique Treasury observation dates")
    values = table[YIELDS].apply(pd.to_numeric, errors="coerce").astype(float)
    if not np.isfinite(values).all().all():
        raise ValueError("Expected finite two-year and ten-year Treasury yields")
    values.insert(0, "observed", observed.astype("datetime64[ns]"))
    return values.sort_values("observed").reset_index(drop=True)


def rates(dates: pd.DatetimeIndex, path: Path | None = None) -> pd.DataFrame:
    """Match the last strictly earlier NY date within seven calendar days."""
    days = pd.DatetimeIndex(dates)
    if days.tz is not None:
        days = days.tz_convert(NY).tz_localize(None)
    days = days.normalize().astype("datetime64[ns]")
    if days.hasnans or not days.is_unique or not days.is_monotonic_increasing:
        raise ValueError("Expected strictly increasing SPY sessions")
    snapshot = BUNDLED if path is None else Path(path)
    frame = pd.read_csv(snapshot, usecols=["observed", *YIELDS])
    result = pd.merge_asof(
        pd.DataFrame({"session": days}),
        _validate(frame, "%Y-%m-%d"),
        left_on="session",
        right_on="observed",
        direction="backward",
        allow_exact_matches=False,
        tolerance=MAX_AGE,
    ).drop(columns="session")
    result.index = dates
    # Exactly 50 basis points must qualify even after floating-point subtraction.
    result["tightening"] = result.two_year.diff(63).round(10).ge(0.50)
    return result


def collect(end: date, output: Path):
    """Fetch 2016 through end inclusive. Validate all years before creating output."""
    if not date(2016, 1, 1) <= end <= datetime.now(NY).date():
        raise ValueError("End must fall between 2016-01-01 and today in New York")
    if output.exists():
        raise FileExistsError(output)
    headers = {"User-Agent": "StockPulse-AI/1.0 (historical research)"}
    fields = {"Date": "observed", "2 Yr": "two_year", "10 Yr": "ten_year"}
    years = []
    for year in range(2016, end.year + 1):
        request = Request(SOURCE.format(year=year), headers=headers)
        with urlopen(request, timeout=30) as response:
            data = pd.read_csv(BytesIO(response.read()), usecols=list(fields))
        frame = _validate(data.rename(columns=fields), "%m/%d/%Y")
        if not frame.observed.dt.year.eq(year).all():
            raise ValueError(f"Unexpected Treasury dates in {year} file")
        years.append(frame)
    frame = pd.concat(years, ignore_index=True)
    frame = frame.loc[frame.observed <= pd.Timestamp(end)]
    if frame.empty or frame.observed.iloc[-1] < pd.Timestamp(end) - MAX_AGE:
        raise ValueError("No recent Treasury observations at requested cutoff")
    output.parent.mkdir(parents=True, exist_ok=True)
    frame.to_csv(output, index=False, mode="x", float_format="%.2f")
    print(f"Saved {len(frame):,} Treasury observations to {output}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--end", required=True, type=date.fromisoformat)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    try:
        collect(args.end, args.output)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
