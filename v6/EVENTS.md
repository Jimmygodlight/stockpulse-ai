# Historical events for V6

V6 accepts an optional local CSV of signals you already have. No API keys or downloads are needed. Without the file, the event adjustment is zero.

These example rows are fictional.

```csv
available_at,ticker,kind,signal
2024-05-01T16:15:00-04:00,AAPL,earnings_surprise,0.60
2024-05-02T12:45:00Z,AAPL,analyst_revision,-0.40
2024-05-03T09:00:00-04:00,BRK-B,news_sentiment,0.30
```

- Use the four headers shown. Match uppercase tickers to the price snapshot.
- Set `available_at` to the first instant the **scored signal** was available, including any vendor and processing delay. Include seconds and `Z` or a UTC offset. Preserve corrections as separate updates at the time they arrived.
- Supply a finite `signal` from −1 to +1. Use positive numbers for earnings beats, upward revisions and bullish sentiment. Zero clears the prior signal for that ticker and kind. Choose your scaling rule before evaluation and use only information available at the time.

## How it affects ranking

| Kind | Maximum absolute score change | Lifetime in calendar days |
| --- | ---: | ---: |
| `earnings_surprise` | 0.045 | 45 |
| `analyst_revision` | 0.035 | 21 |
| `news_sentiment` | 0.020 | 5 |

For each ticker and kind, the latest update **strictly before the session’s New York date** wins. Even premarket updates wait until a later date. Exact duplicates count once. Conflicting signals for the same instant, ticker and kind cause an error.

The effect starts at `signal × maximum` on day 1 and fades linearly by `1 / lifetime` of that effect per calendar day, including weekends. After the final day it is zero. The three effects add up to at most ±0.10 on the V4 growth score. These weights are research assumptions, with no established performance benefit.

`events` counts distinct updates. `matched_events` counts those used on at least one price-eligible stock day. Coverage includes explicit zeros and counts each stock day once even when several signals overlap. Unmatched tickers and expired signals contribute nothing. Coverage measures data availability before portfolio filters.

The timestamps cannot protect against later revisions, backfilled estimates or sentiment scored with hindsight. Archive the data as originally available and compare against the same strategy without events.
