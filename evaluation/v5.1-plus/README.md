# StockPulse V5.1+ · Does a larger sample help?

[Offline dashboard](https://raw.githubusercontent.com/Jimmygodlight/stockpulse-ai/main/evaluation/v5.1-plus/dashboard.html) · [Validation data](validation.csv) · [Replay report](report.json) · [Experimental model](model.json) · [Original V5.1](../v5.1/README.md)

**Keep V5.1 for paper research.** The expanded model had a slightly higher validation score but won 15 fewer trades in the later replay. The baseline remained ahead on two snapshots of the same previously studied period. The regular V5.1 command and saved weights are unchanged.

![Returns, exposure, training coverage and paired uncertainty](dashboard.png)

## January 2, 2025 through December 10, 2026

Every row compares strategies on the same input file, dates and simulated costs of 0.05% on each side. Profitable trades use positive net profit. The percentages below are cumulative net returns and trade win rates.

| Price snapshot | V5.1 return | Expanded return | V5.1 wins | Expanded wins |
|---|---:|---:|---:|---:|
| Refreshed history from 2010 | 20.21% | 14.75% | 53.91% | 52.80% |
| Earlier history from 2015 | 18.59% | 16.51% | 53.62% | 52.72% |

The second row is a sensitivity check using the same two locked policies on the original file. All 1,451,122 original symbol and date pairs were present in the refresh. Adjusted prices differed across downloads. The median absolute relative close change was under 0.00001%, with a maximum of about 0.74%. Small input changes can alter tree splits, rankings and subsequent cooldowns. Compare policies on identical files and keep the original CSVs.

On the refreshed file, the expanded model's maximum drawdown was 16.85% versus 16.48% for V5.1. SPY earned 21.97%. The high-score subset won 54.59% of 403 trades. That cutoff identified 30.05% of trades, up from 10% during validation. A high score does not represent a calibrated probability.

The paired 95% block bootstrap intervals for the differences cover −15.53 to +3.83 percentage points for returns and −4.70 to +2.59 points for win rate. These results do not establish a reliable advantage for either model. Today's index membership introduces survivorship bias, and repeated use of these dates limits conclusions about future performance.

## What entered the experiment

- **2,000,837 daily bars** for 502 stocks plus SPY on 4,261 sessions starting January 4, 2010. The additional history contributed 549,715 rows. There are no synthetic price rows.
- **30,825 SEC snapshots** in the input file. Only information filed strictly before the signal date for eligible stocks can enter a forecast. New measures cover changes in sales growth, changes in margins and filing age.
- **17,044 ETF closes** across QQQ, IWM, TLT and GLD. Exact SPY session alignment is required. The model tests relative momentum and stock exposure to equity, bond and gold trends.
- **Four market features** measure relative volume, signed trading volume, intraday range and the location of the close within the range. Missing observations contribute a neutral rank.

### How selection worked

All seven runs shared V5.1's 40-session horizon, 85% fundamental momentum and 15% XGBoost rank, daily profitability screen, sector limits and trading costs. We first tested denser inputs and longer histories. After inspecting validation, we added two targets based on whether trades made money. All variants were compared on 2022–24, before the later replay. The score rewards net returns, Sharpe, the worst calendar year and win rate. See [selection rules](../../v5/research.py) and [training variants](../../v5/expansion.py).

| Training variant | Features | 2024 fit rows | Validation return | Validation wins |
|---|---:|---:|---:|---:|
| V5.1, every tenth session | 21 | 48,135 | 46.20% | 57.08% |
| Daily | 21 | 481,663 | 44.92% | 57.22% |
| Long history | 21 | 994,051 | 42.69% | 56.85% |
| Long history with volume, range and SEC changes | 28 | 994,051 | 38.43% | 56.29% |
| Same with four ETFs | 33 | 994,051 | 39.78% | 55.54% |
| **Daily win target** | **21** | **481,663** | **45.81%** | **56.76%** |
| Long win target | 21 | 994,051 | 43.55% | 55.82% |

The selected variant uses the previous 1,260 sessions and the original 21 features. The extra years and ETF inputs were evaluated in other variants. Daily training assigns one tenth of the original weight per observation. In long-history variants, observations beyond the rolling window decay with a 1,260-session half-life. The win target is the after-cost win indicator minus that day's eligible peer mean. Its forecast is a relative signal.

Each annual replay fit uses completed trades whose exits strictly precede the first signal. The final tree was fitted separately for future watchlists with 533,260 examples across 1,220 signal dates versus 53,291 examples in the original schedule. Overlapping labels share market moves. Ten times the rows does not mean ten times the independent evidence.

## Run locally or on a VM

From the repository root with the virtual environment active, install the dependencies and run the comparison on existing V4 exports.

```bash
python -m pip install -r requirements-v5.txt
python -m v5 --expand --jobs 2
```

This uses the complete available history in us.csv and filings.csv. Without ETF data it skips the ETF variant. Use the following to fetch from 2010, update the SEC cache and include all four ETFs. The SEC contact prompt hides your typing. The refresh requires network access, disk space and time. Existing input CSVs stay in place.

```bash
python -m v5 --expand --refresh --jobs 6
```

### Restart after the downloads finish

Use the timestamped folder printed by the refresh. Replace `TIMESTAMP` with your folder name.

```bash
python -m v5 --expand --snapshot results/v5-inputs/TIMESTAMP --jobs 6
```

This restarts training using the saved prices, SEC filings and optional ETF data. It makes no network requests. The CSV reader rechecks apparent high or low violations using full precision. A genuine violation still stops training and identifies the symbol, date and prices. Each run exports a separate research ZIP. Keep the inputs under results/v5-inputs separately. Changing vendor data can change the selected variant.

The original model and the experimental snapshot can also rank existing inputs without repeating the data comparison.

```bash
python -m v5 --load evaluation/v5.1
python -m v5 --load evaluation/v5.1-plus
```

Both published models require data through December 10, 2026 or later. An ETF variant from another run also needs `--context`. Only load trusted models. Use separate paper journals for different models. None of these commands places live orders.
