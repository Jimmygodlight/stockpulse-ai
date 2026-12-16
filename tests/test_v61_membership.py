"""Tests for effective-dated membership and historical snapshot coverage."""

import unittest
from pathlib import Path

import pandas as pd


class DataTests(unittest.TestCase):
    def test_intervals_cover_december_and_keep_illumina_reentry_gap(self):
        path = Path(__file__).resolve().parents[1] / "v61" / "membership.csv"
        self.assertTrue(path.is_file())
        intervals = pd.read_csv(path, keep_default_na=False)
        dec = intervals[
            (intervals.start <= "2026-12-11") & (intervals.end > "2026-12-11")
        ]
        self.assertEqual(len(dec), 503)
        self.assertEqual(dec.ticker.nunique(), 503)
        self.assertIn("RKT", set(dec.ticker))
        self.assertNotIn("TECH", set(dec.ticker))
        ilmn = intervals[intervals.ticker == "ILMN"]
        self.assertEqual(ilmn.start.tolist(), ["2015-11-19", "2026-09-21"])
        self.assertEqual(ilmn.end.iloc[0], "2024-06-24")

    def test_effective_dates_distinguish_additions_and_delayed_deletions(self):
        from v61.membership import membership_mask

        # S&P DJI added some spin-offs one or two sessions before removing
        # an outgoing constituent. Use effective dates, even for brief stays.
        for before, after, before_names, after_names in (
            ("2020-10-09", "2020-10-12", ["VNT", "NBL"], ["VNT"]),
            ("2021-06-03", "2021-06-04", ["OGN", "HFC"], ["OGN"]),
            ("2022-12-16", "2022-12-19", ["MBC", "FBHS"], ["FSLR"]),
            ("2023-01-04", "2023-01-05", ["VNO", "GEHC"], ["GEHC"]),
            ("2023-10-02", "2023-10-03", ["DXC", "VLTO"], ["VLTO"]),
            (
                "2024-04-02",
                "2024-04-03",
                ["GEV", "SOLV", "VFC", "XRAY"],
                ["GEV", "SOLV"],
            ),
            ("2026-11-03", "2026-11-04", ["KVUE"], ["OKTA"]),
        ):
            with self.subTest(before=before):
                symbols = sorted(set(before_names + after_names))
                result = membership_mask(pd.DatetimeIndex([before, after]), symbols)
                self.assertEqual(
                    result.tolist(),
                    [
                        [t in before_names for t in symbols],
                        [t in after_names for t in symbols],
                    ],
                )

    def test_old_and_new_fox_issuers_are_separate(self):
        from v61.membership import membership_mask

        dates = pd.DatetimeIndex(["2019-03-18", "2019-03-19", "2019-03-20"])
        result = membership_mask(dates, ["TFCF", "TFCFA", "FOX", "FOXA"])
        self.assertEqual(
            result.tolist(),
            [
                [True, True, False, False],
                [True, True, True, True],
                [False, False, True, True],
            ],
        )


class MembershipTests(unittest.TestCase):
    def setUp(self):
        from tempfile import TemporaryDirectory

        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "intervals.csv"
        self.path.write_text(
            "ticker,start,end\n"
            "A,2023-01-05,\nA,2022-11-01,2023-01-03\n"
            "B,2022-10-01,\nOLD,2023-01-03,2023-01-04\n"
            "REM,2022-12-01,2023-01-03\n"
            "BRK.B,2023-01-03,\n"
        )
        self.days = pd.DatetimeIndex(
            ["2022-12-30", "2023-01-03", "2023-01-04", "2023-01-05"]
        )

    def test_mask_respects_multiple_intervals_and_inclusive_start_exclusive_exit(self):
        from v61.membership import membership_mask

        mask = membership_mask(self.days, ["B", "A", "NONE", "BRK-B"], self.path)
        self.assertEqual(
            mask.tolist(),
            [
                [True, True, False, False],
                [True, False, False, True],
                [True, False, False, True],
                [True, True, False, True],
            ],
        )

    def test_bad_dates_symbols_and_overlapping_intervals_fail_closed(self):
        from v61.membership import membership_mask

        for rows in (
            "B,2023-01-01,2023-01-01",
            "B,2023-01-01,2022-01-01",
            "B,2023-03-02,2023-02-30",
            "B,2023-1-1,",
            "B,2022-11-01,\nB,2023-01-01,",
            "BRK.B,2023-01-01,2023-02-01\nBRK-B,2022-05-01,2023-01-02",
            "SPY,2023-01-01,",
            ",2023-01-01,",
            "B,2023-01-01,,unexpected",
            "",
        ):
            with self.subTest(rows=rows):
                self.path.write_text("ticker,start,end\n" + rows + "\n")
                with self.assertRaises(ValueError):
                    membership_mask(self.days, ["A", "B"], self.path)

    def test_audit_includes_missing_symbols_between_annual_snapshots(self):
        import json

        from v61.membership import audit

        result = audit(self.days, ["A", "BRK-B", "OTHER"], self.path)
        json.dumps(result, allow_nan=False)
        self.assertEqual(
            [r["date"] for r in result["snapshots"]],
            ["2022-12-30", "2023-01-03", "2023-01-05"],
        )
        self.assertEqual(result["latest"]["members"], 3)
        self.assertEqual(result["latest"]["covered"], 2)
        self.assertAlmostEqual(result["latest"]["coverage"], 2 / 3)
        self.assertEqual(result["missing_tickers"], ["B", "OLD", "REM"])
        self.assertEqual(result["missing_count"], 3)
        self.assertFalse(result["stale"])
        later = audit(self.days, ["A", "B", "BRK-B"], self.path, start="2023-01-01")
        self.assertEqual(later["missing_tickers"], ["OLD"])

    def test_bundled_snapshot_never_applies_to_unobserved_future_dates(self):
        from v61.membership import BUNDLED, audit, membership_mask

        dates = pd.DatetimeIndex(["2026-12-11", "2026-12-14"])
        with self.assertRaises(ValueError):
            membership_mask(dates, ["RKT"], BUNDLED)
        result = audit(dates, ["RKT", "AAPL"])
        self.assertTrue(result["stale"])
        self.assertEqual(result["latest"]["date"], "2026-12-11")
        self.assertIsNone(audit(dates[1:], ["RKT"])["latest"])
