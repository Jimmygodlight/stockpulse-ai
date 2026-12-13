# StockPulse V4 research report

**The selected portfolio matched the broad market to within three basis points.**
From January 2, 2025 through December 10, 2026, $10,000 grew to $12,194 in
simulation, compared with $12,197 for buy-and-hold SPY. These are cumulative USD
returns after 0.05% per side. SPY proxies the S&P 500. The results do not
establish a reliable advantage.

| Objective | Main result | Interpretation |
| --- | ---: | --- |
| 58–65% profitable trades | 53.62% | 719 of 1,341 stock trades won |
| 70% on exceptional trades | 73.02% | 46 of 63 won, concentrated in one month |
| Outperform SPY | 21.94% vs 21.97% | Missed by 0.027 percentage points |
| Drawdown below 20% | 15.72% | Within the historical limit |

[All strategies](metrics.csv) · [Execution costs](costs.csv) · [Snapshot and uncertainty](run.json)

## How much did financial statements help?

V3 earned 3.34% with a 53.03% trade win rate on these dates. V4 also changes
the holding period, risk budget, selection rules and market features. The more
informative comparison is with the V4 price-only control. At 40 sessions that
control earned 14.13% with a 52.65% win rate. Growth plus momentum earned
21.94%. The change includes the requirement to have usable accounts.

The selected strategy had a 0.74 annualised Sharpe ratio at a zero risk-free
rate and a profit factor of 1.52. It beat the SPY simulation with the same
allocation schedule (13.50%). At 10 basis points per side it earned 20.92%
versus 21.85% for holding SPY. This result is sensitive to costs.

## Why the 73% result needs caution

The high-confidence cutoff is the 90th percentile of scores for executed
validation trades. The resulting cutoff was approximately 0.644. Both the
score and the cutoff were fixed in meaning before examining the test trades.
Scores are linear estimates without probability calibration. All 63 qualifying
stock trades, or 4.70% of test trades, came from 21 signal dates between
April 9 and May 8, 2025. Positions shared market moves. In 2022–24 validation,
only 95 of 214 qualifying trades won (44.39%). The label identifies an
experimentally defined subset and does not imply dependable confidence.

The paired circular bootstrap uses 2,000 draws of 80-session blocks, retaining
all the trades that closed together. The approximate 95% interval for overall
win rate is 44.03–61.66%. For cumulative excess return it is −39.34 to +34.18
percentage points. The exceptional group spans too few distinct blocks for
a meaningful interval. These conditional intervals exclude selection uncertainty.

## Exploratory allocation change

After seeing the main results, we tested buying SPY with the unallocated part
of each active day's cash. This retains the original list of stocks, increases
market exposure and incurs extra trading costs. Its SPY positions count as
separate trades in the combined win rate. It is excluded from model selection.

| Spare allocation | End of simulation | Net return | All wins | Stock wins | Max drawdown |
| --- | --- | ---: | ---: | ---: | ---: |
| Cash | Full holding periods | 21.94% | 53.62% | 53.62% | 15.72% |
| Cash | Close remaining positions on final day | 18.69% | 51.78% | 51.78% | 15.72% |
| SPY | Full holding periods | 34.29% | 58.04% | 53.62% | 19.56% |
| SPY | Close remaining positions on final day | 29.13% | 55.26% | 51.78% | 19.56% |

The third row includes 306 profitable SPY trades out of 425. At 10 basis
points per side, combined wins decline to 57.64%. At 50 basis points the
drawdown stop trips and the return falls to −7.96%. The main simulation skips
new positions too late to finish their full holding period. The final-day
scenario allows opening those positions and shortens the last trades. Neither
end date convention represents a live portfolio continuing beyond the test.

[Allocation tests](sensitivities.csv) · [Earlier years](sensitivity_validation.csv) · [SPY variant costs](residual_costs.csv)

## Research design

1. **Source data.** The price snapshot has 502 US stocks plus SPY from 2015.
   HUBB failed the price integrity check. SEC Company Facts for 500 issuers
   produced 30,825 filing-date snapshots over 503 symbols before matching prices.
   Multiple share classes can share an issuer. The current index list and
   sectors introduce survivor bias despite filtering dates before index admission.
2. **Timing.** The parser uses US GAAP 10-K and 10-Q facts and amendments.
   Each day's signal uses filings strictly earlier than that date. Reports
   older than 185 days by publication or 270 days by fiscal period expire.
   Growth compares like durations year over year. ROA annualises available
   profit over ending assets. Missing inputs receive neutral rank contributions.
   Growth picks require both growth and ROA. Accounting differences, revised
   histories and corporate actions can affect comparisons.
