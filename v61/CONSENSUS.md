# Earnings surprises and analyst revisions

The optional converter creates a local [event CSV](../v6/EVENTS.md) for V6.1. Keep a copy of each input as it was originally available. An earnings surprise compares the reported EPS with the preannouncement consensus. A forecast revision compares two estimates for the **same fiscal quarter**.

## Reproduce the historical inputs

Use your saved snapshot's `us.csv` or the larger [restored universe](RESTORE.md). The following command requests the [Nasdaq earnings calendar](https://www.nasdaq.com/market-activity/earnings) for each completed SPY session in the snapshot from November 1, 2021. It takes several minutes on first use. Check the provider's terms before downloading. Use a provider you have access to if public access changes.

```bash
python -m v61.consensus --calendar results/restored/us.csv --cache results/earnings-cache --output results/surprises.csv
```

The cache saves daily responses from `https://api.nasdaq.com/api/calendar/earnings?date=YYYY-MM-DD`. Retry with the same cache after a network interruption. Once written, each daily file stays fixed. Choose a fresh cache directory to study revisions. Preserve your original. Each output CSV also needs a new file name.

- The converter checks the returned date and requires a reported EPS, a forecast and at least one contributing estimate. It skips forecast-only rows, including ones that show last year's result.
- A calendar date alone cannot establish when a result was known. The importer assigns the end of the next New York calendar day. The ranking code waits until a strictly later trading date. That lag cannot eliminate corrections to a retrospective calendar, ticker reuse or the risk of revised consensus figures.
- In the December 11, 2026 snapshot, the original 502-stock panel had 9,894 complete comparisons across 500 stocks. The restored 547-stock panel had 10,796 across 545 stocks with 131 incomplete observations skipped. These are source counts before membership and eligibility filters.

## Add the three archived revision snapshots

These public [September 2023](https://huggingface.co/datasets/chuyin0321/eps-trend-stocks) and [February and March 2024](https://huggingface.co/datasets/jwigginton/eps-trend-sp500) archives contain old and revised current-quarter EPS estimates. Only the optional Parquet import requires PyArrow. The examples pin exact public revisions. Review the source terms for your use and keep vendor files local.

```bash
python -m pip install pyarrow
mkdir -p results/trends
curl -fLsS https://huggingface.co/datasets/chuyin0321/eps-trend-stocks/resolve/99109b07b8f3aac9f4067a286cf87180b890d786/data/train-00000-of-00001-b7802b4844e58672.parquet -o results/trends/2023-09-07.parquet
curl -fLsS https://huggingface.co/datasets/jwigginton/eps-trend-sp500/resolve/424bab5e3ab65dba631139b35bf94e512a3f0622/data/train-00000-of-00001.parquet -o results/trends/2024-02-26.parquet
curl -fLsS https://huggingface.co/datasets/jwigginton/eps-trend-sp500/resolve/7d8e17e45efdb85616d7016b23daa303a82533c2/data/train-00000-of-00001.parquet -o results/trends/2024-03-11.parquet
python -m v61.consensus --calendar results/restored/us.csv --cache results/earnings-cache \
  --trends results/trends/2023-09-07.parquet --trends results/trends/2024-02-26.parquet \
  --trends results/trends/2024-03-11.parquet --output results/consensus.csv
```

Each SHA-256 digest pins a file to its observation and publication dates. The March file also contains February observations. Only the newly reported date from each archive is used. The converter compares `current_estimate_current_qtr` to `30_days_ago_current_qtr` on that same row. It discards stale quarter months, missing estimates and ambiguous zeros. Availability is the end of the later of the archive publication date and the day after observation, in New York.

The three snapshots yielded 2,114 pairs across all archive symbols. Of these, 1,317 pairs matched 479 restored symbols before eligibility filters. **These archives cover three dates only, all in validation.** There are no analyst revision observations from this source in the 2025–26 replay. The reports cannot establish a repeatable benefit from analyst revisions. Continuous testing requires a regularly archived forecast feed.

## Import dated forecasts from your own source

Supply files with these headers. The rows below are fictional. Use a consistent EPS basis, currency, share adjustment and forecast provider. Set `available_at` to the first instant when both numbers were available to the strategy, including vendor delays. Use seconds and an explicit zone. Preserve future corrections as later observations.

`earnings.csv`

```csv
available_at,ticker,actual,consensus
2024-03-05T16:05:00-05:00,A,1.08,1.00
```

`revisions.csv`

```csv
available_at,ticker,old,new,old_period,new_period
2024-03-07T11:15:00-05:00,A,1.00,1.05,2024-06-30,2024-06-30
```

The importer requires matching valid quarter-end dates to prevent comparisons across a forecast rollover. For either signal, the denominator is the larger of the absolute prior forecast and 0.25. The change divided by that denominator reaches full strength at 20% for surprises and 10% for revisions. Scores are capped at ±1 and [decay over time](../v6/EVENTS.md). The thresholds are research assumptions.

```bash
python -m v61.consensus --earnings earnings.csv --revisions revisions.csv --output results/custom-events.csv
```

To add [news sentiment](NEWS.md), use the optional merge mode with normalized event files. Identical events are deduplicated. Conflicting signals for a ticker and type at the same instant fail the import.

```bash
python -m v61.consensus --merge results/consensus.csv --merge results/news.csv --output results/all-events.csv
```
