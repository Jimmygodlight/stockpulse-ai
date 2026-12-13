"""Offline checks for resuming a V4 run and publishing completed results."""

import io
import subprocess
import unittest
from contextlib import chdir, redirect_stdout
from datetime import date, datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from v4 import run


COMPLETED = datetime(2026, 12, 13, 15, 30, tzinfo=timezone.utc)


def example(qualified=True):
    val = dict(total_return=0.1, spy_return=0.08, drawdown=-0.15, win_rate=0.6, exceptional_rate=0.4)
    test = dict(
        val, total_return=0.12, trades=2, win_rate=0.5, exceptional_count=int(qualified),
        exceptional_rate=1.0 if qualified else None, exceptional_dates=int(qualified),
        exceptional_start="2025-01-09", exceptional_end="2025-01-09",
    )
    return dict(
        selected="growth-40", universe=502, start="2025-01-02", asof="2026-12-10", bps=5,
        runs=[dict(id="price-10"), dict(id="growth-40", horizon=40, validation=val, metrics=test)],
        trades=[dict(pnl=1, exceptional=qualified), dict(pnl=0, exceptional=False)],
        contact="private@example.org",
    )


class RunTests(unittest.TestCase):
    def test_overnight_resume_and_fresh_download(self):
        with TemporaryDirectory() as folder, chdir(folder):
            bars = Path("bars")
            bars.mkdir()
            today = date(2026, 12, 13)
            for end in ("bad", "2026-12-14"):
                (bars / f"SPY_{run.START}_{end}.csv").touch()
            self.assertEqual(run.cached_end(bars, today), today)
            for end in ("2026-12-10", "2026-12-12"):
                (bars / f"SPY_{run.START}_{end}.csv").touch()
            for fresh, end in [(False, date(2026, 12, 12)), (True, today)]:
                with (
                    patch.object(run, "datetime") as clock,
                    patch.object(run, "run_module") as module,
                    redirect_stdout(io.StringIO()),
                ):
                    clock.now.return_value = COMPLETED.astimezone(run.NY)
                    run.collect(fresh)
                    clock.now.assert_called_once_with(run.NY)
                    self.assertEqual(module.call_args_list[0].args[-1], end)
                    self.assertEqual("--refresh" in module.call_args_list[1].args, fresh)

    def test_summary_selected_metrics_and_privacy(self):
        text = run.summary(example(), COMPLETED, "Offline replay")
        for value in ("12.00%", "8.00%", "-15.00%", "50.00%", "100.00%", "1 / 2", "1 / 1"):
            self.assertIn(value, text)
        self.assertNotIn("private@example.org", text)

    def test_no_high_confidence_trades(self):
        text = run.summary(example(False), COMPLETED, "Offline replay")
        self.assertIn("No high-confidence trades", text)
        self.assertIn("—", text)

    def test_reject_inconsistent_trade_counts(self):
        result = example()
        result["trades"].pop()
        with self.assertRaises(ValueError):
            run.summary(result, COMPLETED, "Offline replay")

    def test_only_replace_marked_section(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "README.md"
            original = f"📸\n{run.BEGIN}\n\nold\n\n{run.END}\nFooter\n"
            path.write_text(original, encoding="utf-8")
            for _ in range(2):
                run.update_readme(path, "new")
                self.assertEqual(path.read_text(encoding="utf-8"), original.replace("old", "new"))
            for broken in ("", run.END + run.BEGIN, original + run.END, run.BEGIN + original):
                path.write_text(broken, encoding="utf-8")
                with self.assertRaises(ValueError):
                    run.update_readme(path, "new")
                self.assertEqual(path.read_text(encoding="utf-8"), broken)

    def test_failed_fit_cannot_publish(self):
        with TemporaryDirectory() as folder, chdir(folder):
            path = Path("README.md")
            prior = f"{run.BEGIN}\nprevious result\n{run.END}"
            path.write_text(prior)
            with (
                patch("sys.argv", ["v4.run", "--inputs", "prices.csv", "filings.csv", "--update-readme"]),
                patch.object(run, "run_module", side_effect=subprocess.CalledProcessError(1, "v4")),
                redirect_stdout(io.StringIO()),
                self.assertRaises(subprocess.CalledProcessError),
            ):
                run.main()
            self.assertEqual(path.read_text(), prior)
