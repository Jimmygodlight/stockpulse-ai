"""Former members must be added without changing the original snapshot."""

import gzip
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pandas as pd

from tests.test_v61_earnings import pair


def write_facts(folder, cik):
    gaap = {
        "EarningsPerShareDiluted": {"units": {"USD/shares": pair(2, 1)}},
        "Revenues": {"units": {"USD": pair(100, 90)}},
    }
    payload = {"cik": cik, "facts": {"us-gaap": gaap}}
    (folder / f"CIK{cik:010d}.json.gz").write_bytes(
        gzip.compress(json.dumps(payload).encode())
    )


class RestoreTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name)
        self.out = self.src / "result"
        self.cache = self.src / "cache"
        self.cache.mkdir()
        self.members = self.src / "members.csv"
        self.members.write_text("Symbol,CIK\nAAP,10\n")
        self.former = self.src / "former.csv"
        self.former.write_text(
            "Symbol,CIK,GICS Sector\nAAP,10,Discretionary\nAAL,20,Industrials\n"
        )
        self.original = self.src / "us.csv"
        self.original.write_text(
            "date,ticker,open,high,low,close,volume,sector,added\n"
            "2024-05-01,SPY,50,55,50,55,100,Benchmark,\n"
            "2024-05-02,SPY,55,58,55,58,200,Benchmark,\n"
            "2024-05-01,AAP,10,12,10,12,20,Discretionary,2015-07-09\n"
            "2024-05-02,AAP,12,15,12,15,20,Discretionary,2015-07-09"  # missing final newline
        )
        self.filings = self.src / "filings.csv"
        self.filings.write_text(
            "ticker,filed,period,roa,growth,margin,leverage\n"
            "AAP,2024-05-01,2024-03-31,0.01,0.20,0.1,0.02\n"
        )
        self.bars = self.cache / "AAL_2024-01-01_2024-05-03.csv"
        self.bars.write_text(
            "date,ticker,open,high,low,close,volume\n"
            "2024-05-01,AAL,7,8,7,8,10\n"
            "2024-05-02,AAL,8,9,8,9,12\n"
        )
        write_facts(self.src, 10)
        write_facts(self.cache, 20)

    def run_offline(self):
        from v61.restore import restore

        with patch(
            "urllib.request.OpenerDirector.open", side_effect=AssertionError("network")
        ):
            return restore(
                self.src,
                self.out,
                self.cache,
                self.src,
                self.members,
                offline=True,
                former=self.former,
            )

    def test_extension_preserves_original_and_joins_only_former_issuers(self):
        original, filings = self.original.read_bytes(), self.filings.read_bytes()
        self.run_offline()
        self.assertEqual(original, self.original.read_bytes())
        self.assertEqual(filings, self.filings.read_bytes())
        self.assertTrue((self.out / "us.csv").read_bytes().startswith(original))
        self.assertTrue((self.out / "filings.csv").read_bytes().startswith(filings))
        table = pd.read_csv(self.out / "us.csv")
        self.assertEqual(
            table.ticker.tolist(), ["SPY", "SPY", "AAP", "AAP", "AAL", "AAL"]
        )
        self.assertEqual(table.added.iloc[-1], "2015-03-23")
        self.assertEqual(table.sector.iloc[-1], "Industrials")
        for name in ["filings.csv", "earnings.csv"]:
            data = pd.read_csv(self.out / name)
            self.assertCountEqual(data.ticker, ["AAP", "AAL"])
        manifest = json.loads((self.out / "restored.json").read_text())
        self.assertEqual(manifest["restored"], ["AAL"])
        self.assertTrue(manifest["requires_historical"])
        with self.assertRaises(FileExistsError):
            self.run_offline()

    def test_no_bars_without_last_session(self):
        self.bars.write_text(self.bars.read_text().split("2024-05-02")[0])
        with self.assertRaisesRegex(ValueError, "AAL"):
            self.run_offline()
        self.assertFalse(self.out.exists())

    def test_uncached_fact_cannot_trigger_download_in_offline_mode(self):
        (self.cache / "CIK0000000020.json.gz").rename(self.cache / "other.gz")
        with self.assertRaises(FileNotFoundError):
            self.run_offline()
        self.assertFalse(self.out.exists())

    def test_quotes_starting_after_index_exit_do_not_count_as_recovery(self):
        with self.original.open("a") as source:
            source.write("\n2024-10-01,SPY,60,64,60,62,100,Benchmark,\n")
        (self.cache / "AAL_2024-01-01_2024-10-02.csv").write_text(
            "date,ticker,open,high,low,close,volume\n2024-10-01,AAL,5,7,5,7,33\n"
        )
        with self.assertRaisesRegex(ValueError, "AAL"):
            self.run_offline()
        self.assertFalse(self.out.exists())

    def test_future_amendments_remain_outside_snapshot(self):
        path = self.cache / "CIK0000000020.json.gz"
        facts = json.loads(gzip.decompress(path.read_bytes()))
        for series in facts["facts"]["us-gaap"].values():
            rows = next(iter(series["units"].values()))
            rows.extend(pair(30, 10, filed="2024-06-01", accn="amend", form="10-Q/A"))
        path.write_bytes(gzip.compress(json.dumps(facts).encode()))
        self.run_offline()
        for name in ["filings.csv", "earnings.csv"]:
            self.assertEqual(pd.read_csv(self.out / name).filed.max(), "2024-05-01")

    def test_invalid_member_cik_is_diagnosed(self):
        self.members.write_text("Symbol,CIK\nAAP,N/A\n")
        with self.assertRaisesRegex(ValueError, "CIK"):
            self.run_offline()
        self.assertFalse(self.out.exists())

    def test_no_overwrite_of_ticker_with_another_cik(self):
        write_facts(self.src, 11)
        self.members.write_text("Symbol,CIK\nAAP,11\n")
        with self.assertRaisesRegex(ValueError, "CIK"):
            self.run_offline()
        self.assertFalse(self.out.exists())
