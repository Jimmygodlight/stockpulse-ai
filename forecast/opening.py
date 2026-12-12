"""Separate nowcast after the next open. The benchmark is the opening gap sign."""

import argparse
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression

from .features import TARGETS, build_features
from .metrics import metrics, paired_interval
from .models import BASELINE

FEATURES = ["scaled_gap", "market_gap", "prior_shock"]
CUTOFF = 0.70


def opening_features(panel, gaps=None):
    """Row t predicts close(t) > close(t-1) once open(t) is available."""
    prior = panel.loc[panel.ticker.isin(TARGETS)].copy()
    per_symbol = prior.groupby("ticker")
    prior["risk"] = per_symbol.intraday.transform(lambda x: x.rolling(40).std())
    prior["prior_shock"] = prior.shock
    if gaps is None:
        prior["session"] = per_symbol.date.shift(-1)
        prior["open_gap"] = per_symbol.gap.shift(-1)
        next_close = per_symbol.close.shift(-1)
        prior["up"] = (next_close > prior.close).astype(int)
        prior["intraday_up"] = (per_symbol.intraday.shift(-1) > 0).astype(int)
        prior = prior[prior.session.notna() & (per_symbol.cumcount() >= 40)].copy()
    else:
        # Only require the gap, never today's high, low, volume or close.
        gaps = gaps[["ticker", "session", "open_gap"]].copy()
        gaps["session"] = pd.to_datetime(gaps.session)
        if (
            len(gaps) != len(TARGETS)
            or set(gaps.ticker) != set(TARGETS)
            or gaps.session.isna().any()
            or gaps.session.nunique() != 1
            or gaps.session.min() <= prior.date.max()
            or (gaps.open_gap <= -1).any()
        ):
            raise ValueError("Expected one next-session opening gap for each target")
        prior = prior[prior.date == prior.date.max()].merge(gaps, on="ticker", validate="1:1")
    prior["scaled_gap"] = prior.open_gap / prior.risk
    spy = prior[prior.ticker == "SPY"].set_index("session")
    prior["market_gap"] = prior.session.map(spy.scaled_gap)
    if not np.isfinite(prior[FEATURES]).all().all():
        raise ValueError("Incomplete gaps or insufficient price variation")
    return prior


def score_open(train, score):
    if train.empty or score.empty or train.session.max() >= score.session.min():
        raise ValueError("Opening training dates must precede the scored sessions")
    model = LogisticRegression(C=0.1).fit(train[FEATURES], train.up)
    result = score[["date", "session", "ticker", "open_gap"]].copy()
    result[BASELINE] = train.up.mean()
    result["gap_sign"] = (score.open_gap > 0).astype(int)
    p = model.predict_proba(score[FEATURES])[:, 1]
    result["opening"] = p
    result["direction"] = np.where(
        np.maximum(p, 1 - p) < CUTOFF, "ABSTAIN", np.where(p >= 0.5, "UP", "NOT_UP")
    )
    if "up" in score:
        result[["up", "intraday_up"]] = score[["up", "intraday_up"]]
    return result


def historical(data, year, end):
    start = pd.Timestamp(year, 1, 1)
    # Match evening forecast dates, using the first open after each forecast.
    return score_open(data[data.session < start], data[(data.date >= start) & (data.session < end)])


def report(scores, cutoff):
    stats = metrics(scores, "opening", cutoff)
    subset = scores[np.maximum(scores.opening, 1 - scores.opening) >= cutoff]
    stats["gap_sign_accuracy"] = (subset.gap_sign == subset.up).mean()
    # A separate diagnostic: what if the same calls were used for the move
    # remaining after the open? This is not the fitted target.
    stats["open_to_close_accuracy"] = ((subset.opening >= 0.5) == subset.intraday_up).mean()
    return stats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prices", type=Path)
    parser.add_argument(
        "--gaps", type=Path, help="CSV with session,ticker,open_gap for the next open"
    )
    parser.add_argument("--output", type=Path, default=Path("results/opening"))
    args = parser.parse_args()
    raw = pd.read_csv(args.prices)
    panel = build_features(raw[raw.ticker.isin(TARGETS)])
    data = opening_features(panel)
    validation = pd.concat(
        [historical(data, y, pd.Timestamp(y + 1, 1, 1)) for y in range(2019, 2025)]
    )
    test = historical(data, 2025, data.session.max() + pd.Timedelta(days=1))
    args.output.mkdir(parents=True, exist_ok=True)
    rows = []
    for period, scores in [("validation", validation), ("test", test)]:
        scores.to_csv(args.output / f"{period}.csv", index=False)
        for cutoff in [0.50, CUTOFF]:
            rows.append(dict(period=period, **report(scores, cutoff)))
    table = pd.DataFrame(rows)
    table.to_csv(args.output / "metrics.csv", index=False)
    print(table.round(4).to_string(index=False))
    lo, hi = paired_interval(test, "opening", "gap_sign")
    print(f"95% block interval for accuracy gain vs gap sign: [{lo:.2%}, {hi:.2%}]")
    if args.gaps:
        today = opening_features(panel, pd.read_csv(args.gaps))
        predictions = score_open(data, today)
        predictions.to_csv(args.output / "latest.csv", index=False)
        print(predictions.to_string(index=False))


if __name__ == "__main__":
    main()
