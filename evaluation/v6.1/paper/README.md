# First V6.1 paper forecasts

**Recorded December 16, 2026 at 16:35 New York time.** The [frozen decisions](2026-12-16.json) use the [original 502-stock rule](../policy.json) from [commit 22af0e6](https://github.com/Jimmygodlight/stockpulse-ai/commit/22af0e6b0b8d1203463525b4d4f5c054a1882356). They cover one signal date. No brokerage orders were placed.

| Stock | V4 allocation | V6 and V6.1 allocation | Raw win estimate | V6.1 calibrated estimate |
| --- | ---: | ---: | ---: | ---: |
| SN | 0.326% | 0.204% | 58.20% | 59.14% |
| PSX | 0.356% | 0.222% | 57.45% | 58.20% |
| WELL | 0.417% | 0.260% | 54.34% | 55.31% |
| **Total allocated** | **1.099%** | **0.686%** | | |

Allocations are percentages of starting capital. The JSON stores fractions of one day's budget, which is 1/40 of capital initially. V6 and V6.1 chose identical stocks and weights, so these trades alone cannot distinguish their returns. The probabilities differ. No pick cleared V6.1’s 64.41% high-confidence threshold from 2022–24 validation. Three stocks from one date provide little evidence about calibration.

## Check the outcome

From the repository root with the [Python environment](../../../README.md#quick-start) active, run the following on a laptop or VM.

```bash
python -m v61.scorecard --refresh
```

The simulated purchase uses the December 17 open. The scheduled exit is the close of February 16, 2027, assuming no unexpected exchange closures. Online checks use completed dates through yesterday in New York. The first interim valuation is due December 18 and the first full outcome February 17, subject to data availability. There is no background process. You can fetch the entire interval later.

- **Portfolio return** includes idle cash and the estimated cost of closing open positions. Fully invested SPY is shown separately.
- **Matched SPY** compares each completed trade with the same amount invested in SPY from its entry open to its exit close. The gap in percentage points is the sum of dollar gains above that benchmark divided by the total entry cost of completed trades. Both sides pay 0.05% on entry and exit. This comparison isolates stock selection when most capital is idle.
- **Win rate and probability scores** use completed 40-session trades only. A dash or JSON null means there is no observation. Use `--json` for Brier scores and the number of distinct high-confidence dates.

Without flags the command reads the local schedule offline. With `--refresh` it requests only SPY and the recorded tickers. With `--prices path/to/us.csv` it uses adjusted `date,ticker,open,close` data, including SPY from the signal date onward. It rejects missing holding prices and incomplete SPY calendars. It never writes to the journal. For your own [daily captures](../README.md#track-new-trades), add `--journal results/v61-paper` and, for another policy, `--policy path/to/policy.json` with its original `report.json` beside it.

## Input record

The original stock list and SEC inputs stayed fixed. Filings and seasonal earnings end December 11, so the forecasts omit any later filings. Refreshed Yahoo Finance prices cover 2,002,849 adjusted observations from January 4, 2010 through December 16, 2026. All 502 stocks and SPY have positive volume on December 14, 15 and 16. December 14 and 15 have no forecasts. Nothing was backfilled.

For ACN, AON, HAL, ETR, DE, NI, CPAY, TJX, WSM and UHS, the provider's preliminary December 16 daily range excluded the reported open. For each stock, the same provider's five-minute series had all 79 timestamps from 09:30 through the 16:00 closing print. Its first open and final close matched the daily values exactly. Only that day's high and low came from the intraday extrema. The model uses open, close and daily volume. Providers can revise historical data.

| SHA-256 | Digest |
| --- | --- |
| Adjusted price CSV | `784e959c0c45ece3c91f9d9875799dd6fe0085f7a81e81c373b18c0ab32f219e` |
| Filings CSV | `a88b93b32d9afae2198094dc76c397134de77638e0f1ffbdb726bb85f3d3810c` |
| Earnings CSV | `6f39de29d1a9752c6674119d208488b41b9a0ba348677016eeaaba50a6efe827` |
| [Original study](../report.json) | `8858c1dbfbf13f1a457b60adfdb2bc5922a437a6b04ec4cafdee31afb548b65a` |
| Frozen decision file | `f847f08dc51bf3fc7984c9c58fc03499e0638161a9c71fd8b7a593f072298c56` |
