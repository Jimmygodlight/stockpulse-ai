"""Synthetic SEC reports. Dates and values are illustrative."""

import gzip
import json
import unittest
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory

from v4.fundamentals import build, snapshots


def fact(value, start="2024-01-01", end="2024-06-30", filed="2024-08-01", form="10-Q"):
    row = {"val": value, "end": end, "filed": filed, "form": form}
    if start:
        row["start"] = start
    return row


def report():
    prior = fact(100, "2023-01-01", "2023-06-30")
    facts = {
        "Assets": [fact(1000, None)],
        "Liabilities": [fact(700, None)],
        "Revenues": [fact(60, "2024-04-01"), fact(120), prior],
        "RevenueFromContractWithCustomerExcludingAssessedTax": [fact(5)],
        "NetIncomeLoss": [fact(12), fact(9, "2024-04-01")],
    }
    return {"cik": 100, "facts": {"us-gaap": {k: {"units": {"USD": v}} for k, v in facts.items()}}}


class FilingTests(unittest.TestCase):
    def test_longest_matched_window_and_total_sales(self):
        (row,) = snapshots(report())
        self.assertEqual(row["filed"], date(2024, 8, 1))
        self.assertEqual(row["period"], date(2024, 6, 30))
        self.assertAlmostEqual(row["growth"], 0.2)
        self.assertAlmostEqual(row["margin"], 0.1)
        self.assertAlmostEqual(row["roa"], 0.024)
        self.assertAlmostEqual(row["leverage"], 0.7)

    def test_amendment_cannot_change_earlier_report(self):
        data = report()
        (earlier,) = snapshots(data)
        # Amended number appears first in the JSON. Availability follows filing date.
        facts = data["facts"]["us-gaap"]
        facts["NetIncomeLoss"]["units"]["USD"].insert(0, fact(6, filed="2024-09-02", form="10-Q/A"))
        facts["Assets"]["units"]["USD"].append(fact(500, None, filed="2024-08-03", form="8-K"))
        before, after = snapshots(data)
        self.assertEqual(earlier, before)
        self.assertEqual(after["filed"], date(2024, 9, 2))
        self.assertAlmostEqual(after["roa"], 0.012)

    def test_mismatched_prior_window_and_zero_assets(self):
        data = report()
        facts = data["facts"]["us-gaap"]
        facts["Assets"]["units"]["USD"] = [fact(0, None)]
        facts["Revenues"]["units"]["USD"][-1] = fact(100, "2023-04-01", "2023-06-30")
        (row,) = snapshots(data)
        self.assertIsNone(row["growth"])
        self.assertIsNone(row["roa"])
        self.assertIsNone(row["leverage"])

    def test_lease_component_revenue_is_suppressed(self):
        data = report()
        facts = data["facts"]["us-gaap"]
        del facts["Revenues"]
        facts["OperatingLeaseLeaseIncome"] = {"units": {"USD": [fact(120)]}}
        (row,) = snapshots(data)
        self.assertIsNone(row["margin"])
        self.assertAlmostEqual(row["roa"], 0.024)

    def test_cache_maps_multiple_share_classes(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "CIK0000000100.json.gz").write_bytes(
                gzip.compress(json.dumps(report()).encode())
            )
            members = folder / "members.csv"
            members.write_text("Symbol,CIK\nABC,100\nABC.B,100\nMISSING,123\n")
            table = build(members, folder)
            self.assertEqual(table.ticker.tolist(), ["ABC", "ABC-B"])
            self.assertEqual(
                list(table.columns),
                ["ticker", "filed", "period", "roa", "growth", "margin", "leverage"],
            )
