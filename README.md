# StockPulse AI

**Multi-Agent Quantitative Stock Research & Machine Learning System**

A Google Cloud-based financial research prototype integrating **Gemini, BigQuery, BigQuery ML, Python and Google Agent Development Kit (ADK)**.

## V4 · Fundamental growth and momentum

**73.02% of V4’s high-confidence trades were profitable after costs** in the
historical test from January 2, 2025 through December 10, 2026. The strategy
combined stock prices with previously published SEC reports and held each
position for 40 trading sessions.

| V4 test group | Profitable trades | Win rate |
|---|---:|---:|
| All closed trades | 719 of 1,341 | 53.62% |
| High-confidence subset | 46 of 63 | **73.02%** |

The high-confidence subset covered only 4.70% of trades. All 63 signals came
from 21 trading dates between April 9 and May 8, 2025. The same rule won
44.39% of trades in 2022–2024 validation, so the higher rate may not persist.

The portfolio returned **21.94%** after fees versus **21.97%** for SPY.
Maximum drawdown was **15.72%**.

[Research report and local setup](evaluation/v4/README.md) · [All 12 comparisons](evaluation/v4/metrics.csv)

![StockPulse V4 strategy dashboard](evaluation/v4/dashboard.png)

## V3 · US equity research terminal

Compare 30 long-only strategies with a daily rolling refit, transaction costs,
simulated portfolio values, drawdown stops and an interactive stock ranking.
The [V3 report](evaluation/v3/README.md) covers 502 stocks and documents the
research limitations. The selected strategy returned **3.34%** after costs
versus **21.97%** for SPY in the historical test. Paper trading only.

```bash
python -m pip install -r requirements-forecast.txt
python -m v3.universe
python -m v3 us.csv
```

Open `results/v3/StockPulse.html` for a portable dashboard. Add `--record`
to the last command to keep dated signals for paper tracking.
The local pipeline needs no paid cloud services. See [private cloud setup](deploy/README.md)
for optional scheduled runs.

## Run the V2 forecast locally

The [V2 evaluation](evaluation/README.md) compares the original feature set, expanded models
and simple prediction rules on identical dates. The selected evening model scored **51.93%**
on 2,430 next-day outcomes. The always-up rule scored **51.85%**.
The separate opening update uses later information. Neither experiment establishes a trading advantage.

From the repository root with Python 3.11 or 3.12, preferably in a virtual environment, run

```bash
python -m pip install -r requirements-forecast.txt
python download_history.py --output history.csv
python -m forecast history.csv
python -m unittest discover -v
```

Open `results/1d/metrics.csv` for coverage and baseline comparisons, and
`results/1d/latest.csv` for the latest research probabilities. These commands work without
Google Cloud and leave the existing BigQuery dataset untouched. See the
[optional BigQuery ML upgrade](sql/v2/README.md) to train in the cloud.

## Overview

StockPulse AI investigates historical equity-price behaviour, evaluates systematic trading strategies, and examines whether machine-learning models can predict next-day stock-price direction.

The system combines database-driven quantitative analysis with specialised AI research agents.

## Multi-Agent Architecture

Four specialist agents are coordinated by the main StockPulse AI agent.

| Agent | Responsibility |
|---|---|
| Market Data Analyst | Historical prices, SQL, returns, volatility and indicators |
| Strategy Researcher | Trading strategy development and backtesting analysis |
| Risk Auditor | Research validation, financial risks and methodological weaknesses |
| ML Forecasting Researcher | Evaluation of machine-learning stock-direction models |

## Technology Stack

- **Cloud:** Google Cloud, BigQuery, BigQuery ML
- **AI:** Gemini, Google ADK, Agent Studio
- **Programming:** Python, SQL
- **Libraries:** Pandas, NumPy, yfinance
- **Tools:** BigQuery MCP, Google Search

## Features

- Historical OHLCV price ingestion for AAPL, NVDA, MSFT, GOOGL and SPY
- SQL-based financial analysis
- Daily returns and moving-average indicators
- Historical volatility analysis
- 20-day/50-day moving-average strategy backtesting
- Buy-and-hold benchmarking
- Strategy risk assessment
- ML-based next-day direction classification
- Chronological training, validation and testing

## Quantitative Strategy Backtesting

Implemented a historical moving-average trading strategy with:

- 20-day and 50-day moving averages
- Delayed signal execution assumptions
- Illustrative 0.05% transaction cost per position change
- Strategy and buy-and-hold return comparisons
- Sharpe ratio and maximum drawdown calculations

Results are stored in Google BigQuery.

**Status:** Backtest result table created; independent numerical verification remains outstanding.

## Original BigQuery ML Experiment

### Objective

Predict whether the next trading day's adjusted closing price will be higher than the current day's close.

### Models

1. Logistic Regression
2. Boosted Tree Classifier

### Input Features

- One-day return
- Five-day momentum
- Twenty-day momentum
- Twenty-day rolling volatility
- Moving-average ratio
- Relative trading volume

### Validation Results

These tables measure next-day direction accuracy for the original BigQuery models.
The [V4 results](evaluation/v4/README.md) measure profitability after trading costs.

1,155 validation observations.

| Metric | Logistic Regression | Boosted Trees | Baseline |
|---|---:|---:|---:|
| Accuracy | 56.19% | 52.21% | 57.40% |
| ROC-AUC | 0.5051 | 0.4867 | — |
| Log Loss | 0.6907 | 0.6954 | 0.6857 |
| F1 Score | 0.7082 | 0.6402 | — |

### Final Holdout Test — Logistic Regression

| Metric | Result |
|---|---:|
| Accuracy | 52.32% |
| Precision | 52.68% |
| Recall | 95.44% |
| F1 Score | 0.6789 |
| ROC-AUC | 0.5104 |
| Log Loss | 0.6921 |

### Findings

Neither machine-learning model outperformed the majority-class baseline on validation accuracy or log loss.

The logistic regression model achieved slightly better validation performance than boosted trees but demonstrated weak directional discrimination on the final holdout set.

**Conclusion:** The experiment demonstrates a reproducible financial machine-learning workflow, not a reliable stock-price forecasting advantage.

## Repository Files

- `agent.py` — Multi-agent Google ADK configuration
- `load_prices.py` — Historical market-data ingestion
- `backtest.py` — Moving-average strategy backtesting
- `sql/features.sql` — Financial feature engineering
- `sql/logistic.sql` — Logistic regression training
- `sql/boosted.sql` — Boosted-tree training
- `sql/evaluation.sql` — ML model evaluation
- `test_baseline.sql` — Test-period baseline calculation
- `requirements.txt` — Python dependencies

## Setup

1. Create a Google Cloud project and BigQuery dataset named `stockpulse`.
2. Configure Google Cloud authentication and the `GOOGLE_CLOUD_PROJECT` environment variable.
3. Install Python dependencies using `pip install -r requirements.txt`.
4. Execute the price-ingestion script.
5. Run the backtesting and ML SQL pipelines in the required sequence.
6. Configure the BigQuery MCP connection with appropriate IAM permissions.
7. Test the exported ADK agent configuration in a supported Google Cloud environment.

The Python agent requires Google Cloud authentication and access to the configured MCP server. Successful execution in a new environment has not yet been verified.

## Evaluation and Limitations

- BigQuery read-only tool execution: verified
- Agent delegation: partially verified
- Multi-agent end-to-end response:

## License

StockPulse AI is available under the [MIT License](LICENSE).
