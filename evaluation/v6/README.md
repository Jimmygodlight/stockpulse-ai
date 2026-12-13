# StockPulse V6 · Sizing V4 trades

[Run V6](#run-v6) · [Track new signals](#track-new-signals) · [Results](report.json) · [Portfolio history](curve.csv) · [Frozen policy](policy.json) · [Offline dashboard](dashboard.html)

V6 tested five changes to V4. The strongest on 2022–24 validation adjusted new position sizes using SPY volatility. It kept every stock pick and holding date. **V4 remains the default** while the two strategies collect new paper results.

![StockPulse V6 comparison with V4 and SPY, showing the effect of closing unfinished positions](dashboard.png)

## What changed in the replay

From January 2, 2025 through December 11, 2026, V6 gained **1.65 percentage points** over V4 on the same 1,344 completed trades. Both won 720. V6 had a deeper drawdown and a lower Sharpe ratio. The comparison with SPY changed when the last few weeks of signals were included.

| Cumulative performance after 0.05% per side | V6 | V4 | SPY |
| --- | ---: | ---: | ---: |
| Only trades with 40 sessions available | **23.24%** | 21.59% | 22.28% |
| Enter through the final open and sell everything at the final close | 18.89% | 17.73% | **22.28%** |
| Maximum drawdown, full holdings only | −16.31% | −15.72% | −18.76% |
| Profitable trades, full holdings only | 53.57% | 53.57% | — |
| Annualized Sharpe, full holdings only | 0.70 | 0.73 | — |

The first row follows V4's historical convention. It leaves cash idle for 120 signals that lack a full holding period, while SPY stays invested. The second row includes 117 more trades at shortened horizons. Three final signals had no next open. In this comparison V6 trailed SPY by **3.38 points**. At 0.10% per side, even the full-holding comparison favored SPY, 22.16% to 22.13%.

The paired 95% interval for the V6 return advantage over V4 spans **−4.33 to +13.49 percentage points**. The report resamples 2,000 sets of 80-session blocks. These intervals describe variability in this replay. They cannot correct for repeated use of these dates, strategy selection or changes in index membership.

The high-confidence group won **46 of 63 trades (73.02%)** in both strategies. All signals came from 21 dates between April 9 and May 8, 2025. Shared market moves can drive several wins. The 58% overall target remains unmet, and this cluster provides little evidence for a repeatable 70% win rate.

## Run V6

Use Python 3.11–3.13 in the [project environment](../../README.md#quick-start). V6 only needs the forecast dependencies. No cloud account or paid API key is required.

With a saved V5.1+ snapshot, supply the directory containing `us.csv` and `filings.csv`. Change the timestamp to match your folder.

```bash
python -m v6 --snapshot results/v5-inputs/20261213T205745Z
```

The same command without `--snapshot` reads the two files in the current directory. To collect new prices and SEC filings, run the following from the repository root. Enter your [SEC contact](https://www.sec.gov/about/developer-resources) at the hidden prompt.

```bash
python -m pip install -r requirements-forecast.txt
python -m v6 --refresh
```

A refresh writes a separate folder under `results/v6-inputs/` and uses prices through the previous New York date. Allow several minutes for downloads. It reuses the existing constituent list and refreshes the shared local filing cache. The input history must begin before 2019 with at least 120 SPY sessions from 2025 onward.

Each research run prints a ZIP path under `results/v6/`. Save it before deleting a VM. It contains the following files.

| File | Use |
| --- | --- |
| `dashboard.html` | Open locally. Switch between returns and drawdowns, inspect fees and review the latest signals. |
| `report.json` and `policy.json` | Compare metrics and input hashes. Keep the policy for future sessions. |
| `curve.csv` and `regimes.csv` | Inspect portfolio values, market conditions and the proposed share of each daily allocation. |
| `v4-trades.csv` and `v6-trades.csv` | Match completed trades by signal date and symbol. |
| `latest.csv` | Review the latest V6 candidates and their filing dates. Win estimates are uncalibrated. |

## Track new signals

To test the published V6 rule on new observations, run this after the next trading day has finished and the New York date has rolled over, ideally before the next market open.

```bash
python -m v6 --refresh --policy evaluation/v6/policy.json --journal results/v6-paper
```

Repeat once per session. The published policy requires a close **after December 11, 2026**. You can also use `--snapshot` with a newer complete snapshot that starts on the same SPY date. For a different locked policy, use its own journal directory.

- The rule stays fixed. Both models update their rolling estimates using only outcomes that have matured. Each journal file freezes that day's V4 and V6 choices together. A rerun preserves the first pair. Missing observations stay in cash and the summary flags gaps after the first recorded day.
- The main paper results count only complete 40-session holdings. The separate `if_closed_today` estimate includes open positions and exit fees from the second observation date onward. The journal revalues decisions with the latest supplied prices. Revisions or changes to the available universe can affect valuations and future signals.
- This command runs once. It places no orders, starts no scheduled jobs and uploads nothing. It cannot establish when an externally supplied snapshot was actually collected. Keep original dated inputs and record observations prospectively.

## How selection works

The [strategy](../../v6/strategy.py) reuses V4's daily regression, momentum, sales growth and quality scores. It checks positive estimated net returns and a win estimate of at least 50%. Each close can generate up to three picks in distinct sectors. A stock must wait 10 sessions before another signal. The simulator buys at the next open and rotates through 40 equal starting allocations. Each stock receives at most one third of that day's allocation. The simulated 20% drawdown halt stops new entries. Existing holdings can still lose money.

| Validation, 2022–24 | Net return | Max drawdown | Sharpe | Profitable trades |
| --- | ---: | ---: | ---: | ---: |
| V4 reference | 47.03% | −11.18% | 1.072 | 56.52% |
| Market breadth | 46.70% | −12.49% | 1.040 | 56.52% |
| **Volatility budget** | **50.40%** | −11.40% | **1.133** | 56.52% |
| Growth confirmation | 44.28% | −11.24% | 1.024 | 56.99% |
| Breadth and rates | 45.87% | −11.26% | 1.062 | 57.50% |
| Breadth and growth | 43.46% | −12.98% | 0.984 | 56.99% |

All six rows covered 2,139 completed trades. Each challenger needs at least 250 trades, a positive return, a drawdown smaller than 20% and no halt. Selection maximizes net return as a fraction plus 0.25 times the annualized Sharpe ratio among qualifying challengers. V4 remains a separate control. Each strategy's high-confidence cutoff is the 90th percentile of its completed validation trades' win estimates. The replay uses these frozen choices.

- **Volatility budget** multiplies V4 sizes by 17% divided by SPY's annualized 21-session volatility. The multiplier is bounded between 0.55 and 1.50. Below the 200-session moving average it cannot exceed 1. V4's original reduction below trend still applies.
- **Market breadth** measures the fraction of eligible equities above their 100-session average. New sizes rise in broad advances and recoveries and fall under stress. **Breadth and rates** additionally trims sizes by 20% when two-year Treasury yields rise at least 0.50 percentage points over 63 sessions. It shifts 35% of the ranking toward V4's quality strategy in stress or tightening.
- **Growth confirmation** adds up to 0.04 points each for changes in reported sales growth and year-over-year margins. The combined variant adds the breadth sizing rule. SEC reports must be filed before the signal date.
- **Optional events** can add a sixth challenger. Supply `--events path/to/events.csv` with [timestamped earnings surprises, analyst revisions or news scores](../../v6/EVENTS.md). The event adjustment must affect eligible candidates on at least 60 validation dates with room to close and change the selected stocks. No external event history was supplied for this study.

## Data and limitations

This local replay used 2,001,340 adjusted price records for SPY and 502 current equities from January 4, 2010 through December 11, 2026, with SEC Company Facts. It reproduced the rounded V4 and SPY returns reported on the VM. Current membership and sector labels create survivorship bias. Historical price adjustments and filings can change. No taxes, interest on cash, market impact or intraday execution constraints are modeled.

The bundled [Treasury snapshot](../../v6/treasury.csv) contains 2,736 daily two-year and ten-year par yields from the [US Treasury](https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve). Only prior observations up to seven calendar days old qualify. Missing inputs give a neutral tightening flag. The published volatility policy works independently of rates. The historical files can contain corrections made later.

To refresh rates on a Linux VM, use a new file name for each download and pass it to the research command. A locked rates policy requires recent observations for both endpoints of its 63-session comparison.

```bash
day=$(TZ=America/New_York date +%F)
python -m v6.rates --end "$day" --output "results/treasury-$day.csv"
python -m v6 --snapshot results/v5-inputs/20261213T205745Z --rates "results/treasury-$day.csv"
```
