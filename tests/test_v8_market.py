"""Offline tests for dated market-wide Nasdaq quotes and auxiliary metadata."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import call, patch
from urllib.error import HTTPError

from v8 import market

DAY = "2026-12-17"


def quote(symbol, name="Example Inc. Common Stock", **fields):
    return {
        "symbol": symbol,
        "name": name,
        "lastsale": "$12.30",
        "netchange": "0.30",
        "pctchange": "2.500%",
        "marketCap": "1,234,567,890",
        **fields,
    }


def table(*rows):
    return {
        "data": {
            "asof": "Last price as of Dec 17, 2026",
            "table": {"rows": list(rows)},
            "totalrecords": len(rows),
        },
        "status": {"rCode": 200},
    }


def extra(*rows):
    return {"data": {"asOf": None, "rows": list(rows)}}


class MarketTests(unittest.TestCase):
    def test_classes_and_adr_preserved_and_symbol_joined(self):
        listed = table(
            quote(
                " BRK/B ",
                "Berkshire Hathaway Inc.",
                lastsale="$1,000.00",
                netchange="UNCH",
                pctchange="--",
            ),
            quote(
                "NIO",
                "NIO Inc. American depositary shares each representing the right to one share",
                marketCap="NA",
            ),
            quote("RKLB", "Rocket Lab Corporation Common Stock"),
        )
        enriched = extra(
            quote(
                "NIO",
                industry="Auto Manufacturing",
                sector="Industrials",
                volume="123,456",
            ),
            quote(
                "BRK.B",
                volume="10",
                lastsale="$1000",
                netchange="UNCH",
                pctchange="--",
                sector="Finance",
            ),
        )
        feed = market.build(listed, enriched, DAY)
        self.assertEqual(feed["asof"], DAY)
        brk, nio, rklb = feed["stocks"]
        self.assertEqual(
            brk,
            {
                "ticker": "BRK-B",
                "name": "Berkshire Hathaway Inc.",
                "price": 1000.0,
                "day": 0,
                "volume": 10,
                "sector": "Financials",
                "cap": 1234567890,
            },
        )
        self.assertEqual(nio["name"], "NIO Inc.")
        self.assertEqual(nio["day"], 0.025)
        self.assertIsNone(nio["cap"])
        self.assertEqual(nio["volume"], 123456)
        self.assertEqual(nio["sector"], "Consumer Discretionary")
        self.assertIsNone(rklb["volume"])
        self.assertEqual(rklb["name"], "Rocket Lab Corporation")

    def test_precise_penny_loss_and_rejection_of_bad_quotes(self):
        listed = table(
            quote(
                "TINY", lastsale="$0.0023", netchange="-0.0010", pctchange="-30.303%"
            ),
            quote("BAD", lastsale="NaN"),
            quote("NOCLOSE", netchange="12.30"),
            quote("MISMATCH", pctchange="90%"),
            quote("BAD SYMBOL"),
            quote("FLAT", netchange="UNCH", pctchange="--"),
            quote("UNKNOWN", netchange="N/A"),
        )
        rows = market.build(listed, None, DAY)["stocks"]
        self.assertEqual([r["ticker"] for r in rows], ["TINY", "FLAT"])
        self.assertEqual(rows[0]["price"], 0.0023)
        self.assertEqual(rows[0]["day"], -0.303030)
        self.assertEqual(rows[1]["day"], 0.0)

    def test_common_stocks_and_reits_without_other_instruments(self):
        listed = table(
            quote("A", "Example Real Estate Trust Common Stock"),
            quote("B", "Example Bond Trust"),
            quote("C", "Something Corp Ordinary Shares"),
            quote("D", "Example Holdings Series B Preferred Stock"),
            quote("E", "Example Income Fund"),
            quote("F", "Technology ETF Common Stock"),
            quote("G.WS", "Example Warrants to buy Common Stock"),
            quote("H", "Capital Holdings Units"),
            quote("I", "Depositary Shares Series I Perpetual Preference"),
            quote("J", "Example Rights"),
            quote("K", "Company Acquisition Corp. Class A Ordinary Shares"),
            quote("L", "Example Company 2037 Notes"),
            quote("M", "Example Ltd. Class A Ordinary Shares"),
        )
        enriched = extra(
            quote("C", industry="Blank Checks"),
            quote("A", industry="Real Estate Investment Trusts"),
        )
        self.assertEqual(
            [q["ticker"] for q in market.build(listed, enriched, DAY)["stocks"]],
            ["A", "M"],
        )

    def test_depositary_instrument_vs_underlying_share_class(self):
        data = table(
            quote("BNS", "Bank Nova Scotia Halifax Pfd 3 Ordinary Shares"),
            quote(
                "ITUB",
                "Itau American Depositary Shares (Each repstg 500 Preferred shares)",
            ),
            quote(
                "KOF",
                "Coca Cola Femsa American Depositary Shares, each representing 10 Units",
            ),
            quote(
                "CIB",
                "Grupo Cibest American Depositary Shares each representing four Preferred Shares",
            ),
            quote(
                "BSBR",
                "Banco Santander Brasil American Depositary Shares, each representing one unit",
            ),
            quote("AVAL", "Grupo Aval ADR (Each representing 20 preferred shares)"),
            quote(
                "AMX",
                "America Movil American Depositary Shares (each representing the right to receive twenty shares)",
            ),
            quote("BADW", "Example Warrants to purchase American Depositary Shares"),
            quote(
                "BADP",
                "Example Depositary Shares, each representing one preferred share",
            ),
        )
        result = market.build(data, None, DAY)["stocks"]
        self.assertEqual(
            [r["ticker"] for r in result],
            ["BNS", "ITUB", "KOF", "CIB", "BSBR", "AVAL", "AMX"],
        )
        self.assertEqual(result[0]["name"], "Bank of Nova Scotia")
        self.assertEqual(result[1]["name"], "Itau")

    def test_undated_metadata_does_not_overwrite_quotes(self):
        listed = table(quote("A"))
        other = extra(
            quote(
                "A",
                lastsale="100",
                netchange="1",
                pctchange="1.010%",
                sector="Technology",
                volume="222",
            )
        )
        stock = market.build(listed, other, DAY)["stocks"][0]
        self.assertEqual(stock["price"], 12.30)
        self.assertEqual(stock["sector"], "Other")
        self.assertIsNone(stock["volume"])

    def test_invalid_optional_fields_do_not_break_the_dated_feed(self):
        listed = table(
            quote("A", marketCap="9007199254740992"),
            quote("B"),
            quote("C"),
            quote("D"),
            quote("SPY"),
        )
        malformed = {"data": {"rows": 123}}
        rows = market.build(listed, malformed, DAY)["stocks"]
        self.assertEqual([s["ticker"] for s in rows], ["A", "B", "C", "D"])
        self.assertIsNone(rows[0]["cap"])
        enriched = extra(
            quote("A", industry=[], sector="   ", volume="9007199254740992"),
            quote("B", industry={"invalid": True}, sector=["Tech"]),
            quote("C", sector="Finance", volume="32"),
            quote("C", sector="Technology", volume="42"),
            quote("D", sector="Finance", volume="100"),
        )
        rows = market.build(listed, enriched, DAY)["stocks"]
        self.assertEqual([s["price"] for s in rows], [12.30] * 4)
        self.assertEqual([s["volume"] for s in rows], [None, None, None, 100])
        self.assertEqual([s["sector"] for s in rows], ["Other"] * 3 + ["Financials"])

    def test_reject_wrong_date_incomplete_or_ambiguous_table(self):
        listed = table(quote("A"))
        with self.assertRaisesRegex(ValueError, "does not match"):
            market.build(listed, None, "2026-12-18")
        for invalid in [
            {"data": None},
            extra(quote("A")),
            table(quote("BRK/B"), quote("BRK.B")),
            table(quote("NO", lastsale="0")),
            table(),
            table(None),
            {**listed, "status": {"rCode": 500}},
            {"data": {**listed["data"], "totalrecords": 2}},
            {"data": {**listed["data"], "asof": None}},
        ]:
            with self.subTest(case=invalid), self.assertRaises(ValueError):
                market.build(invalid, None, DAY)

    def test_refresh_publication_guard_and_optional_metadata(self):
        with TemporaryDirectory() as directory:
            output = Path(directory) / "market.json"
            output.write_text("previous")
            with (
                patch.object(
                    market, "_download", side_effect=[table(quote("A")), extra()]
                ),
                self.assertRaisesRegex(ValueError, "coverage"),
            ):
                market.refresh(output, DAY)
            self.assertEqual(output.read_text(), "previous")
            listed = table(*(quote(f"A{i}") for i in range(3100)))
            with patch.object(
                market, "_download", side_effect=[listed, TimeoutError()]
            ):
                market.refresh(output, DAY)
            published = json.loads(output.read_text())
            self.assertEqual(len(published["stocks"]), 3100)
            self.assertIsNone(published["stocks"][0]["volume"])

    def test_retry_stale_or_temporary_failure_before_fetching_metadata(self):
        stale = table(quote("OLD"))
        stale["data"]["asof"] = "Last price as of Dec 16, 2026"
        current = table(*(quote(f"A{i}") for i in range(3100)))
        with (
            TemporaryDirectory() as directory,
            patch.object(market.time, "sleep") as sleep,
            patch.object(
                market,
                "_download",
                side_effect=[stale, TimeoutError(), current, extra()],
            ) as fetch,
        ):
            output = Path(directory) / "market.json"
            market.refresh(output, DAY)
            self.assertEqual(
                fetch.call_args_list,
                [call(market.URL)] * 3 + [call(market.URL + "&download=true")],
            )
            self.assertEqual(sleep.call_args_list, [call(5), call(25)])
            result = json.loads(output.read_text())
            self.assertEqual(result["asof"], DAY)
            self.assertEqual(result["stocks"][0]["ticker"], "A0")

    def test_retry_exhaustion_leaves_saved_close_intact(self):
        for error in [
            None,
            HTTPError(market.URL, 503, "Unavailable", {}, None),
        ]:
            with (
                self.subTest(error=error),
                TemporaryDirectory() as directory,
                patch.object(market.time, "sleep") as sleep,
                patch.object(
                    market,
                    "_download",
                    return_value=table(quote("A")),
                    side_effect=error,
                ) as fetch,
            ):
                output = Path(directory) / "market.json"
                output.write_text("previous")
                with self.assertRaises(HTTPError if error else ValueError):
                    market.refresh(output, "2026-12-18")
                self.assertEqual(output.read_text(), "previous")
                self.assertEqual(fetch.call_args_list, [call(market.URL)] * 3)
                self.assertEqual(sleep.call_args_list, [call(5), call(25)])

    def test_no_retry_on_limits_bad_tables_or_future_session(self):
        for response in [
            HTTPError(market.URL, 429, "Limited", {}, None),
            HTTPError(market.URL, 503, "Unavailable", {"Retry-After": "600"}, None),
            HTTPError(market.URL, 403, "Forbidden", {}, None),
            {"data": None},
            table(),
            table(quote("A")),
        ]:
            with (
                self.subTest(response=response),
                patch.object(market.time, "sleep") as sleep,
                patch.object(market, "_download", side_effect=[response]) as fetch,
            ):
                with self.assertRaises((HTTPError, ValueError)):
                    market._current_close("2026-12-16")
                fetch.assert_called_once_with(market.URL)
                sleep.assert_not_called()


if __name__ == "__main__":
    unittest.main()
