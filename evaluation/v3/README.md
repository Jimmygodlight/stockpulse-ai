# StockPulse V3 research report

From January 2, 2025 through December 10, 2026, the strategy selected on 2022–24
validation earned **3.34%** in aggregate after costs. It won **53.03%** of
1,401 completed trades. A buy-and-hold position in SPY earned **21.97%**.
SPY with the strategy's daily position weights and time in the market earned
**3.79%**. The selected stocks added no measurable advantage in this comparison.

The drawdown from peak equity reached **17.18%**, below the 20% halt threshold.
Annualised daily Sharpe was 0.19 with zero risk-free rate. The gross profit
divided by gross loss on closed trades after fees was 1.08. Trade outcomes
overlap and share market exposure. They are correlated.

## Trading costs

The simulator charges a percentage of entry and exit value. The
[cost scenarios](costs.csv) keep the original orders and vary execution cost.
One basis point means 0.01% of the amount traded.

| Cost per side | Strategy | SPY with matching allocations |
| ---: | ---: | ---: |
| 0 bps | 4.16% | 4.61% |
| 5 bps | 3.34% | 3.79% |
| 10 bps | 2.53% | 2.98% |
| 20 bps | 0.94% | 1.37% |
| 50 bps | −3.70% | −3.29% |

## Model and selection

Three regularised regressions each estimate net return and the probability of a
positive trade after fees. Trend uses momentum, distance from recent highs and
volatility. Reversal uses gaps, intraday range, returns and volume shocks.
Regime uses market trend, volatility, correlation and relative returns.
The ensemble averages the three estimates. Linear probability estimates are
clipped to the unit interval and are uncalibrated. Each after-close refit uses
up to 756 sessions of examples with exits already observed. Training clips
extreme return labels at 15% times the square root of the holding period.
The portfolio simulation uses the full observed price changes.

The [30 comparisons](metrics.csv) cross two rankings, five holding periods and
three selection policies. Model rankings divide estimated return by 20-day
volatility. Momentum rankings divide the return from 252 to 21 sessions ago by
126-day volatility. Daily takes up to three stocks regardless of sign. Selective
and rare require positive estimated profit and win estimates of at least 52%
and 58% respectively. No qualifying names means no order. All positions are long.

The validation rule requires positive total return, at least 100 closed trades and
no drawdown halt. Highest Sharpe among qualifying runs selects the research
candidate. Selective momentum over 20 sessions returned 53.82% during validation,
with 58.30% winning trades and a 9.24% drawdown. Performance deteriorated materially
in the later period. The plain 20-session momentum strategy earned 6.39% in
testing, more than the filtered version.

[Initial trials](initial.csv) used equal allocation and the current stock list,
including pre-admission dates. No candidate qualified. The [second pass](volatility.csv)
restricted trading to post-admission dates, scaled exposure and ranked by
forecast per unit of risk. The later comparison added conventional momentum
after inspecting those results. Test dates were used during development, so
these figures are retrospective. Freeze the rule before collecting fresh
observations. A validation pick does not imply live readiness.

## Execution and limits

- Signals are computed after the close. Intraday enters the following open and
  exits that close. Overnight enters at the following close and exits the next
  open. The 5, 10 and 20 session strategies buy at the following open and exit
  at the close of session 5, 10 or 20. Positions without enough dates to complete
  their holding period are skipped in historical simulation.
- Capital rotates across independent equal starting allocations, one per holding
  day. Each can open three positions, each up to one third of its cash.
  Position weights target 18% annualised stock volatility without leverage.
  SPY below its 200-day average cuts new exposure by 75%. Idle cash earns zero.
  Existing exits remain in force after the 20% drawdown halt. Losses can exceed 20%.
- The four USD portfolio sizes scale proportionally with fractional shares.
  Execution excludes taxes, FX, market impact, interest and minimum fees.
  The SPY benchmark invests at the first available next open and liquidates at
  the final close with the same per-side fee.
- The [constituent list](https://github.com/datasets/s-and-p-500-companies)
  contains 503 current US securities. Yahoo Finance returned an invalid
  high/low range for HUBB, which was excluded. SPY and 502 stocks supplied
  1,451,122 adjusted daily bars from 2015. Today's survivors exclude past
  deletions. The admission-date filter cannot eliminate this bias.
- The data provider can revise prices, rate-limit downloads and change old
  adjustments. The local snapshot SHA-256 was
  `fd87f266dc1a627256a4c493045330bb4d2b9d5ebbc3987f4d441fb8ef8760c3`.
  The original constituent CSV SHA-256 was
  `dec7a7691f034865b70db563ef71850b546934c5ae9bf33055d20bf706b865f6`.
  Reuse cached snapshots for precise comparisons.

## Reproduce locally

From the repository root with Python 3.11 or 3.12, run

```bash
python -m pip install -r requirements-forecast.txt
python -m v3.universe --start 2015-01-01 --end 2026-12-11
python -m v3 us.csv
python -m unittest discover -v
```

The end date is exclusive. Open `results/v3/StockPulse.html` in a modern
browser. For a smaller development sample, pass `--limit 100` to the downloader.
The data cache pins the membership snapshot. Keep the full cache to reproduce
a run. A different snapshot or universe changes the results.

For paper tracking, refresh prices without a fixed end date and run
`python -m v3 us.csv --record --output results/paper` after price publication
and before the next entry. Check the latest date before recording. The local
folder retains the first signal for each observed date. On each rerun the
ledger replays completed cohorts from stored signals. Open cohorts count as
pending and are excluded from settled performance. Preserve the folder between
runs. No broker credentials or orders are involved.

The [optional Google Cloud job](../../deploy/README.md) produces separate private
snapshots. Each cloud run starts with an empty local filesystem. A continuous
paper ledger requires retaining the dated files in a persistent output folder.
