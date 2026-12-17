"""Two decisions. Validation locks one research candidate. Replay gates paper use."""

from math import isfinite

LABELS = {
    "v6": "V6 volatility budget",
    "cash": "Dynamic cash allocation",
    "select": "Selective replacement",
    "combined": "Selective replacement and dynamic cash",
}
FEES = (5, 10, 20)


def reliable(row):
    return (
        not row["halted"]
        and row["unfilled"] == 0
        and row["stock_trades"] >= 400
        and row["drawdown"] > -0.20
        and isfinite(row["total_return"])
        and row["total_return"] > 0
    )


def choose(rows):
    """Compare continuous 2022–24 portfolios. Retain one diagnostic even on a veto."""
    reference = rows["v6"]
    scores = {}
    for key in LABELS:
        if key == "v6":
            continue
        trial = rows[key]
        advantage = min(
            trial[b]["total_return"] - reference[b]["total_return"] for b in ("5", "10")
        )
        winning_years = sum(
            trial["10"]["years"][y] > reference["10"]["years"][y]
            for y in ("2022", "2023", "2024")
        )
        scores[key] = {
            "min_gain": advantage,
            "years_ahead": winning_years,
            "qualified": advantage > 0
            and winning_years >= 2
            and all(
                reliable(trial[b]) and reference[b]["unfilled"] == 0
                for b in ("5", "10")
            ),
        }
    winner = max(scores, key=lambda k: (scores[k]["qualified"], scores[k]["min_gain"]))
    qualified = scores[winner]["qualified"]
    return {
        "qualified": qualified,
        "key": winner if qualified else "v6",
        "challenger": winner,
        "scores": scores,
    }


def promotion(selection, costs, intervals):
    """Choose the paper rule only. A successful replay cannot authorize real trades."""
    reasons = []
    if not selection["qualified"]:
        reasons.append("No alternative passed the 2022–24 validation rules.")
    if sorted(r["bps"] for r in costs) != list(FEES):
        reasons.append("The cost comparison is incomplete.")
    for row in costs:
        m = row["v7"]
        if row["v6"]["unfilled"] or not reliable(m):
            reasons.append(f"Risk, fills or stock sample failed at {row['bps']} bps.")
    for name in ("v6", "spy"):
        missed = []
        for row in costs:
            benchmark = row["spy"] if name == "spy" else row["v6"]["total_return"]
            if not row["v7"]["total_return"] > benchmark:
                missed.append(str(row["bps"]))
        if missed:
            reasons.append(
                f"V7 failed to beat {name.upper()} at {', '.join(missed)} bp per side."
            )
        lo, hi = intervals[name]
        if lo is None or hi is None or not (isfinite(lo) and isfinite(hi) and lo <= hi):
            reasons.append(
                f"Insufficient evidence for a return interval against {name.upper()}."
            )
        elif lo <= 0:
            reasons.append(
                f"The 95% interval for V7 minus {name.upper()} spans {100 * lo:+.2f} to {100 * hi:+.2f} pp."
            )
    return {
        "key": "v6" if reasons else selection["challenger"],
        "decision": "Keep V6" if reasons else "Eligible for paper testing",
        "reasons": reasons,
    }
