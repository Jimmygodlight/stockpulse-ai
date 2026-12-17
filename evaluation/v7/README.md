# StockPulse V7 · Should unused cash go into SPY?

[Run the study](#run-the-study) · [Results](#results) · [Stock selection](#what-changed) · [Decision rules](#what-it-takes-to-qualify) · [Source](../../v7)

**Keep V6 for the existing paper comparison.** Investing part of each day's unused budget in SPY improved cumulative returns by 1.01 percentage points on the original stocks and 1.10 points with historical membership. The extra exposure increased drawdown. Buying and holding SPY earned more on both datasets.

![Expanded study, return history and cost comparison](dashboard.png)

## Results

Each replay starts with $10,000 on January 2, 2025 and sells every open position at the December 11, 2026 close. All returns are cumulative after 0.05% per side unless specified. The comparison uses the same stocks, SPY calendar and transaction costs within each study.

| Dataset | V6 | V7 dynamic cash | SPY | V7 max drawdown | V7 stock win rate |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original 502 stocks | 18.89% | 19.91% | **22.28%** | −16.69% | 51.61% |
| 547 stocks with dated membership | 16.77% | 17.87% | **22.28%** | −16.70% | 51.61% |

The expanded V7 portfolio made $1,787 on the initial $10,000. Stocks contributed $1,670 and 283 SPY allocations contributed $117, rounded. V6 earned $1,677. V7 held the same 1,461 stock trades as V6, with slight differences in reinvested amounts. The approximate 95% interval for V7's gain over V6 spans −0.63 to +4.10 percentage points. The gain is uncertain.

| Expanded study | V6 | V7 dynamic cash | Fixed half of unused cash | SPY |
| --- | ---: | ---: | ---: | ---: |
| 0.05% per side | 16.77% | 17.87% | **22.52%** | 22.28% |
| 0.10% per side | 15.65% | 16.67% | 21.19% | **22.16%** |
| 0.20% per side | 13.43% | 14.30% | 18.56% | **21.91%** |

**Why the 22.52% result stays separate.** The fixed-half experiment had already been explored on these same dates. Its small lead at the lowest cost disappeared at the higher costs. Investing all unused cash in SPY triggered the drawdown halt on April 8, 2025 and ended at −6.66% in the expanded study. Neither fixed rule participates in model selection.

**Win rates.** Of the 1,461 stock trades, 1,344 completed all 40 sessions. The expanded V7 portfolio won 53.94% of those and 45 of 64 high-confidence trades (70.31%). Those 64 trades came from just 22 signal dates. They trailed the same dollars invested in SPY on matching dates by 6.20 percentage points per dollar invested. The threshold is the 90th percentile of estimated win probabilities on complete validation trades. High-confidence results are descriptive and do not establish a future success rate.

| Research files | Original 502 | Expanded 547 |
| --- | --- | --- |
| Interactive dashboard · download and open locally | [HTML](dashboard.html) | [HTML](expanded/dashboard.html) |
| Results and confidence intervals | [JSON](report.json) | [JSON](expanded/report.json) |
| Daily portfolio values | [CSV](curve.csv) | [CSV](expanded/curve.csv) |
| Daily allocation plans | [CSV](allocation.csv) | [CSV](expanded/allocation.csv) |
| Decision and input fingerprints | [JSON](policy.json) | [JSON](expanded/policy.json) |

## Run the study

The saved V5.1 snapshot and its Python environment are sufficient. No API key, fresh download or continuously running VM is needed. In an existing checkout, run the following from the repository root.

```bash
git pull --ff-only
.venv/bin/python -m v7 --snapshot results/v5-inputs/20261213T205745Z
```

Change the snapshot path if the folder has a different timestamp. For a fresh setup, follow the [Python setup](../../README.md#quick-start) and install `requirements-forecast.txt`. A snapshot contains `us.csv` and `filings.csv`. The original 502-stock run uses the saved 2010–2026 prices. The 547-stock comparison requires the [restored snapshot](../../v61/RESTORE.md) and its dated membership mask.

```bash
.venv/bin/python -m v7 --snapshot results/restored --historical
```

The bundled membership data ends after December 11, 2026. For a later restored snapshot, supply `--historical path/to/updated-membership.csv`. Keep input files outside source control. On an expiring VM download the printed ZIP in `results/v7/` and preserve your input snapshot before deletion.

Open `dashboard.html` from the extracted ZIP. The two trade ledgers include SPY purchases as separate rows. The stock win rate excludes those purchases. `allocation.csv` shows planned fractions of the daily budget before execution and any halt. `screen.csv` audits the separate stock filter, including the original ticker, forecast, replacement and rejection reason. `latest.csv` and `policy.json` describe the retained paper rule at the snapshot close. These files contain historical research signals. The command places no orders, starts no service and leaves the existing paper journal unchanged.

## What changed

1. **Dynamic cash allocation.** Like V6, the portfolio divides capital into 40 daily budgets. With stock orders present and SPY at or above its 200-session average, invest 50% of the unused daily budget in SPY if at least half of eligible stocks are above their 100-session averages and SPY's annualized 21-session volatility is at most 20%. Otherwise use 25% if breadth is at least 40% and volatility at most 25% under the same trend condition. Hold cash in all other cases. SPY uses the same next open, fees and exit as the stocks. Unfilled stock allocations stay in cash.
2. **Forecast relative to SPY.** Retain V6's net return and win estimates. A second rolling ridge model estimates 40-session excess return after costs and the probability of beating SPY over the same dates. It adds 63-session relative momentum and 126-session relative beta. Each daily fit uses up to 1,260 signal dates whose exits are already known. Training spreads are clipped to ±40 percentage points. Probability estimates shrink toward 50% with the weight of 40 neutral dates.
3. **Expected profit.** Each V6 sector slot can compare its original pick with up to three eligible same-sector alternatives ranked by the original growth score. Rank by the smaller of forecast net return above 0.50% and forecast excess return above 0.25%, multiplied by the proposed allocation. An alternative cannot increase the original allocation. Replacing a qualifying pick requires an improvement greater than 0.50% of the original slot's capital.
4. **Reject weak trades.** Both return hurdles must clear, and estimated chances of a profit and of beating SPY must each reach 50%. Enforce a ten-session cooldown per stock. A slot with no qualifying stock stays empty. In the expanded replay this screen kept 87 V6 signals, replaced 981 and rejected 393. It earned only 3.55% alone and 4.22% with dynamic cash. Both versions failed validation.
5. **Control promotion.** A separate decision selects the paper rule. Its checks are below. V4 remains the repository's default workflow.

## What it takes to qualify

**Validation from 2022 through 2024.** Test dynamic cash, the stock filter and their combination against V6. Each must beat V6 at both 5 and 10 basis points per side and in at least two of three calendar years at 10 bp. Require positive net return, at least 400 stock trades, drawdown smaller than 20%, no halt and no missed fills in either book. Rank qualifying candidates by the smaller cumulative improvement across the two costs. Ties with V6 retain V6. If none qualify, still report the strongest comparison for diagnosis.

Dynamic cash narrowly passed on the expanded sample. On the original sample it missed the 10 bp comparison by 0.05 percentage points, so V6 won validation there.

**Historical replay from 2025 onward.** The validation winner must also beat V6 and SPY after 5, 10 and 20 bp per side, pass the risk and fill checks, and have strictly positive lower bounds on both 95% return-gap intervals at 5 bp. Only a qualifying challenger is eligible for paper testing. All other runs retain V6. This decision never authorizes live trading.

The intervals resample 2,000 sets of paired 80-session blocks. They cannot correct for repeated research on the same dates or missing stocks. The expanded panel recovers 45 former members, with another 45 symbols missing at some point during 2022–26. Prices and filings may be revised. The simulator assumes fractional shares, zero interest on idle cash, no taxes and proportional fees without a separate market impact model. A 20% drawdown stops new entries while existing positions continue to their exits. Losses can exceed 20%.
