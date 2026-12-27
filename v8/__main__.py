"""Rebuild a dated StockPulse dashboard locally or in the scheduled job."""

import argparse
import json
from pathlib import Path

from .feed import build

ROOT = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, default=Path("results/v8-inputs"))
    parser.add_argument("--journal", type=Path, default=Path("results/v8-journal"))
    parser.add_argument("--output", type=Path, default=ROOT / "public/data.json")
    parser.add_argument(
        "--refresh",
        action="store_true",
        help="Fetch adjusted prices and optionally new SEC ratios.",
    )
    parser.add_argument(
        "--record",
        action="store_true",
        help="Freeze the latest close before the next open.",
    )
    parser.add_argument(
        "--explain-with",
        choices=["openai", "gemini"],
        help="Opt into one external, potentially billable request for model notes.",
    )
    args = parser.parse_args()
    roster = ROOT / "roster.csv"
    if args.output.suffix.lower() != ".json":
        parser.error("Provide a .json feed path distinct from the source data.")
    if args.output.resolve().is_relative_to(args.journal.resolve()):
        parser.error("The JSON feed must be outside the write-once journal.")
    try:
        if args.refresh:
            from .refresh import refresh

            refresh(args.snapshot, roster, record=args.record)
        build(args.snapshot, roster, args.journal, args.output, record=args.record)
        if args.explain_with:
            from .notes import enhance

            enhance(args.output, args.explain_with)
        feed = json.loads(args.output.read_text(encoding="utf-8"))
        print(
            f"{feed['asof']} | {len(feed['stocks']) - 1} stocks | "
            f"{len(feed['picks'])} signals | {feed['paper']['closed']} closed | "
            f"{'recorded' if feed['paper']['recorded'] else 'preview'} | {args.output}"
        )
    except (OSError, RuntimeError, ValueError) as exc:
        parser.exit(1, f"StockPulse V8: {exc}\n")


if __name__ == "__main__":
    main()
