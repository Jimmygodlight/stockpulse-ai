# Seasonal earnings changes from SEC filings

StockPulse compares quarterly earnings per share (EPS) with the same quarter a year earlier. This measures a change in reported profits. It cannot tell whether a company beat analysts’ expectations.

## Extract the data

From the repository root, use the files downloaded by `v4.fetch` on the VM. Extraction runs offline and requires no additional credentials.

```bash
python -m v61.earnings bars/constituents.csv facts --output results/eps.csv
```

Keep the CSV alongside the price and filing snapshot used in the experiment. Use a fresh output name for later downloads. Each row contains `ticker,filed,signal` with the SEC filing date in YYYY-MM-DD format. Share classes with the same CIK use a common issuer history. The extractor skips missing files and reports how many symbols had comparable earnings.

## How it works

1. Use US GAAP EPS in dollars per share from a [Company Facts](https://www.sec.gov/edgar/sec-api-documentation) 10-Q, 10-K or amendment. Prefer diluted EPS, then combined basic and diluted, then basic.
2. Match two standalone quarters from **the same filing and tag**. This uses the issuer’s own comparative figures, which can reflect stock splits and restatements. No older filing or future report fills a missing comparison.
3. Require quarters of 80–100 days whose lengths differ by at most eight days. Their end dates must be 350–380 days apart. The latest quarter must end within 100 days before filing. Skip ambiguous amounts. Annual or year-to-date EPS cannot substitute for a quarter because weighted share counts can change.
4. Compute the bounded score `tanh(4 × (current − prior) / (|current| + |prior| + 0.20))`. A smaller loss scores positively. The 20-cent term dampens swings near zero. A move from $1.00 to $1.10 scores about +0.17.
5. A filing first contributes on a later New York date. Its weight declines linearly from 1 on calendar day one to 1/63 on day 63 and then expires. An amendment to the latest quarter can update future scores from its own filing date. Missing and expired observations add zero.

This is a filing-date signal. Press releases may have appeared earlier. Public archives can contain corrections and cannot guarantee an exact reconstruction of the data feed seen at the time. Some issuers disclose only annual EPS at year-end, leaving gaps. The weights and decay are research assumptions.

## Coverage in the December 2026 study

The cached SEC data produced 25,610 observations across 497 symbols. Using V4’s price eligibility rules, a timely EPS pair was available on 167,860 of 331,267 eligible stock days (50.67%) during 2022–24 and 114,737 of 233,593 (49.12%) during the replay ending December 11, 2026. These counts include unchanged earnings and are measured before the trading filters.
