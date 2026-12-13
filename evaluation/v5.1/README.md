# StockPulse V5.1 · Research report

[Save the offline dashboard](https://raw.githubusercontent.com/Jimmygodlight/stockpulse-ai/main/evaluation/v5.1/dashboard.html) · [32 validation trials](validation.csv) · [Full metrics](report.json) · [Model manifest](model.json) · [Original V5](../v5/README.md)

Save the HTML file and open it locally. Switch between cumulative return and drawdown. Expand the sections for the latest watchlist, fee scenarios, candidate rankings and the last exit used in each tree fit.

![Net performance, maximum drawdown and uncertainty for four strategies](dashboard.png)

### What changed

V5.1 asks two separate questions. Can a stock make money after costs? How does it rank against peers? V5 could favor a stock that simply lost less than the rest of the market.

A daily ridge model now screens for positive estimated net return and a win estimate of at least 50%. Its training labels mature strictly before the prediction day. A tree model ranks relative returns. Validation chose an 85% growth and momentum score plus 15% XGBoost rank, with depth five. The growth score itself uses 60% price trend, 30% sales growth and 10% financial quality. The watchlist shows each component and the position size as a fraction of one daily allocation. Linear win estimates are uncalibrated.

### How much better was it?

The saved snapshot contains 502 equities plus SPY. All strategies use January 2, 2025 through December 10, 2026 and five basis points per side. Returns are cumulative. The V4 VM report on the homepage includes an extra session.

| Measure | Original V5 | V5.1 | V4 | Buy and hold SPY |
|---|---:|---:|---:|---:|
| Return after fees | 17.14% | 18.59% | 21.94% | 21.97% |
| Profitable trades | 52.87% | 53.62% | 53.62% | — |
| Maximum drawdown magnitude | 17.71% | 16.48% | 15.72% | 18.76% |

**Keep V4 as the reference.** V5.1 earned 1.45 percentage points more than V5 and won 10 more trades out of 1,341. The approximate 95% intervals for the differences span −10.97 to +11.30 points for return and −2.13 to +3.54 points for win rate. Both include zero. Only the drawdown goal was met.

- **High scores** won 195 of 348 trades across 272 signal dates. The frozen cutoff marked 25.95% of later trades, up from 10% in validation. High scores did worse than average in validation. The 56.03% replay win rate falls short of the 70% goal.
- **Forecast quality** was mixed. The Brier score was 0.2478 against 0.2496 from always forecasting the validation win rate. Lower is better. Across eligible stocks before screening, the mean daily Spearman rank correlation with future net returns was −0.017. The top fifth beat the bottom fifth by only 0.22 percentage points on average over 40 sessions.
- **Exposure matters.** SPY returned 12.27% using the strategy's daily allocation schedule. Buying and holding SPY earned 21.97%. The main simulation skips entries that cannot complete all 40 sessions. Allowing late entries and selling them on the final close reduced V5.1's return to 15.17%.
- **Uncertainty** uses 2,000 paired resamples of 80-session blocks, preserving overlapping exits and calendar alignment. The estimates condition on the realized strategies. They cannot remove selection bias, changing market conditions, historical constituent bias or repeated use of the replay dates.

## Run with your existing files

Use Python 3.11–3.13 from the repository root with the environment activated. Keep the complete V4 exports, including the pre-2022 history, in the repository root. The published model needs prices through at least December 10, 2026.

```bash
python -m pip install -r requirements-v5.txt
python -m v5 --load evaluation/v5.1
```

This loads the verified tree and recomputes the adaptive daily screen from the supplied history. It prints the ten highest-ranked candidates before portfolio limits. Add `--output new-watchlist.csv` for the full list. Old model folders such as `evaluation/v5` still use their original policy. Only load trusted models. Hashes detect changes to weights but cannot authenticate the manifest.

### Record new paper signals

```bash
python -m v5 --load evaluation/v5.1 --journal results/paper
```

This uses existing CSVs and needs a session **after** the saved model date. For new market data, add `--refresh` to the command. That downloads prices through the previous New York date, prompts privately for an SEC contact, refreshes company facts and writes separate CSVs under `results/v5-inputs/`. The original input CSVs stay in place. The local constituent list stays pinned. Refreshes use network access, provider quotas and additional disk space.

Run once per new session with updated inputs and the same dedicated folder. The journal keeps the first observation each day, warns about gaps and refuses mixed model versions. It starts with no prior picks, takes up to three distinct sectors and enforces ten sessions between picks of a ticker. Each run updates `outcomes.csv` with pending, closed and unavailable picks, including SPY over matching entry and exit dates. Outcomes are equally weighted per pick and can overlap. They do not represent a funded portfolio. No process runs continuously and no orders go to a broker.

### Retrain and compare

```bash
python -m v5 --jobs 6
```

Two workers are the default. Add `--refresh` if you need new inputs. You can also supply local files with `--prices` and `--filings` together. If LightGBM reports a missing libgomp.so.1 on Debian, install libgomp1. Each run creates a new folder and ZIP under `results/v5/`. Download the ZIP, journal and input CSVs separately before deleting a VM. The ZIP includes the model, diagnostics, trades, equity curves and dashboard. Training ends after one run. It leaves VM billing and GitHub unchanged.

## Reproduction notes

1. Inputs require the SPY calendar, positive adjusted prices and consistent membership metadata. Fundamentals must be filed before a signal. A late amendment to an older quarter cannot replace a newer report. Training, ranking and inference require eligible price history, return on assets and sales growth.
2. The 21 predictors add quarterly momentum, downside risk, volatility change and distance from a 63-session high to V5. Annual tree fits sample every tenth session in a window of up to 1,260 sessions. Each label uses next open to the 40th close after fees, clipped to ±40% and centered on the same-day eligible sample. The daily screen uses up to 1,260 matured signal dates and uncensored win indicators.
3. Validation spans 2022–24. The initial 16 trials combine XGBoost, LightGBM, CatBoost and an equal forecast blend with two depths (3, 5) and two fundamental blend weights (50%, 85%). A second pass tested a defensive variant of each with a 55% screen and a 20% low-volatility tilt. The CLI evaluates all 32. Reject halted strategies, fewer than 250 closed trades, nonpositive returns or drawdowns of 20% or worse. Maximize total return + 0.25 × Sharpe + 0.5 × worst calendar year + 0.5 × (win rate − 0.5), using fractions.
4. Selection and the high-score cutoff are locked before the replay. The validation winner earned 45.45% with 56.71% profitable trades. V5.1 carries ticker cooldown across the split like V4. Original V5 restarts it to reproduce its published results. The portfolio uses 40 independent daily allocations with volatility sizing and reduced exposure below SPY's 200-session moving average. A 20% drawdown halts new entries and cannot guarantee a loss cap.
5. The exported tree is a separate latest-date refit. Earlier annual forecasts never use those weights. This study uses today's surviving companies and sector classifications. Forward paper observations are needed before considering any change to the default.

Methods draw on [QuantConnect walk-forward optimization](https://www.quantconnect.com/docs/v2/writing-algorithms/optimization/walk-forward-optimization), [execution reality models](https://www.quantconnect.com/docs/v2/writing-algorithms/reality-modeling/key-concepts), [Microsoft Qlib rank evaluation](https://github.com/microsoft/qlib/blob/main/qlib/contrib/eva/alpha.py) and [scikit-learn probability diagnostics](https://scikit-learn.org/stable/modules/calibration.html). These are methodological references. This simulation assumes fractional shares, fixed fees and no market impact.
