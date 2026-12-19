"""Offline checks for venue-qualified US widget symbols."""

import json
import unittest

from v8 import venues

SEC = {
    "fields": ["cik", "name", "ticker", "exchange"],
    "data": [
        [1, "Berkshire", "BRK-B", "NYSE"],
        [2, "Apple", "AAPL", "Nasdaq"],
        [3, "American", "ABC", "NYSE"],
        [4, "Arca", "SPY", "NYSE"],
        [5, "Unlisted", "OLD", "Nasdaq"],
    ],
}


def directory(*rows):
    return "\n".join(
        [
            "Symbol|Listing Exchange|ETF|Test Issue",
            *rows,
            "File Creation Time: 1218202618:03|||||",
        ]
    )


class VenueTests(unittest.TestCase):
    def test_exact_symbol_mapping_including_class_and_arca(self):
        raw = directory(
            "AAPL|Q|N|N",
            "SPY|P|Y|N",
            "ABC|A|N|N",
            "BRK.B|N|N|N",
            "ASBH|N|N|N",
            "BRK.A|N|N|N",
        )
        expected = {
            "AAPL": "NASDAQ:AAPL",
            "SPY": "AMEX:SPY",
            "ABC": "AMEX:ABC",
            "BRK-B": "NYSE:BRK.B",
            "ASBH": "NYSE:ASBH",
        }
        self.assertEqual(venues.build(set(expected), raw, SEC), expected)

    def test_omit_unsupported_or_unverified_symbols(self):
        raw = directory(
            "AAPL|N|N|N", "TEST|Q|N|Y", "ZZ|Q|Y|N", "XYZ|Z|N|N", "A@B|Q|N|N"
        )
        names = {"OLD", "AAPL", "TEST", "ZZ", "XYZ", "A@B"}
        self.assertEqual(venues.build(names, raw, SEC), {})

    def test_reject_truncated_response_and_duplicates(self):
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            venues.build({"AAPL"}, "Symbol|Listing Exchange\nAAPL|Q", SEC)
        with self.assertRaisesRegex(ValueError, "Ambiguous"):
            venues.build({"ABC"}, directory("ABC|N|N|N", "ABC|A|N|N"), SEC)
        with self.assertRaisesRegex(ValueError, "Unexpected SEC"):
            venues.build({"AAPL"}, directory("AAPL|Q|N|N"), {})

    def test_published_map_preserves_ticker_identity(self):
        symbols = json.loads((venues.PUBLIC / "venues.json").read_text())
        tickers = {
            s["ticker"]
            for s in json.loads((venues.PUBLIC / "market.json").read_text())["stocks"]
        }
        self.assertEqual(symbols["SPY"], "AMEX:SPY")
        self.assertEqual(symbols["BRK-B"], "NYSE:BRK.B")
        self.assertGreater(len(tickers.intersection(symbols)), 0.9 * len(tickers))
        for ticker, symbol in symbols.items():
            venue, code = symbol.split(":")
            self.assertIn(venue, venues.PREFIX.values())
            self.assertEqual(ticker, code.replace(".", "-"))
