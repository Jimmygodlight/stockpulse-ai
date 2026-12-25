"""Offline regression tests for dated discovery quotes and bounded histories."""

import json
import unittest
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import pandas as pd

from v8 import discover


def quotes(day="2026-12-17", price=11.0, change=0.1):
    return {
        "asof": day,
        "stocks": [
            {"ticker": "EX", "name": "Example", "price": price, "day": change},
            {"ticker": "Q", "name": "Quote", "price": 100.0, "day": 0.0},
        ],
    }


def seed():
    return {"dates": discover._dates("2026-12-17")[:-1], "series": {"EX": [10.0] * 252}}


class HistoryTests(unittest.TestCase):
    def test_seed_and_unseeded_quotes(self):
        feed = discover.enrich(quotes(), None, seed())
        self.assertEqual(feed["dates"][-2:], ["2026-12-16", "2026-12-17"])
        self.assertEqual(len(feed["dates"]), 253)
        self.assertEqual(feed["stocks"][0]["prices"], [10.0] * 252 + [11.0])
        self.assertEqual(feed["stocks"][1]["prices"], [100.0])
        self.assertEqual(discover.enrich(quotes(), feed), feed)

    def test_missing_history_uses_only_continuous_tail(self):
        initial = seed()
        initial["series"]["EX"][-4] = None
        result = discover.enrich(quotes(), None, initial)
        self.assertEqual(result["stocks"][0]["prices"], [10.0] * 3 + [11.0])
        initial["dates"] = initial["dates"][1:]
        with self.assertRaises(ValueError):
            discover.enrich(quotes(), None, initial)

    def test_append_caps_and_replacement(self):
        prior = discover.enrich(quotes(), None, seed())
        prior["stocks"][1]["prices"] = [100.0] * 22
        next_day = discover.enrich(quotes("2026-12-18", 12.10), prior)
        self.assertEqual(next_day["stocks"][0]["prices"], [10.0] * 251 + [11, 12.1])
        self.assertEqual(len(next_day["stocks"][1]["prices"]), 22)
        corrected = discover.enrich(quotes("2026-12-18", 11, 0), next_day)
        self.assertEqual(corrected["stocks"][0]["prices"], [10.0] * 251 + [11, 11])
        self.assertEqual(next_day["stocks"][0]["prices"][-1], 12.10)

    def test_split_and_gap_restart_history(self):
        prior = discover.enrich(quotes(), None, seed())
        split = discover.enrich(quotes("2026-12-18", 5.5, 0), prior)
        self.assertEqual(split["stocks"][0]["prices"], [5.5])
        gap = discover.enrich(quotes("2026-12-21", 11, 0), prior)
        self.assertEqual(gap["stocks"][0]["prices"], [11])
        with self.assertRaises(ValueError):
            discover.enrich(quotes(), gap)

    def test_holiday_closure_and_weekend(self):
        prior = discover.enrich(quotes("2026-12-24"), None)
        result = discover.enrich(quotes("2026-12-28", 11, 0), prior)
        self.assertEqual(result["stocks"][0]["prices"], [11, 11])
        with self.assertRaises(ValueError):
            discover.enrich(quotes("2026-12-25"), None)

    def test_rounding_does_not_invent_prices(self):
        initial = seed()
        initial["series"]["EX"][-1] = 0.915
        outcome = discover.enrich(quotes(price=1.0, change=0.092419), None, initial)
        self.assertEqual(outcome["stocks"][0]["prices"][-2:], [0.915, 1.0])
        prior = discover.enrich(quotes(), None)
        prior["stocks"][0]["prices"][-1] = 0
        with self.assertRaises(ValueError):
            discover.enrich(quotes(), prior)

    def test_bad_rows_are_rejected(self):
        for value in [-1, None, float("nan"), True, 0]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                discover.enrich(quotes(price=value), None)
        duplicate = quotes()
        duplicate["stocks"].append(duplicate["stocks"][0])
        with self.assertRaises(ValueError):
            discover.enrich(duplicate, None)


class PublishTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(discover, "download", side_effect=TimeoutError()))

    @patch("v8.discover._close", return_value=date(2026, 12, 17))
    def test_reuse_bundled_seed_then_prefer_local(self, _):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "market.json"
            bundle = Path(folder) / "bundled.json"
            bundle.write_text(
                json.dumps(discover.enrich(quotes("2026-12-16", 10.0), None))
            )

            def fetch(new, expected):
                new.write_text(json.dumps(quotes(expected)))

            with (
                patch.object(discover, "BUNDLED", bundle),
                patch.object(discover.market, "refresh", side_effect=fetch),
            ):
                discover.publish(path)
                self.assertEqual(
                    json.loads(path.read_text())["stocks"][0]["prices"], [10, 11]
                )
                bundle.write_text("invalid")
                discover.publish(path)
                self.assertEqual(
                    json.loads(path.read_text())["stocks"][0]["prices"], [10, 11]
                )

    @patch("v8.discover._close", return_value=date(2026, 12, 17))
    def test_failed_download_preserves_previous_directory(self, _):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "market.json"
            prior = json.dumps(discover.enrich(quotes(), None))
            path.write_text(prior)
            for value in [quotes("2026-12-16"), quotes(price=-1), None]:
                with (
                    self.subTest(value=value),
                    patch.object(
                        discover.market,
                        "refresh",
                        side_effect=lambda new, _, data=value: new.write_text(
                            json.dumps(data)
                        ),
                    ),
                    self.assertRaises(ValueError),
                ):
                    discover.publish(path)
                self.assertEqual(path.read_text(), prior)


class BenchmarkTests(unittest.TestCase):
    def setUp(self):
        self.day = "2026-12-24"
        self.dates = discover._dates(self.day)
        self.bars = pd.DataFrame(
            {
                "date": self.dates,
                "ticker": "SPY",
                "close": [730.0] * 251 + [734.44, 740.23],
                "volume": 1000,
            }
        )
        self.fetch = self.enterContext(
            patch.object(discover, "download", return_value=self.bars)
        )
        self.enterContext(
            patch.object(discover, "_close", return_value=date.fromisoformat(self.day))
        )
        directory = self.enterContext(TemporaryDirectory())
        self.path = Path(directory) / "market.json"
        self.prior = discover.enrich(quotes(self.day), None)
        self.path.write_text(json.dumps(self.prior))

    def test_latest_benchmark_is_outside_directory_and_matches_calendar(self):
        chart = discover.benchmark(self.dates)
        self.fetch.assert_called_once_with(
            "SPY", date.fromisoformat(self.dates[0]), date(2026, 12, 25)
        )
        self.assertEqual(chart["ticker"], "SPY")
        self.assertEqual(chart["dates"], self.dates)
        self.assertEqual(chart["prices"][-2:], [734.44, 740.23])
        self.assertEqual(chart["asof"], self.day)
        self.assertGreater(chart["volatility"], 0)
        with patch.object(
            discover.market,
            "refresh",
            side_effect=lambda out, day: out.write_text(json.dumps(quotes(day))),
        ):
            discover.publish(self.path)
        result = json.loads(self.path.read_text())
        self.assertEqual(result.pop("benchmark"), chart)
        self.assertEqual(result, self.prior)

    def test_reject_gaps_untraded_bars_and_other_symbols(self):
        for bad in (
            self.bars.iloc[:-1],
            self.bars.assign(date=self.dates[:-1] + [self.dates[-2]]),
            self.bars.assign(ticker="QQQ"),
            self.bars.assign(volume=0),
            self.bars.assign(close=-1),
        ):
            with self.subTest(rows=len(bad)), self.assertRaises(ValueError):
                self.fetch.return_value = bad
                discover.benchmark(self.dates)

    def test_same_day_retry_can_add_spy_without_altering_stocks(self):
        with patch.object(discover.market, "refresh", side_effect=TimeoutError()):
            discover.publish(self.path)
            previous = self.path.read_bytes()
            result = json.loads(previous)
            self.assertEqual(result.pop("benchmark")["asof"], self.day)
            self.assertEqual(result, self.prior)
            self.fetch.side_effect = TimeoutError()
            discover.publish(self.path)
            self.assertEqual(self.path.read_bytes(), previous)

    def test_equities_advance_on_benchmark_outage_without_carrying_yesterday(self):
        prior = discover.enrich(quotes("2026-12-23"), None)
        prior["benchmark"] = {
            "ticker": "SPY",
            "provider": "yahoo",
            "dates": prior["dates"],
            "asof": prior["asof"],
            "prices": [700] * 253,
        }
        self.path.write_text(json.dumps(prior))
        self.fetch.side_effect = TimeoutError()
        with patch.object(
            discover.market,
            "refresh",
            side_effect=lambda out, day: out.write_text(json.dumps(quotes(day))),
        ):
            discover.publish(self.path)
        result = json.loads(self.path.read_text())
        self.assertEqual(result["asof"], self.day)
        self.assertNotIn("benchmark", result)
