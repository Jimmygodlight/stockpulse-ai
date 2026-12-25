"""Offline tests for dated backup closes, trade checks and atomic publication."""

import json
import unittest
from datetime import date, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError

from v8 import backup, discover, market

PREVIOUS, TODAY = "2026-12-17", "2026-12-18"
DATES = [PREVIOUS, TODAY]
TIMES = [
    int(datetime.fromisoformat(day + "T09:30:00-05:00").timestamp()) for day in DATES
]


def spark(symbol="EX", close=11, before=10, **fields):
    return {
        "symbol": symbol,
        "timestamp": TIMES,
        "close": [before, close],
        "fulldayChangePercent": -99,  # Never take summary values from another session.
        **fields,
    }


def chart(symbol="EX", close=11, before=10, **fields):
    bars = {
        "close": [before, close],
        "high": [before + 1, close + 1],
        "low": [before - 1, close - 1],
        "volume": [123, 456],
        **fields,
    }
    item = {
        "meta": {"symbol": symbol},
        "timestamp": TIMES,
        "indicators": {"quote": [bars]},
    }
    return {"chart": {"result": [item]}}


def directory(count=3200):
    return {
        "asof": PREVIOUS,
        "dates": discover._dates(PREVIOUS),
        "stocks": [
            {
                "ticker": f"T{i}",
                "name": f"Company {i}",
                "sector": "Technology",
                "price": 10,
                "day": 0,
                "cap": 100_000,
                "volume": 300,
                "prices": [10],
            }
            for i in range(count)
        ],
    }


class BackupQuoteTests(unittest.TestCase):
    def test_only_requested_symbols_and_matching_new_york_sessions(self):
        self.assertEqual(backup._quote("EX", spark(), DATES, 10), (11, 0.1))
        # The UTC date is Friday, but 02:30 UTC is still Thursday in New York.
        early = int(datetime.fromisoformat(TODAY + "T02:30:00+00:00").timestamp())
        for item in [
            None,
            spark("OTHER"),
            spark(timestamp=[TIMES[0], early]),
            spark(timestamp=[TIMES[0], TIMES[1] + 86400]),
            spark(timestamp=[TIMES[1], TIMES[1]]),
            spark(timestamp=[TIMES[1]]),
            spark(timestamp=[TIMES[0], 10**30]),
            spark(close=float("nan")),
            spark(close=False),
            spark(close=-1),
        ]:
            with self.subTest(item=item):
                self.assertIsNone(backup._quote("EX", item, DATES, 10))

    def test_a_gap_or_restatement_cannot_supply_a_daily_move(self):
        for item in [
            spark(before=None),
            spark(before=100),
            spark(timestamp=[TIMES[0] - 86400, TIMES[1]]),
        ]:
            with self.subTest(item=item):
                self.assertEqual(backup._quote("EX", item, DATES, 10), (11, None))

    def test_confirmation_requires_a_valid_traded_bar(self):
        for item in [
            None,
            chart("OTHER"),
            chart(volume=[123]),
            chart(volume=[123, 0]),
            chart(volume=[123, 0.5]),
            chart(low=[9, 12]),
            chart(low=[9]),
            chart(high=[11, None]),
        ]:
            with self.subTest(item=item):
                self.assertIsNone(backup._confirm("EX", item, DATES, 10))
        self.assertEqual(
            backup._confirm("EX", chart(volume=[0, 456]), DATES, 10), (11, None)
        )

    def test_malformed_universe_and_rate_limits_stop_requests(self):
        with patch.object(backup, "_batch") as fetch:
            with self.assertRaises(ValueError):
                backup.download(["BAD&SYMBOL"])
            fetch.assert_not_called()
            fetch.side_effect = HTTPError(
                "https://example.org", 429, "Limited", {}, None
            )
            with self.assertRaises(HTTPError):
                backup.download([f"T{i}" for i in range(backup.BATCH + 1)])
            fetch.assert_called_once()

    def test_retry_one_transient_failure_and_defer_on_retry_after(self):
        limited = HTTPError(
            "https://example.org", 503, "Busy", {"Retry-After": "30"}, None
        )
        with (
            patch.object(backup, "sleep") as pause,
            patch.object(
                backup, "_batch", side_effect=[TimeoutError(), {"EX": spark()}, limited]
            ) as fetch,
        ):
            self.assertEqual(backup.download(["EX"]), {"EX": spark()})
            with self.assertRaises(HTTPError):
                backup.download(["EX"])
            self.assertEqual(fetch.call_count, 3)
            pause.assert_called_once()

    def test_stale_bulk_response_never_fans_out_to_all_symbols(self):
        with (
            patch.object(backup, "_chart") as fetch,
            patch.object(backup, "sleep"),
            self.assertRaises(ValueError),
        ):
            backup.confirm(directory(401), DATES, {})
        fetch.assert_not_called()

    def test_ignore_unrequested_symbols_in_batch_responses(self):
        with patch.object(
            backup, "_batch", return_value={"EX": spark(), "OTHER": spark("OTHER")}
        ):
            self.assertEqual(backup.download(["EX"]), {"EX": spark()})


