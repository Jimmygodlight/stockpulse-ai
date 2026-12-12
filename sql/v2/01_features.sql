-- After-close forecasts. Ignore today's bar to avoid partially downloaded sessions.
DECLARE validation_start DATE DEFAULT DATE '2024-01-01';
DECLARE test_start DATE DEFAULT DATE '2025-01-01';

ASSERT validation_start < test_start AS 'Validation must precede the test period.';

CREATE TEMP TABLE bars AS
SELECT ticker, date, open, high, low, close, volume
FROM `stockpulse.prices`
WHERE date < CURRENT_DATE('America/New_York')
  AND ticker IN ('AAPL', 'NVDA', 'MSFT', 'GOOGL', 'SPY');

ASSERT EXISTS (SELECT 1 FROM bars) AS 'Missing OHLCV history.';

ASSERT NOT EXISTS (
  SELECT 1 FROM bars GROUP BY ticker, date HAVING COUNT(*) > 1
) AS 'Duplicate price bars. Fix stockpulse.prices before training.';

ASSERT NOT EXISTS (
  SELECT 1 FROM bars GROUP BY date HAVING COUNT(DISTINCT ticker) <> 5
) AS 'Every date must have all five ticker bars.';

ASSERT NOT EXISTS (
  SELECT 1 FROM bars
  WHERE NOT COALESCE(open > 0 AND close > 0 AND high >= low AND low > 0 AND volume >= 0, FALSE)
) AS 'Invalid OHLCV values.';

CREATE OR REPLACE TABLE `stockpulse.stock_features_v2` AS
WITH sessions AS (
  SELECT date, ROW_NUMBER() OVER (ORDER BY date) AS session_id
  FROM bars WHERE ticker = 'SPY'
),
daily AS (
  SELECT b.*, session_id,
    close / LAG(close) OVER w - 1 AS ret_1d,
    close / LAG(close, 5) OVER w - 1 AS ret_5d,
    close / LAG(close, 20) OVER w - 1 AS ret_20d,
    open / LAG(close) OVER w - 1 AS overnight_gap,
    close / open - 1 AS intraday_return,
    (high - low) / close AS daily_range,
    LEAD(date) OVER w AS label_date,
    CAST(LEAD(close) OVER w > close AS INT64) AS up_next_day,
    LEAD(session_id) OVER w - session_id AS days_to_label,
    session_id - LAG(session_id, 49) OVER w AS lookback
  FROM bars AS b JOIN sessions USING (date)
  WINDOW w AS (PARTITION BY ticker ORDER BY date)
),
indicators AS (
  SELECT *,
    STDDEV_SAMP(ret_1d) OVER recent AS volatility_20d,
    AVG(close) OVER recent / AVG(close) OVER medium - 1 AS sma_gap_20_50,
    SAFE_DIVIDE(volume, AVG(volume) OVER recent) - 1 AS relative_volume,
    close / MAX(high) OVER recent - 1 AS distance_high_20d
  FROM daily
  WINDOW recent AS (PARTITION BY ticker ORDER BY date ROWS BETWEEN 19 PRECEDING AND CURRENT ROW),
         medium AS (PARTITION BY ticker ORDER BY date ROWS BETWEEN 49 PRECEDING AND CURRENT ROW)
)
SELECT
  s.ticker, s.date, s.label_date, s.up_next_day,
  s.ret_1d, s.ret_5d, s.ret_20d, s.volatility_20d, s.sma_gap_20_50, s.relative_volume,
  s.overnight_gap, s.intraday_return, s.daily_range, s.distance_high_20d,
  m.ret_1d AS spy_ret_1d, m.volatility_20d AS spy_volatility_20d,
  s.ret_5d - m.ret_5d AS excess_ret_5d,
  CASE
    WHEN s.label_date < validation_start THEN 'train'
    WHEN s.date >= validation_start AND s.label_date < test_start THEN 'validation'
    WHEN s.date >= test_start THEN 'test'
    ELSE 'purged'
  END AS sample_group
FROM indicators AS s
JOIN indicators AS m ON m.date = s.date AND m.ticker = 'SPY'
-- Require 50 consecutive SPY sessions and an outcome on the very next one.
WHERE s.lookback = 49 AND s.days_to_label = 1 AND s.relative_volume IS NOT NULL;

SELECT sample_group, ticker, COUNT(*) AS observations, MIN(date) AS first_date,
  MAX(label_date) AS last_outcome_date
FROM `stockpulse.stock_features_v2`
GROUP BY sample_group, ticker
ORDER BY first_date, ticker;