3. **Fitting.** Two ridge regressions estimate net return and win probability
   from up to 1,260 rolling sessions. Coefficients update daily using only outcomes
   observed through that day's close. Training clips returns to ±40%. Trade
   accounting uses uncapped realised returns. Positive predicted net return
   and a win estimate of at least 0.50 are required for entry.
4. **Selection.** Four rankings times 10, 20 and 40 sessions yield 12 candidates.
   Growth plus momentum combines 60% trend, 30% sales growth and 10% quality.
   Quality combines profitability, margin and lower leverage. Candidates need
   positive return, at least 250 exits, drawdown below 20% and no halt during
   2022–24. The score is cumulative return as a fraction plus 0.25 times Sharpe.
   The winning strategy made 47.03% in validation with 56.52% wins and 11.18%
   drawdown. The 2025–26 data was previously examined in V3 research.
5. **Execution.** Each day rotates through independent cash allocations equal
   initially to total capital divided by the holding horizon. Up to three
   distinct sectors enter per day, with a per-ticker cooldown of a quarter
   of the holding period rounded down. Orders fill at the next open and exit
   at the scheduled close. Size per stock is capped at one third of that
   day's allocation, scaled down above 30% annualised volatility and halved when
   SPY is below its 200-session average. A 20% closing drawdown stops entries.
   Existing positions keep their exits, so realised drawdown can exceed 20%.
   No leverage, tax, FX, minimum ticket fees, idle cash yield or market impact
   is modelled.

## Run locally

Use Python 3.11 or 3.12. From the repository root, set the contact string to
your public organisation and contact address for the SEC User-Agent. The
[SEC developer page](https://www.sec.gov/about/developer-resources) describes fair access.

```bash
python -m pip install -r requirements-forecast.txt
python -m v3.universe --start 2015-01-01 --end 2026-12-11
python -m v4.fetch bars/constituents.csv --contact "Organisation contact@example.com"
python -m v4.fundamentals bars/constituents.csv facts --output filings.csv
python -m v4 us.csv filings.csv
python -m unittest discover
```

Open `results/v4/StockPulse.html` in a modern browser. The downloader end date
is exclusive. It caches constituent membership and price files. Company
Facts is cached per issuer. New downloads can differ from this study. See
[run.json](run.json) for the original input hashes. No paid API keys are needed.

For new paper observations, omit the price end date, add `--refresh` to
`v4.fetch`, rebuild filings, and run `python -m v4 us.csv filings.csv --record`
after verifying the latest bars and before the next open. Preserve the output
folder. This archives the first stock signal per date for later replay, excluding
the exploratory SPY variant. Use a separate folder for changed rules. The existing
V3 cloud deployment remains unchanged. No live orders are submitted.

## Resume and report

Run `python -m v4.run` from the repository root in the active Python
environment. On a Google Cloud VM, add `--gce` to label the run and include
the number of CPUs available to the process. The label is supplied by the
operator. No cloud credentials or instance metadata are read.

1. **Prices.** The runner reuses the most recent cached SPY end date for data
   starting in 2015, even after midnight in New York. It checks each ticker
   again, so the counter starts at zero. Only missing files need downloading.
   Invalid price ranges can exclude individual stocks. Check the final count.
2. **Filings.** At the hidden prompt enter your name or organisation and a
   contact email. The SEC receives this as part of the request header. It is
   excluded from the report. If a provider blocks access, wait and review
   its terms before retrying.
3. **Backtest.** V4 fits its regressions again using only outcomes known
   at each date. It exports a historical simulation and research signals.
   There is no permanent model checkpoint or broker connection.
4. **Review.** Each run gets a new directory under `results/v4-runs/`.
   Open `StockPulse.html` offline. Check `metrics.csv`, `trades.csv` and
   `latest.csv`. The final `summary.md` contains aggregate results suitable
   for sharing. An interrupted run does not publish a summary.

To fetch through the latest complete session and refresh cached SEC responses,
use `python -m v4.run --fresh`. The cached member list stays fixed.
To rerun an existing pair of CSVs without using the network, use
`python -m v4.run --inputs us.csv filings.csv`. Both commands produce a new
dashboard. The daily signal archive still uses the separate `--record` workflow
above.

### Publishing to GitHub

The README shows the last **published** run. GitHub cannot read a VM's
filesystem. Review `summary.md` and replace just the block between
`<!-- stockpulse:latest:start -->` and `<!-- stockpulse:latest:end -->`
in the root README through GitHub's editor. Keep both markers. Propose the
edit in a pull request.

Alternatively, add `--update-readme` to the run command to replace that
block locally on success. Review `git diff -- README.md` and submit only
the README change from an authenticated checkout. The runner never pushes,
uploads data, or changes GitHub settings. The banner, original study and
dashboard screenshot stay tied to the original research dates.

Save the dashboard and any CSVs you want to keep before deleting the VM.
