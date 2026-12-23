"""Refresh the pinned V6 reference universe between the close and next open.

roster.csv preserves the research snapshot's S&P metadata and first price
dates. Historical membership is not reconstructed here. A cache is optional.
The compressed starting ratios are the V6.1 SEC snapshot, not raw filings.
"""

import gzip
import os
import re
from datetime import date, datetime, time, timedelta
from http.client import IncompleteRead
from pathlib import Path
from tempfile import TemporaryDirectory
from time import sleep
from urllib.error import HTTPError

import numpy as np
import pandas as pd

from download_history import COLUMNS, NY, download
from v4 import fetch, fundamentals
from v5.data import _filings
from v61.journal import SESSION, _capture

START = "2010-01-04"
SEED = Path(__file__).with_name("filings.csv.gz")
OHLC = ["open", "high", "low", "close"]


def _roster(path):
    rows = pd.read_csv(path, keep_default_na=False, dtype=str)
    fields = ["Symbol", "GICS Sector", "Date added", "First session"]
    if (
        len(rows) != 502
        or not set(fields + ["CIK", "Security"]) <= set(rows)
        or not rows.Symbol.is_unique
        or not rows.Symbol.str.fullmatch("[A-Z][A-Z0-9-]{0,10}").all()
        or rows.Symbol.isin(["SPY", "HUBB"]).any()
        or not rows.CIK.str.fullmatch("[0-9]{1,10}").all()
        or rows["GICS Sector"].str.strip().eq("").any()
    ):
        raise ValueError("Supply the pinned 502-equity V8 roster.")
    for field in ("Date added", "First session"):
        pd.to_datetime(rows[field], format="%Y-%m-%d", errors="raise")
    names = {"SPY": ("Benchmark", "", START)}
    for name, sector, added, first in rows[fields].itertuples(index=False):
        names[name] = (sector, added, first)
    return names


def _close(now):
    local = now.astimezone(NY)
    day = pd.Timestamp(local.date())
    if not SESSION.is_on_offset(day) or local.time() < time(16, 15):
        day -= SESSION
    # No incomplete session, and no launch after the next order window opens.
    _capture(day, now)
    return day.date()


def _sessions(last):
    # Hurricane Sandy and the Bush memorial predate the forward-tracking calendar.
    closures = pd.to_datetime(["2012-10-29", "2012-10-30", "2018-12-05"])
    return (
        pd.date_range(START, last, freq=SESSION)
        .difference(closures)
        .strftime("%Y-%m-%d")
    )


def _fetch(ticker, start, end):
    """Retry one brief outage. Do not retry rate limits or invalid prices."""
    sleep(0.20)
    try:
        return download(ticker, start, end)
    except HTTPError as exc:
        if exc.code not in (500, 502, 503, 504) or exc.headers.get("Retry-After"):
            raise
    except (TimeoutError, ConnectionError, IncompleteRead):
        pass
    sleep(3)
    return download(ticker, start, end)


def _request(ticker, sessions):
    start = date.fromisoformat(sessions[0])
    end = date.fromisoformat(sessions[-1]) + timedelta(days=1)
    # Yahoo can return a successful response with incomplete daily bars.
    # Retry only a strictly ordered subset of the expected sessions; invalid,
    # duplicate or unexpected data must still fail immediately.
    for delay in (5, 25, None):
        try:
            bars = _fetch(ticker, start, end)[COLUMNS].copy()
        except HTTPError as exc:
            raise RuntimeError(
                f"{ticker} HTTP {exc.code}. Refresh stopped. Check provider access before retrying."
            ) from exc
        except (
            OSError,
            IncompleteRead,
            IndexError,
            KeyError,
            ValueError,
            TypeError,
        ) as exc:
            raise RuntimeError(f"Price download failed for {ticker} ({exc})") from exc
        bars["date"] = bars.date.astype(str)
        observed = pd.Index(bars.date)
        if bars.ticker.eq(ticker).all():
            if observed.equals(sessions):
                return bars
            if (
                len(observed) < len(sessions)
                and observed.is_unique
                and observed.equals(sessions[sessions.isin(observed)])
            ):
                missing = sessions.difference(observed)
                detail = ", ".join(missing[:5])
                if len(missing) > 5:
                    detail += ", ..."
                if delay is not None:
                    print(
                        f"{ticker} missing {len(missing)} expected bars ({detail}); "
                        f"retrying in {delay}s",
                        flush=True,
                    )
                    sleep(delay)
                    continue
                raise ValueError(
                    f"{ticker} missing {len(missing)} expected bars ({detail}) "
                    f"through {sessions[-1]} after retries"
                )
        raise ValueError(
            f"{ticker} missing, duplicate or unexpected bars through {sessions[-1]}"
        )