@patch("v8.discover._close", return_value=date.fromisoformat(TODAY))
class BackupPublicationTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(discover, "download", side_effect=TimeoutError()))
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "market.json"
        self.prior = directory()
        self.path.write_text(json.dumps(self.prior))
        self.quotes = {r["ticker"]: spark(r["ticker"]) for r in self.prior["stocks"]}

    def test_stale_nasdaq_confirms_outliers_and_keeps_metadata_and_missing_dates(
        self, _
    ):
        self.quotes["T0"] = spark("T0", close=100)
        self.quotes["T1"] = spark("T1", close=10)
        self.quotes["T2"] = spark("T2", before=50)
        self.quotes.pop("T3")
        verified = {
            "T0": chart("T0", close=17),
            "T1": chart("T1", close=10, volume=[100, 0]),
            "T2": chart("T2", before=50),
            "T3": chart("T3", close=9),
        }
        with (
            patch.object(market, "refresh", side_effect=market.DelayedClose("stale")),
            patch.object(backup, "download", return_value=self.quotes),
            patch.object(backup, "sleep"),
            patch.object(backup, "_chart", side_effect=verified.__getitem__),
        ):
            discover.publish(self.path)
        result = json.loads(self.path.read_text())
        self.assertEqual(result["provider"], "yahoo")
        self.assertEqual(result["asof"], TODAY)
        self.assertEqual(result["metadataAsOf"], PREVIOUS)
        self.assertEqual(result["dates"][-2:], DATES)
        self.assertEqual(len(result["stocks"]), len(self.quotes) + 1)
        large, inactive, split, missing, regular = result["stocks"][:5]
        self.assertEqual(large["day"], 0.7)
        self.assertEqual(inactive["asof"], PREVIOUS)
        self.assertEqual(inactive["prices"], [10])
        self.assertIsNone(split["day"])
        self.assertEqual(split["prices"], [11])
        self.assertEqual(missing["day"], -0.1)
        self.assertEqual(regular["prices"], [10, 11])
        self.assertEqual(regular["cap"], 100_000)
        self.assertIsNone(regular["volume"])

        # A subsequent same-day primary correction must not append a second close.
        primary = discover.enrich(
            {"asof": TODAY, "stocks": [{"ticker": "T4", "price": 12, "day": 0.2}]},
            result,
        )
        self.assertEqual(primary["stocks"][0]["prices"], [10, 12])
        self.assertNotIn("provider", primary)

    def test_failed_backup_preserves_previous_snapshot_byte_for_byte(self, _):
        previous = self.path.read_bytes()
        # 3,000 quotes alone are insufficient when under 95% of the directory.
        short = dict(list(self.quotes.items())[:3000])
        with (
            patch.object(market, "refresh", side_effect=TimeoutError()),
            patch.object(backup, "download", return_value=short),
            patch.object(backup, "confirm", return_value={}),
            self.assertRaisesRegex(ValueError, "coverage"),
        ):
            discover.publish(self.path)
        self.assertEqual(self.path.read_bytes(), previous)

    def test_current_or_newer_market_never_falls_back_to_an_older_date(self, _):
        for day in (TODAY, "2026-12-21"):
            self.prior.update(asof=day, dates=discover._dates(day))
            self.path.write_text(json.dumps(self.prior))
            previous = self.path.read_bytes()
            with (
                self.subTest(day=day),
                patch.object(market, "refresh", side_effect=TimeoutError()),
                patch.object(backup, "download") as fetch,
            ):
                if day == TODAY:
                    discover.publish(self.path)
                else:
                    with self.assertRaisesRegex(ValueError, "roll back"):
                        discover.publish(self.path)
                fetch.assert_not_called()
                self.assertEqual(self.path.read_bytes(), previous)

    def test_current_bundle_seeds_new_output_without_backup_download(self, _):
        destination = self.path.with_name("new-market.json")
        self.prior.update(asof=TODAY, dates=discover._dates(TODAY))
        self.path.write_text(json.dumps(self.prior))
        with (
            patch.object(discover, "BUNDLED", self.path),
            patch.object(market, "refresh", side_effect=TimeoutError()),
            patch.object(backup, "download") as fetch,
        ):
            discover.publish(destination)
        fetch.assert_not_called()
        self.assertEqual(destination.read_bytes(), self.path.read_bytes())
