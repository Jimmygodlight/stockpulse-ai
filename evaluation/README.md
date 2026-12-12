# Daily direction benchmark

The evening forecast asks whether a ticker's adjusted close will rise over the next
trading session. A tie counts as `NOT_UP`. AAPL, GOOGL, MSFT, NVDA and SPY contribute
one observation each per session. **The evidence does not support 70% accuracy for this task.**

## Evening results

The historical comparison starts with forecasts on January 2, 2025 and includes
outcomes through December 10, 2026. Models were selected using earlier years.
Each row below is a different prediction horizon. The training-period majority
was up at every horizon.

| Trading sessions ahead | Selected model | Calls | Accuracy | Majority | ROC-AUC |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1 | Logistic stack | 2,430 | 51.93% | 51.85% | 0.513 |
| 3 | Reversal | 2,420 | 54.38% | 54.21% | 0.529 |
| 5 | Pooled logistic | 2,410 | 54.94% | 54.77% | 0.512 |
| 10 | Reversal | 2,385 | 55.72% | 55.72% | 0.546 |

The one-day stack called up **2,428 times out of 2,430**. Its two other calls were
correct. Its log loss of 0.6935 was worse than the baseline's 0.6929. No forecasts
reached the 70% confidence cutoff. The validation-derived cutoff of 58.36% retained
only one test forecast, which was wrong. Confidence filtering can leave very little
evidence to evaluate.

The scikit-learn approximation of the original training window scored 51.03%.
Retraining the six original features and ticker on the longer history scored 52.06%,
slightly ahead of the selected ensemble. The original README reports 52.32% for
BigQuery ML on its own snapshot. Its data vintage and estimator differ from this run.
The 2025 period has already been examined, so these are retrospective results.

[One-day metrics for every model](next_day.csv) · [Snapshot hash and run settings](run.json)

## Separate update after the opening print

The update estimates whether today's close will exceed yesterday's close after
the market opens. It already knows part of that move. Its logistic regression
uses the stock and SPY opening gaps divided by their own prior 40-session
intraday volatility, plus the stock's previous standardized return.

| Calls | Observations | Coverage | Accuracy | Follow the opening gap on the same rows |
| --- | ---: | ---: | ---: | ---: |
| All | 2,430 | 100% | 67.00% | 66.79% |
| Confidence at least 70% | 896 | 36.87% | 81.36% | 81.36% |

The 896 selected calls span 371 dates. The rule “predict up if the opening
price is above the previous close” matched their accuracy. For the move
**from the open to the close**, the same calls were right just 47.10% of the time.
The gap has already occurred by the time these forecasts can be made.
[Opening metrics](opening.csv) include this diagnostic and the validation period.

## Reproduce the research

After installing the [local dependencies](../requirements-forecast.txt), run
from the repository root. The download end date is exclusive.

```bash
python download_history.py --start 2010-01-01 --end 2026-12-11 --output history.csv
python -m forecast history.csv --horizons 1 3 5 10
python -m forecast.opening history.csv
python -m unittest discover -v
```

- The Yahoo Finance chart download contained 140,614 daily records across 33 symbols.
  It adjusts open, high and low using the adjusted-close ratio. The 20 additional
  equities only augment training. QQQ, XLK, SMH, IWM, GLD, TLT, VIX and the
  10-year yield provide market context. SPY is both a target and the calendar.
  Confirm that all relevant sessions appear in SPY. Short context gaps use at most
  two prior sessions. Target gaps and missing post-warm-up features stop the run.
- Keep the original CSV locally. The provider can rate-limit requests or revise
  historical adjustments, including tiny changes that affect near-ties and tree fits.
  A local CSV with `date,ticker,open,high,low,close,volume` and adjusted prices also
  works. Supplying only the five targets changes the experiment.
- Each annual fit uses outcomes strictly before that year. Forecasts whose outcomes
  cross the end of the fold are excluded. The 2017 and 2018 predictions supply the
  first out-of-fold examples for a logistic stack. Its inputs are probabilities from
  the original-feature logistic, expanded logistic, pooled logistic, short-term
  reversal logistic and shallow boosted trees. Stacking uses earlier forecasts only.
- The 2019–2024 validation period chooses the classifier with the highest pooled
  accuracy, breaking ties by lower log loss. The majority baseline remains a separate
  benchmark. The test fit uses pre-2025 outcomes and stays fixed throughout testing.
  The filter uses the 90th percentile of validation confidence, defined as the larger
  class probability. Coverage on new dates can differ substantially from 10%.
- `results/<horizon>d/` includes validation and test probabilities, metrics,
  year and ticker breakdowns, and a separate latest refit. The latter uses labels
  strictly before the latest session and keeps the historical stack calibration.
  `forward/` preserves the first forecast saved for each date. Use a new output
  directory for each revised experiment. Record fresh predictions only after all
  bars including VIX are published. The downloader excludes the current New York
  date, so refresh before the next opening bell.
- For a new morning update use `python -m forecast.opening history.csv --gaps gaps.csv`.
  History must end on the prior session. Supply one row per target with columns
  `session,ticker,open_gap` for the next trading day. Use an ISO date and
  open divided by prior close minus one on the same corporate-action basis.
  A 1% gap is 0.01. The command writes `results/opening/latest.csv`.
- Confidence intervals use 2,000 circular bootstrap samples of 20 consecutive
  trading dates per block, grouping the tickers together. They approximate
  uncertainty in paired accuracy differences. Overlapping horizons, correlated stocks,
  selecting surviving companies and reusing observed periods limit generalization.
  No trade fills, transaction costs or profits are inferred from the classification scores.