def _update(ticker, sessions, previous):
    """Replace overlap and refetch the whole series on repricing or split volume.

    Also reload monthly to pick up revisions outside the seven-session overlap.
    Never extrapolate an adjustment factor across a corporate action.
    """
    if previous is not None:
        n = len(previous)
        if not pd.Index(previous.date).equals(sessions[:n]):
            raise ValueError(
                f"Inconsistent {ticker} price cache. Use a fresh snapshot directory."
            )
        if n > 7 and previous.date.iloc[-1][:7] == sessions[-1][:7]:
            recent = _request(ticker, sessions[n - 7 :])
            old = previous.iloc[-7:]
            if np.allclose(
                old[OHLC], recent[OHLC].iloc[:7], rtol=1e-6, atol=0
            ) and np.array_equal(old.volume, recent.volume.iloc[:7]):
                return pd.concat([previous.iloc[:-7], recent], ignore_index=True)
    return _request(ticker, sessions)


def _prices(previous, output, names, close):
    cache = {}
    if previous.exists():
        data = pd.read_csv(
            previous,
            usecols=COLUMNS,
            keep_default_na=False,
            float_precision="round_trip",
        )
        cache = {
            ticker: rows for ticker, rows in data[COLUMNS].groupby("ticker", sort=False)
        }
    days = _sessions(close)
    with output.open("w", newline="") as stream:
        for i, (ticker, (sector, added, first)) in enumerate(names.items()):
            if first not in days:
                raise ValueError(f"Invalid price start for {ticker}")
            bars = _update(ticker, days[days.get_loc(first) :], cache.get(ticker))
            if (
                not np.isfinite(bars[OHLC + ["volume"]]).all().all()
                or (bars[OHLC] <= 0).any().any()
                or (bars.high < np.maximum(bars.open, bars.close)).any()
                or (bars.low > np.minimum(bars.open, bars.close)).any()
                or (bars.volume < 0).any()
                or (bars.volume % 1 != 0).any()
                or (bars.volume[bars.date > "2026-12-11"] == 0).any()
            ):
                raise ValueError(f"Invalid OHLC range or volume for {ticker}")
            bars["sector"] = sector
            bars["added"] = added
            bars.to_csv(stream, index=False, header=i == 0)
            if i % 50 == 0:
                print(
                    f"Verified {i + 1}/{len(names)} price histories through {close}",
                    flush=True,
                )


def _reports(roster, previous, stage, contact):
    output = stage / "filings.csv"
    if contact:
        folder = stage / "facts"
        folder.mkdir()
        ids = sorted(set(pd.read_csv(roster).CIK.astype(int)))
        for i, cik in enumerate(ids, 1):
            if not fetch.download(cik, folder, contact):
                raise RuntimeError(
                    f"SEC refresh incomplete at CIK {cik}. Check fair access before retrying."
                )
            if i % 50 == 0:
                print(f"Retrieved {i}/{len(ids)} SEC issuers", flush=True)
        fundamentals.build(roster, folder).to_csv(output, index=False)
    else:
        output.write_bytes(
            previous.read_bytes()
            if previous.exists()
            else gzip.decompress(SEED.read_bytes())
        )
        print("SEC_USER_AGENT unset. Retaining previously filed ratios.", flush=True)

    reports = _filings(output)
    if contact:
        baseline = _filings(previous if previous.exists() else SEED)
        symbols = pd.Index(pd.read_csv(roster, keep_default_na=False).Symbol)
        prior = baseline.groupby("ticker").filed.max().reindex(symbols)
        latest = reports.groupby("ticker").filed.max().reindex(symbols)
        if (latest.isna() | (latest < prior)).any():
            raise ValueError("Missing or regressed SEC issuer history.")
    print(f"Latest SEC filing date {reports.filed.max().date()}", flush=True)


def refresh(snapshot: Path, roster: Path) -> None:
    """Update the two CSVs only after validating all prices and SEC inputs."""
    close = _close(datetime.now(NY))
    contact = os.environ.get("SEC_USER_AGENT", "").strip()
    if contact and (
        not contact.isascii()
        or not contact.isprintable()
        or not re.search(r"\S+@\S+\.\S+", contact)
    ):
        raise ValueError(
            "SEC_USER_AGENT must include a contact email on one ASCII line."
        )
    names = _roster(roster)
    snapshot.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=snapshot) as tmp:
        stage = Path(tmp)
        _prices(snapshot / "us.csv", stage / "us.csv", names, close)
        _reports(roster, snapshot / "filings.csv", stage, contact)
        _capture(pd.Timestamp(close), None)
        for name in ("filings.csv", "us.csv"):
            (stage / name).replace(snapshot / name)
