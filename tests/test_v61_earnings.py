"""Filing-time tests for SEC standalone EPS comparisons."""

import gzip
import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd

from v61.earnings import build, earnings


def pair(now, prior, **kwargs):
    common = {"form": "10-Q", "accn": "Q1", "filed": "2024-05-01", **kwargs}
    return [
        {**common, "start": "2024-01-01", "end": "2024-03-31", "val": now},
        {**common, "start": "2023-01-01", "end": "2023-03-31", "val": prior},
    ]


def observed(rows, basic=(), cik=1):
    gaap = {
        "EarningsPerShareDiluted": {"units": {"USD/shares": rows}},
        "EarningsPerShareBasic": {"units": {"USD/shares": basic}},
    }
    table = io.StringIO("Symbol,CIK\nXYZ.A,1\nXYZ.B,1\nMISSING,2\n")
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "CIK0000000001.json.gz"
        path.write_bytes(
            gzip.compress(json.dumps({"cik": cik, "facts": {"us-gaap": gaap}}).encode())
        )
        return build(table, Path(directory))


class EarningsTests(unittest.TestCase):
    def test_split_restated_comparator_is_from_same_filing(self):
        previous = {**pair(0, 10)[1], "filed": "2023-05-01", "accn": "2023Q1"}
        new = pair(1.1, 1)
        frame = observed([previous, *new], basic=pair(1, 1.2))
        self.assertEqual(frame.ticker.tolist(), ["XYZ-A", "XYZ-B"])
        # Split-adjusted diluted EPS rose from 1.00 to 1.10.
        self.assertAlmostEqual(frame.signal.iloc[0], 0.172180623, places=5)
        self.assertEqual(str(frame.filed.iloc[0]), "2024-05-01")

    def test_amendment_only_changes_subsequent_dates(self):
        original = pair(-1, -2)
        updated = pair(-2, -1, filed="2024-05-03", accn="A", form="10-Q/A")
        frame = observed(updated + original + original)
        pd.testing.assert_frame_equal(
            frame[frame.filed.astype(str) == "2024-05-01"].reset_index(drop=True),
            observed(original),
        )
        self.assertGreater(frame.signal.iloc[0], 0)
        self.assertLess(frame.signal.iloc[1], 0)
        self.assertEqual(str(frame.filed.iloc[1]), "2024-05-03")

    def test_ineligible_or_ambiguous_pairs_are_ignored(self):
        a, b = pair(2, 1)
        for bad in (
            [a, {**b, "accn": "different"}],
            [a, {**b, "end": "2023-02-28"}],
            [a, {**b, "val": float("inf")}],
            [a, b, {**a, "val": 3}],
            [a, b, {**a, "start": "2024-01-02", "val": 3}],
            [{**a, "start": "2023-10-01"}, {**b, "start": "2022-10-01"}],
            pair(2, 1, filed="2024-03-01"),
            pair(2, 1, filed="2024-08-31"),
            pair(2, 1, form="8-K"),
        ):
            with self.subTest(rows=bad), self.assertRaisesRegex(ValueError, "EPS"):
                observed(bad)
        with self.assertRaisesRegex(ValueError, "CIK"):
            observed(pair(1, 0), cik=2)

    def test_fifty_three_week_year_and_same_day_correction(self):
        a, b = pair(1.0, 1.0, form="10-K")
        a["start"] = "2023-12-25"
        corrected = [{**a, "val": 0.6}, {**b}]
        rows = [a, b] + [{**r, "form": "10-K/A", "accn": "A"} for r in corrected]
        frame = observed(rows)
        self.assertEqual(len(frame), 2)
        self.assertLess(frame.signal.iloc[0], 0)
        self.assertEqual(observed([], basic=[a, b]).signal.iloc[0], 0.0)

    def test_loss_reversal_and_small_denominator_are_bounded(self):
        self.assertLess(abs(observed(pair(0.01, 0)).signal.iloc[0]), 0.2)
        score = observed(pair(5, -2)).signal.iloc[0]
        self.assertTrue(0.90 < score <= 1)


class TimingTests(unittest.TestCase):
    def setUp(self):
        self.panel = SimpleNamespace(
            close=np.ones((66, 2)),
            dates=pd.date_range("2024-05-01", periods=66),
            names=np.array(["NA", "XYZ-A"]),
            eligible=np.ones((66, 2), dtype=bool),
        )
        self.panel.eligible[2, 0] = False

    def run_rows(self, *rows):

        data = io.StringIO("ticker,filed,signal\n" + "\n".join(rows))
        return earnings(self.panel, data)

    def test_strict_prior_filing_eligibility_and_expiry(self):
        scores, stats = self.run_rows("NA,2024-05-01,1", "OTHER,2024-05-01,-1")
        self.assertEqual(scores[0, 0], 0)
        self.assertEqual(scores[1, 0], 1)
        self.assertEqual(scores[2, 0], 0)
        self.assertAlmostEqual(scores[63, 0], 1 / 63)
        self.assertEqual(scores[64, 0], 0)
        self.assertFalse(scores[:, 1].any())
        self.assertEqual(stats["matched_events"], 1)
        self.assertEqual(stats["covered_stock_days"], 62)
        json.dumps(stats, allow_nan=False)

    def test_future_correction_and_missing_file(self):

        neutral, stats = earnings(self.panel)
        self.assertFalse(neutral.any())
        self.assertEqual(stats["events"], 0)
        first = "XYZ-A,2024-05-01,0.6"
        before, _ = self.run_rows(first)
        after, _ = self.run_rows("XYZ-A,2024-05-08,-0.4", first)
        np.testing.assert_array_equal(before[:8], after[:8])
        self.assertEqual(after[8, 1], -0.4)

    def test_malformed_dates_duplicate_signals_or_invalid_score(self):
        for row in (
            "NA,2024-05-01,0\nNA,2024-05-01,-1",
            "NA,2024-05-01,inf",
            "NA,2024-05-01,1.1",
            "XYZ.A,2024-05-03,1",
            "XYZ-A,invalid,0.5",
        ):
            with self.subTest(row=row), self.assertRaises(ValueError):
                self.run_rows(row)
