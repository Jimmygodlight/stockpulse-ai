# Historical headline sentiment

V6.1 can score issuer-tagged headlines locally. It uses the title alone. The conversion excludes vendor sentiment labels, article bodies, share prices and subsequent returns. The model can run without this input.

## Bring a dated CSV

Provide exactly three columns. Use the first time the headline and ticker tag were available to the strategy, including feed and processing delays. Timestamps need seconds and an explicit time zone. The following rows are fictional.

```csv
available_at,ticker,headline
2025-06-02T16:45:00-04:00,ACME,Quarterly revenue beats expectations
2025-06-03T18:30:00Z,ACME,Management cuts guidance
```

```bash
python -m v61.news --csv headlines.csv --output results/news.csv
python -m v61 --snapshot results/v5-inputs/20261213T205745Z --events results/news.csv
```

Use your own snapshot directory and a new output path. Supply this file alongside other signals by repeating `--events`. Generate the news file once from the combined inputs so each issuer has one daily score.

## Reproduce the archive experiment

The two optional Parquet adapters read pinned versions of the [Financial Modeling Prep RSS archive](https://huggingface.co/datasets/NickyNicky/finance-financialmodelingprep-stock-news-sentiments-rss-feed) and [AlphaDojo stock news](https://huggingface.co/datasets/AlphaDojo/dojo_stock_news). Review upstream terms before use. The raw archives remain local. DuckDB is needed only for Parquet conversion. These Linux commands download about 179 MB.

```bash
mkdir -p results/headlines
python -m pip install 'duckdb>=1.2,<3'
curl -fL 'https://huggingface.co/datasets/NickyNicky/finance-financialmodelingprep-stock-news-sentiments-rss-feed/resolve/d4e7dab206e43d675396ccca1cc9e22c90dcfed9/data/train-00000-of-00001-ccd537eba2831636.parquet' -o results/headlines/fmp.parquet
curl -fL 'https://huggingface.co/datasets/AlphaDojo/dojo_stock_news/resolve/6e1d971e81a36821b5cdfc7196208754bcf8932a/data.parquet' -o results/headlines/nasdaq.parquet
python -m v61.news --fmp results/headlines/fmp.parquet --nasdaq results/headlines/nasdaq.parquet --members bars/constituents.csv --filings results/v5-inputs/20261213T205745Z/filings.csv --through 2026-12-11 --output results/archive-news.csv
```

- FMP tags can refer to unrelated companies. The converter requires an explicit ticker such as `$AAPL` or `(AAPL)`, or a matching issuer name from the supplied constituent file. It strips common corporate suffixes for matching.
- Nasdaq rows require exactly one stock tag and a matching primary symbol. Date-only labels are treated as New York dates. For both archives, the converter waits through the end of the **following** New York calendar day. A Monday article can first affect Wednesday's closing signal.
- The optional `--filings` filter limits symbols to that file. The `--through` cutoff is inclusive and applies to the assigned availability date. The constituent names and ticker filter can introduce survivorship bias. Historical archive revisions, tagging errors and later additions may remain.

## How to interpret the output

The [scorer](news.py) averages positive and negative financial terms in each English headline. Terms preceded by a negation in the previous three words are ignored. Context errors remain possible, for example when the subject of a price rise is an input cost.

Titles with no directional score are omitted. For each ticker and availability date, normalized duplicates count once and the remaining titles have equal weight. Opposing articles can produce a zero that clears the previous update. The daily batch is timestamped at 23:59:59 New York time. The [event rules](../v6/EVENTS.md) use strictly earlier days, cap the news contribution at ±0.02 and let it expire after five calendar days.

With the December 13 price and filings snapshot, the converter aggregated 4,303 distinct scored headlines into 3,501 daily updates across 374 symbols. Counts are before checking stock eligibility or whether the update changes a trade.

| Availability year | Ticker-day updates | Distinct tickers |
| --- | ---: | ---: |
| 2022 | 777 | 197 |
| 2023 | 1,539 | 288 |
| 2024 | 0 | 0 |
| 2025 | 270 | 72 |
| 2026 through December 11 | 915 | 181 |

The 2024 gap and shifts in publisher coverage make these archives useful for sensitivity checks only. For a prospective test, collect timestamped headlines and record decisions before the next market open.
