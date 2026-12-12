# BigQuery ML experiment

Run the numbered GoogleSQL scripts in order in the project containing
`stockpulse.prices`. Use daily adjusted OHLCV bars for AAPL, GOOGL, MSFT,
NVDA and SPY. This standalone path uses the existing price table and leaves
the original features and models intact. BigQuery queries and training may cost money.

1. **01_features.sql** replaces `stockpulse.stock_features_v2`. It uses
   features through the close to forecast whether the next SPY session's
   adjusted close is higher. It excludes today's data, incomplete 50-session
   windows and missing next-session outcomes. Check the counts and dates per
   ticker. By default training outcomes precede 2024, validation uses 2024
   and testing starts in 2025. Rows whose labels cross boundaries are
   marked `purged`. SPY supplies the calendar, so check it for missing dates.
2. **02_train.sql** replaces `stockpulse.direction_logistic_v2` and
   `stockpulse.direction_boosted_v2`. Both train on the same rows.
3. **03_evaluate.sql** compares both models on validation. A cutoff of 0.50
   means every forecast counts. Higher cutoffs keep only forecasts where
   the larger of the up and down model probabilities reaches the cutoff.
   These scores are uncalibrated. A 0.70 cutoff does not imply 70% accuracy.

Compare each model with the training-period pooled and per-ticker class
frequencies on exactly the same calls. Higher accuracy and lower log loss
are better. Check coverage, distinct dates, and the fraction predicted up.
No calls means accuracy is undefined. Several stocks on one date can move
together.

To score a fixed choice, set `group_to_score` to `'test'`, `chosen_model` to
`'logistic'` or `'boosted'`, and `chosen_cutoff` to the validated number.
The original project has already examined part of the default test period.
Treat it as a historical comparison. For fresh evidence, reserve later
unseen dates before running the pipeline. This experiment measures
directional accuracy. Estimating trade returns requires a separate backtest.
