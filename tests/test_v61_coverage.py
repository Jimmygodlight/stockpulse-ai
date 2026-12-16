"""Guard the cross-sectional inputs used for new paper decisions."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import pandas as pd

from v61.coverage import check_coverage


class CoverageTests(unittest.TestCase):
    def setUp(self):
        self.lock = {"asof": "2026-12-11"}
        days = pd.bdate_range("2026-12-11", "2026-12-16")
        self.prices = pd.DataFrame(
            [
                (day, ticker, 100, "2020-01-02" if ticker != "SPY" else "")
                for day in days
                for ticker in ("SPY", "A", "B")
            ],
            columns=["date", "ticker", "volume", "added"],
        )
        self.middle = self.prices.date.eq("2026-12-15")

    def test_missing_benchmark_before_first_decision(self):
        for day in ("2026-12-11", "2026-12-15"):
            with self.subTest(day=day), self.assertRaisesRegex(ValueError, "SPY"):
                check_coverage(self.prices[self.prices.date != day], self.lock)

    def test_incomplete_middle_session_and_stale_equity(self):
        for day in ("2026-12-15", "2026-12-16"):
            missing = self.prices.date.eq(day) & self.prices.ticker.eq("B")
            with self.subTest(day=day), self.assertRaisesRegex(ValueError, f"B.*{day}"):
                check_coverage(self.prices[~missing], self.lock)

    def test_positive_volume_required_for_benchmark_and_active_equities(self):
        for symbol in ("SPY", "A"):
            prices = self.prices.copy()
            prices.loc[self.middle & prices.ticker.eq(symbol), "volume"] = 0
            with (
                self.subTest(symbol=symbol),
                self.assertRaisesRegex(ValueError, f"{symbol}.*2026-12-15"),
            ):
                check_coverage(prices, self.lock)

    def test_minimum_detects_wholly_omitted_symbol_but_allows_growth(self):
        check_coverage(self.prices, self.lock, expected_equities=1)
        with self.assertRaisesRegex(ValueError, "at least 2"):
            check_coverage(
                self.prices[self.prices.ticker != "B"], self.lock, expected_equities=2
            )

    def test_stock_last_quoted_on_the_lock_date_is_checked(self):
        stale = self.prices.ticker.eq("B") & self.prices.date.gt(self.lock["asof"])
        with self.assertRaisesRegex(ValueError, "B.*2026-12-14"):
            check_coverage(self.prices[~stale], self.lock)

    def test_new_member_only_requires_quotes_from_addition(self):
        is_b = self.prices.ticker.eq("B")
        self.prices.loc[is_b, "added"] = "2026-12-16"
        prices = self.prices[~is_b | self.prices.date.eq("2026-12-16")]
        check_coverage(prices.iloc[::-1], self.lock, expected_equities=2)

    def test_historical_membership_applies_on_each_session(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "members.csv"
            path.write_text(
                "ticker,start,end\nA,2020-01-02,2026-12-15\nB,2026-12-15,\n"
            )
            live = (
                self.prices.ticker.eq("SPY")
                | (self.prices.ticker.eq("A") & self.prices.date.lt("2026-12-15"))
                | (self.prices.ticker.eq("B") & self.prices.date.ge("2026-12-15"))
            )
            check_coverage(self.prices[live], self.lock, path)
            with self.assertRaisesRegex(ValueError, "B.*2026-12-15"):
                check_coverage(
                    self.prices[live & ~(self.middle & self.prices.ticker.eq("B"))],
                    self.lock,
                    path,
                )
