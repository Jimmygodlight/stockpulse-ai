"""Offline tests for the Yahoo chart importer."""

import io
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import date, datetime, timezone
from pathlib import Path
from unittest.mock import patch

import pandas as pd

import download_history as history


def chart():
    return {
        "chart": {
            "result": [
                {
                    "meta": {"symbol": "ABC"},
                    "timestamp": [
                        int(datetime(2023, 1, day, 15, tzinfo=timezone.utc).timestamp())
                        for day in (3, 4, 5)
                    ],
                    "indicators": {
                        "quote": [
                            {
                                "open": [8, 11, 16],
                                "high": [10, 14, 17],
                                "low": [7, 10, 14],
                                "close": [10, 12, 15],
                                "volume": [100, 0, 300],
                            }
                        ],
                        "adjclose": [{"adjclose": [5, 12, None]}],
                    },
                }
            ],
            "error": None,
        }
    }


class DownloadTests(unittest.TestCase):
    def test_adjustment_and_exclusive_end(self):
        frame = history.parse_chart(chart(), "ABC", date(2023, 1, 3), date(2023, 1, 4))
        self.assertEqual(list(frame.columns), history.COLUMNS)
        self.assertEqual(frame.values.tolist(), [[date(2023, 1, 3), "ABC", 4, 5, 3.5, 5, 100]])

    def test_skips_null_adjustments_and_keeps_index_volume(self):
        with redirect_stderr(io.StringIO()):
            frame = history.parse_chart(chart(), "ABC", date(2023, 1, 4), date(2023, 1, 6))
        self.assertEqual(frame.date.tolist(), [date(2023, 1, 4)])
        self.assertEqual(frame.volume.tolist(), [0])

    def test_rejects_duplicate_sessions(self):
        payload = chart()
        timestamps = payload["chart"]["result"][0]["timestamp"]
        timestamps[1] = timestamps[0]
        with self.assertRaisesRegex(ValueError, "duplicate"):
            history.parse_chart(payload, "ABC", date(2023, 1, 3), date(2023, 1, 5))

    def test_cli_excludes_today_and_preserves_last_snapshot_on_error(self):
        frame = history.parse_chart(chart(), "ABC", date(2023, 1, 3), date(2023, 1, 4))
        with tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()):
            output = Path(folder) / "history.csv"
            args = ["--end", "2099-12-31", "--output", str(output), "--tickers", "abc"]
            with patch.object(history, "download", return_value=frame) as mock_download:
                history.main(args)
                mock_download.assert_called_once_with(
                    "ABC", date(2010, 1, 1), datetime.now(history.NY).date()
                )
            self.assertEqual(pd.read_csv(output).ticker.tolist(), ["ABC"])
            original = output.read_bytes()
            with patch.object(history, "download", side_effect=[frame, OSError("network")]):
                with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                    history.main(args + ["XYZ"])
            self.assertEqual(output.read_bytes(), original)
