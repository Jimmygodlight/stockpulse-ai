# StockPulse V6.1 · Can earnings improve stock selection?

[Run on a VM](#run-on-a-vm) · [Expanded study](#rebuild-the-expanded-study) · [First paper forecasts](paper/README.md) · [Paper journal](#track-new-trades) · [Code](../../v61)

**V6.1 remains experimental.** Using reported earnings changed which stocks the strategy picked. On the original 502-stock dataset it won six more trades than V6 but earned less money. With 45 former index members added and dated index membership applied, V6.1 trailed both V4 and V6. SPY earned the highest cumulative return in both comparisons.

![Interactive V6.1 dashboard showing the expanded study and a separate comparison of full holdings](dashboard.png)

## Matched comparisons

The two local studies cover January 2, 2025 through December 11, 2026. Each starts with $10,000. Every strategy trades on the same SPY calendar at five basis points per side. The main comparison includes shorter holdings sold at the final close. The benchmark buys SPY at the first executable open and sells at the same final close.

| After trading costs | V6.1 | V6 | V4 | SPY |
| --- | ---: | ---: | ---: | ---: |
| 502 stocks · cumulative return | 17.77% | 18.89% | 17.73% | **22.28%** |
| Profitable trades | 52.02% | 51.61% | 51.61% | — |
| Maximum drawdown | −16.32% | −16.31% | −15.72% | −18.76% |
| 547 stocks · cumulative return | 14.07% | 16.77% | 16.54% | **22.28%** |
| Profitable trades | 51.27% | 51.61% | 51.61% | — |
| Maximum drawdown | −16.79% | −16.44% | −15.80% | −18.76% |

In the expanded test V6.1 and V6 shared 698 of 1,461 trades by stock and signal date. V6.1 won 749 trades and V6 won 754. The estimated return gap was −2.71 percentage points. A paired 95% interval from 2,000 resamples of 80-session blocks ranged from −6.25 to +0.26 points. These dates have been used in earlier experiments. The interval cannot account for selection across many variants, data revisions or omitted stocks.

**Why the older V6 figure is higher.** The earlier convention excluded signals without 40 sessions left, leaving cash idle. On those 1,344 full holdings the original panel returned 22.46% for V6.1, 23.24% for V6 and 21.59% for V4. The expanded panel returned 18.66%, 21.47% and 20.76% respectively. Including 117 shorter trades makes the headline comparison less dependent on that end-of-study cash position.

| Evidence | Original 502 stocks | Expanded 547 stocks |
| --- | --- | --- |
| Dashboard, download then open locally | [HTML](dashboard.html) | [HTML](expanded/dashboard.html) |
| Selection, returns, risk and cost sensitivity | [Report](report.json) | [Report](expanded/report.json) |
| Portfolio history | [CSV](curve.csv) | [CSV](expanded/curve.csv) |
| Rule and input hashes | [Policy](policy.json) | [Policy](expanded/policy.json) |

## Run on a VM

From the repository root, use the existing V5 snapshot, `bars/constituents.csv` and SEC `facts/` cache. Change the directory if your snapshot timestamp differs. The existing V5 virtual environment includes all dependencies for this run.

```bash
git pull --ff-only
.venv/bin/python -m v61 --snapshot results/v5-inputs/20261213T205745Z --sec
```

On a fresh installation follow the [environment setup](../../README.md#quick-start) and install `requirements-forecast.txt`. Use `python -m v61 --refresh --sec` for a new online snapshot. Enter your identifying SEC contact at the hidden prompt. The refresh downloads prices through the previous New York date and updates the shared filing cache. Keep a copy of your old inputs when you need exact reproducibility.

Each run prints a ZIP path under `results/v61/`. Download it before VM deletion. Open `dashboard.html` locally. Move the date slider to inspect returns or drawdowns. The ZIP also includes forecasts, individual trades, complete-horizon trades, portfolio history, a JSON report and a reusable rule. An optional `--output` path must be new. With no `--sec` or `--earnings`, the study skips the additional reported-earnings variants.

## Rebuild the expanded study

1. [Recover former members](../../v61/RESTORE.md) into `results/restored`. This also builds the seasonal EPS history.
2. [Convert consensus and archived analyst estimates](../../v61/CONSENSUS.md) to `results/consensus.csv`. The optional revision archive importer uses PyArrow.
3. [Score the two headline archives](../../v61/NEWS.md) into `results/archive-news.csv`. The optional Parquet adapter uses DuckDB.
4. Rerun all strategies on the expanded panel using the same dated membership mask.

```bash
python -m v61 --snapshot results/restored --historical \
  --earnings results/restored/earnings.csv \
  --events results/consensus.csv --events results/archive-news.csv
```

The expanded study used 2,177,642 price records, 33,575 financial reports and 27,836 seasonal earnings observations. The [historical membership table](../../v61/MEMBERSHIP.md) applies before rankings and model fits. Symbol coverage rose from 424 to 465 of 505 index members on the first 2022 session and from 464 to 486 of 503 on the first 2025 session. No recovered name became a 2025–26 trade. Its history can still change relative scores and model estimates. There are 45 distinct missing names across 2022–26, including delisted companies. Fixed sector labels and surviving price series still introduce bias.

**Event coverage is uneven.** The experiment matched 9,650 earnings surprises, 1,306 analyst revisions and 3,048 daily news scores to at least one eligible stock session. The revision archives cover only three dates during validation. The news sources have no 2024 observations. Strict lags prevent same-day use but cannot reconstruct the original publication history of revised archives. None of the event variants won selection. The published V6.1 rule uses [year-over-year earnings from SEC filings](../../v61/EARNINGS.md), independently of analyst expectations.

## How the experiment works

- **Selection.** V4 and V6 serve as fixed controls. V6.1 tests sector leadership, trend consistency, estimated win probability, a rolling regression of relative returns, reported earnings and optional market events. It uses only matured 40-session labels. A ticker must wait ten sessions before a new pick. Each daily group holds at most three stocks in distinct sectors.
- **Risk limits.** The first experiment used planned exposure caps of 2.5% per ticker and 20% per sector across 40 overlapping daily allocations. On the original panel those caps alone reduced validation return from 46.29% to 35.16%. We then tested each ranking with the caps and with V6 sizing alone. Market drift and unequal reinvested balances can move actual weights beyond planned targets. A 20% drawdown halt blocks new positions and leaves existing exits in place.
- **Decision rule.** The 2022–24 validation window requires 400 trades, positive net return, a drawdown smaller than 20% and no halt. Among qualifying V6.1 variants, the score is net return plus 0.10 times Sharpe plus 0.10 times the worst calendar-year return. Returns are fractions. Both panels selected reported EPS changes with V6 sizing. That rule earned 44.49% on the original validation data and 44.17% on the expanded data. V6 earned 46.29% and 43.29% respectively. The replay compares the selected challenger to both controls even when a control scores higher.
- **Calibration.** The model groups raw estimates in 2.5-point bands and averages observed win rates over the prior 756 matured signal dates, with one contribution per date and 126 units of prior weight on the raw estimate. Lower Brier scores are better. On completed holdings the score moved from 0.24955 to 0.24946 in the original study and from 0.24979 to 0.25043 in the expanded study. The evidence for improvement is mixed.
- **High confidence.** A cutoff at the 90th percentile of completed validation forecasts identified 51 expanded replay trades, with 33 wins (64.71%). Those picks cluster on 21 dates between April 9 and May 8, 2025. The expanded overall win rate on full holdings was 53.35%. Both rates fell short of the targets of 70% and 58% respectively.

The simulator charges proportional execution costs on both sides. It models fractional shares, no cash interest, no taxes and no separate market impact. Results are historical simulations. No strategy is automatically promoted.

## Track new trades

**Check the [December 16 forecasts](paper/README.md)** with `python -m v61.scorecard --refresh`. It values the frozen decisions without retraining or using an SEC account. V6 and V6.1 chose the same three positions. This single observation can compare probability estimates and V4 sizing, but it cannot establish a V6.1 return advantage.

### Record your own signals

The [original policy](policy.json) works with the standard price and SEC caches. Use the following once per US trading day **after midnight in New York and before the next 09:30 market open**, allowing time for collection. A complete newer snapshot can also be supplied with `--snapshot` after the close. The expanded rule needs an updated dated membership file for sessions after December 11.

```bash
python -m v61 --refresh --sec --policy evaluation/v6.1/policy.json --journal results/v61-paper
```

The recorder checks SPY sessions and positive-volume bars for active stocks since the locked date. For a standard snapshot it also checks the minimum number of equities when the original report is available. This count cannot detect a stock replaced by another symbol. An incomplete update stops before recording. Correct the source data and rerun within the capture window. For a changing universe use a policy trained with dated membership.

The rule stays fixed while the regressions update from newly completed outcomes. A refresh first checks for a timely SPY close. The journal accepts signals from 16:00 New York until the next scheduled open, stores the three portfolios together and preserves the first record on a rerun. Missed sessions stay in cash. Prior records determine cooldowns and exposure. The linked checksums catch accidental changes to earlier observations. Save the journal outside an expiring VM.

The summary distinguishes an estimate if all positions closed today from completed 40-session trades. Probability scores need completed holdings. Latest adjusted prices can change earlier valuations. Unexpected exchange closures may require a calendar update. This is a single-run paper tool. It never places brokerage orders or starts a background job.
