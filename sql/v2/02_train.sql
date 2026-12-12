-- These jobs incur BigQuery ML charges. Never include dates or partition IDs as features.
CREATE OR REPLACE MODEL `stockpulse.direction_logistic_v2`
OPTIONS (
  model_type = 'LOGISTIC_REG',
  input_label_cols = ['up_next_day'],
  data_split_method = 'NO_SPLIT',
  l2_reg = 1.0,
  max_iterations = 50
) AS
SELECT * EXCEPT (date, label_date, sample_group)
FROM `stockpulse.stock_features_v2`
WHERE sample_group = 'train';

CREATE OR REPLACE MODEL `stockpulse.direction_boosted_v2`
OPTIONS (
  model_type = 'BOOSTED_TREE_CLASSIFIER',
  input_label_cols = ['up_next_day'],
  data_split_method = 'NO_SPLIT',
  max_iterations = 80,
  max_tree_depth = 3,
  learn_rate = 0.05,
  subsample = 0.8,
  colsample_bytree = 0.8,
  l2_reg = 2.0,
  early_stop = FALSE
) AS
SELECT * EXCEPT (date, label_date, sample_group)
FROM `stockpulse.stock_features_v2`
WHERE sample_group = 'train';
