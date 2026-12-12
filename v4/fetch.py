"""Retrieve SEC Company Facts once per CIK with a shared rate limiter."""

import argparse
import gzip
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pandas as pd

LOCK = threading.Lock()
STOP = threading.Event()


def download(cik, destination, contact, refresh=False):
    name = f"CIK{cik:010d}.json"
    path = destination / (name + ".gz")
    if path.exists() and not refresh:
        return True
    if STOP.is_set():
        return False
    try:
        req = Request(
            "https://data.sec.gov/api/xbrl/companyfacts/" + name,
            headers={
                "User-Agent": "StockPulse equity research " + contact,
                "Accept-Encoding": "gzip",
            },
        )
        with LOCK:
            time.sleep(0.26)
            if STOP.is_set():
                return False
            response = urlopen(req, timeout=40)
        with response:
            data = response.read()
        if data[:2] == b"\x1f\x8b":
            data = gzip.decompress(data)
        if int(json.loads(data)["cik"]) != cik:
            raise ValueError("Unexpected issuer")
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(gzip.compress(data, compresslevel=2, mtime=0))
        tmp.replace(path)
        return True
    except (OSError, ValueError, KeyError) as exc:
        if isinstance(exc, HTTPError) and exc.code in (403, 429):
            STOP.set()
        print(name, exc, flush=True)
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("constituents", type=Path)
    parser.add_argument("--output", type=Path, default=Path("facts"))
    parser.add_argument("--contact", required=True, help="Public contact for SEC User-Agent")
    parser.add_argument(
        "--refresh", action="store_true", help="Update existing cached facts before a new run"
    )
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    ids = sorted(set(pd.read_csv(args.constituents).CIK.astype(int)))
    with ThreadPoolExecutor(max_workers=4) as pool:
        count = 0
        for i, ok in enumerate(
            pool.map(lambda c: download(c, args.output, args.contact, args.refresh), ids), 1
        ):
            count += ok
            if i % 25 == 0 or i == len(ids):
                print(f"{count} retrieved of {i} issuers processed", flush=True)
    if STOP.is_set():
        raise SystemExit("Stopped by provider. Check fair access before resuming.")
    if count != len(ids):
        raise SystemExit("Incomplete SEC download. Review errors before building features.")


if __name__ == "__main__":
    main()
