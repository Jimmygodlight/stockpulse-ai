-- Use 'validation' to compare candidates. Freeze a model and cutoff before 'test'.
DECLARE group_to_score STRING DEFAULT 'validation';
DECLARE chosen_model STRING DEFAULT NULL;
DECLARE chosen_cutoff FLOAT64 DEFAULT NULL;

CREATE TEMP FUNCTION binary_loss(y INT64, p FLOAT64) AS (
  -LN(GREATEST(1e-12, IF(y = 1, p, 1 - p)))
);

ASSERT group_to_score = 'validation' OR (
  group_to_score = 'test' AND chosen_model IN ('logistic', 'boosted')
  AND chosen_cutoff BETWEEN 0.5 AND 1
) AS 'Specify validation, or test with a frozen model and confidence cutoff.';

CREATE TEMP TABLE scoring AS
SELECT * FROM `stockpulse.stock_features_v2` WHERE sample_group = group_to_score;

ASSERT EXISTS (SELECT 1 FROM scoring) AS 'Empty scoring period. Check the split dates.';

WITH predictions AS (
  SELECT 'logistic' AS candidate, ticker, date, up_next_day AS y,
    (SELECT prob FROM UNNEST(predicted_up_next_day_probs) WHERE CAST(label AS INT64) = 1) AS p
  FROM ML.PREDICT(MODEL `stockpulse.direction_logistic_v2`, TABLE scoring)
  WHERE group_to_score = 'validation' OR chosen_model = 'logistic'
  UNION ALL
  SELECT 'boosted', ticker, date, up_next_day,
    (SELECT prob FROM UNNEST(predicted_up_next_day_probs) WHERE CAST(label AS INT64) = 1)
  FROM ML.PREDICT(MODEL `stockpulse.direction_boosted_v2`, TABLE scoring)
  WHERE group_to_score = 'validation' OR chosen_model = 'boosted'
),
priors AS (
  SELECT ticker, AVG(up_next_day) AS ticker_p
  FROM `stockpulse.stock_features_v2`
  WHERE sample_group = 'train'
  GROUP BY ticker
),
pooled AS (
  SELECT AVG(up_next_day) AS pooled_p
  FROM `stockpulse.stock_features_v2`
  WHERE sample_group = 'train'
),
decisions AS (
  SELECT candidate, date, y, p, cutoff, pooled_p, COALESCE(ticker_p, pooled_p) AS baseline_p,
    GREATEST(p, 1 - p) >= cutoff AS called
  FROM predictions
  LEFT JOIN priors USING (ticker)
  CROSS JOIN pooled
  CROSS JOIN UNNEST(IF(group_to_score = 'validation',
    [0.50, 0.55, 0.60, 0.65, 0.70, 0.75], [chosen_cutoff])) AS cutoff
)
SELECT
  candidate, cutoff, COUNT(*) AS observations, COUNTIF(called) AS calls,
  COUNT(DISTINCT IF(called, date, NULL)) AS dates_called,
  AVG(CAST(called AS INT64)) AS coverage,
  SAFE_DIVIDE(COUNTIF(called AND p >= 0.5), COUNTIF(called)) AS fraction_called_up,
  AVG(IF(called, CAST((p >= 0.5) = (y = 1) AS INT64), NULL)) AS accuracy,
  AVG(IF(called, binary_loss(y, p), NULL)) AS log_loss,
  AVG(IF(called, CAST((pooled_p >= 0.5) = (y = 1) AS INT64), NULL)) AS pooled_accuracy,
  AVG(IF(called, CAST((baseline_p >= 0.5) = (y = 1) AS INT64), NULL)) AS ticker_accuracy,
  AVG(IF(called, binary_loss(y, baseline_p), NULL)) AS ticker_log_loss
FROM decisions
GROUP BY candidate, cutoff
ORDER BY candidate, cutoff;
