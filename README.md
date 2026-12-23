# StockPulse

**Explore 5,000+ US-listed stocks, track the biggest daily moves and compare a simulated portfolio with the S&P 500.**

[**Open StockPulse**](https://stockpulse-v8.elated-basil-3696.chatgpt.site/) · [Intraday](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#intraday) · [Stock screener](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#screener) · [Paper portfolio](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#portfolio) · [Backtests](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#backtests)

[![StockPulse with the interactive SPY price chart and a five-stock watchlist](v8/overview.jpg)](https://stockpulse-v8.elated-basil-3696.chatgpt.site/)

## Stock forecasts and market research

**Forecasts** opens with the latest paper picks and the exact dates of their 40-trading-session window. Select a stock for its estimated return after costs, chance of a gain and ranking factors. The illustrative range uses recent volatility and has no assigned probability. Choose **All forecasts** to see the full eligible list.

**Market overview** starts with SPY. Select a watchlist stock or click the ticker above the chart to switch symbols. Hover over **1D** to see the time in New York on TradingView’s delayed chart. On **1W** through **1Y**, hover or tap to see the exact trading date and closing price. **Compare** plots two stocks or a stock and SPY as percentage changes over shared dates.

**[Intraday](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#intraday)** shows delayed US prices, watchlist quotes and the biggest gainers and losers from TradingView. Search for a stock to see its one-day chart. StockPulse requests a refresh every 60 seconds while this view is visible during regular US trading hours. Exchange delays still apply. Forecasts and paper trades use daily closes.

Press `/` to search by company or ticker. The December 18, 2026 snapshot covers **5,210 US listings**, including ARM, ASML, RKLB and TSM. Star a stock to save it on this device.

The status bar shows separate dates for prices and forecasts. The dashboard checks for new files every five minutes while visible and online. Click the refresh icon beside the date for an immediate check. When Nasdaq is late, StockPulse uses dated Yahoo Finance closes and marks older quotes separately.

**Daily signals** shows the 10 biggest gainers and 10 biggest losers by percentage change from the previous close. Choose up to 50 per side or filter by market cap. Switch to **40-session forecast** for the highest and lowest estimated returns after costs. Only eligible stocks in the original 502-stock roster receive forecasts. Check the date on each view because the feeds update separately.

The paper portfolio follows the same strategy as the main backtest. Its first three signals were recorded on December 16, 2026. The first full 40-session outcomes are due **February 16, 2027**. A win estimate beside a signal is a forecast. The journal measures the result after fees.

[Run StockPulse locally](v8/README.md#run-locally) · [Daily update status](https://github.com/Jimmygodlight/stockpulse-ai/actions/workflows/stockpulse.yml) · [Published data](https://github.com/Jimmygodlight/stockpulse-ai/tree/v8-data) · [Latest VM results](#latest-vm-results) · [Original V4 study](#v4-results)

**[Backtests](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#backtests)** compares StockPulse with buy-and-hold SPY from January 2, 2025 through December 11, 2026. With historical membership and 0.05% costs per side, StockPulse gained 16.77% and SPY gained 22.28%. The dates have been studied before. These results are a fixed historical simulation.

## 🧠 What it does

StockPulse AI ranks US stocks using price momentum, sales growth and financial
quality. The original V4 study compared **12 strategies across 502 stocks**, using only
SEC filings available before each signal. It simulated buying at the next market
open and holding for 10, 20 or 40 trading sessions.

## 🎯 Why it matters

A strategy can win more trades and still earn less than an index fund.
StockPulse shows how much money each strategy made after costs, how far the
portfolio fell from its peak and what buying and holding SPY would have earned.

## V7 · Cash allocation and stock selection

V7 tested how much of each day's unused budget to put into SPY and whether to replace individual stocks based on their expected returns relative to SPY. **Dynamic cash allocation improved returns on both datasets.** The stock filter hurt returns, and neither study cleared all the paper-trading requirements. The comparison retains V6. V4 remains the default workflow.

| Cumulative return after costs | V7 dynamic cash | V6 | SPY |
| :--- | ---: | ---: | ---: |
| Original 502 stocks | 19.91% | 18.89% | **22.28%** |
| 547 stocks with historical membership | 17.87% | 16.77% | **22.28%** |

January 2, 2025 through December 11, 2026 · 0.05% per side · all positions sold at the final close.

On the expanded dataset, V7 kept the same 1,461 stock trades as V6. **51.61% were profitable.** Extra SPY exposure increased maximum drawdown from 16.44% to 16.70%. A separate fixed allocation earned 22.52% at 0.05% costs per side but fell behind SPY when those costs doubled. These dates have been studied before.

[Run V7 on saved inputs](evaluation/v7/README.md#run-the-study) · [Results and decision rules](evaluation/v7/README.md) · [Expanded report](evaluation/v7/expanded/report.json)

<details>
<summary>Preview the V7 comparison</summary>

![V7 portfolio returns, risk, trading costs and decision to retain V6](evaluation/v7/dashboard.png)

</details>

## V6.1 · Stock selection and historical membership

V6.1 tested seasonal earnings changes, analyst estimates, news sentiment and
portfolio limits. Both studies selected **reported earnings with V6 position sizing**.
V6.1 won six more trades than V6 on the original data but earned less money.
**V4 remains the default.**

| Cumulative return after costs | V6.1 | V6 | V4 | SPY |
| :--- | ---: | ---: | ---: | ---: |
| Original 502 stocks | 17.77% | 18.89% | 17.73% | **22.28%** |
| 547 stocks with historical membership | 14.07% | 16.77% | 16.54% | **22.28%** |

January 2, 2025 through December 11, 2026 · 0.05% per side · open positions sold at the final close.
The expanded study restored 45 former members. Another 45 were missing at some point
during 2022–26. These previously studied dates leave the live performance question open.

**[First paper forecasts · December 16](evaluation/v6.1/paper/README.md)** — V6 and V6.1 chose identical positions. Check the outcome locally with `python -m v61.scorecard --refresh`. The first 40-session holding period is scheduled to end February 16, 2027.

[Run V6.1](evaluation/v6.1/README.md#run-on-a-vm) · [Compare new paper trades](evaluation/v6.1/README.md#track-new-trades) · [Methods and limitations](evaluation/v6.1/README.md) · [Expanded report](evaluation/v6.1/expanded/report.json)

<details>
<summary>Preview the V6.1 dashboard</summary>

![V6.1 historical portfolio comparison, drawdowns, stock selections and calibration](evaluation/v6.1/dashboard.png)

</details>

## V6 · Sizing V4 trades

V6 changes how much capital goes into each V4 pick as market volatility changes.
In the January 2025 to December 2026 replay, both strategies won **720 of 1,344 trades (53.57%)**.
Position sizing added **1.65 percentage points** to V4's cumulative return, with a slightly deeper drawdown.

| Replay after 0.05% costs per side | V6 | V4 | SPY |
| :--- | ---: | ---: | ---: |
| Only complete 40-session trades | **23.24%** | 21.59% | 22.28% |
| Include open trades and sell at the final close | 18.89% | 17.73% | **22.28%** |
| Maximum drawdown | −16.31% | −15.72% | −18.76% |

**V4 remains the default.** SPY led when open trades were included. These dates
have been studied before, and the estimated return advantage over V4 is uncertain.
V6 can now record both strategies side by side on new paper trades.

[Run V6](evaluation/v6/README.md#run-v6) · [Compare new signals](evaluation/v6/README.md#track-new-signals) · [Study and limitations](evaluation/v6/README.md) · [Results](evaluation/v6/report.json)

<details>
<summary>Preview the V6 dashboard</summary>

![StockPulse V6 returns, drawdowns and position sizing compared with V4 and SPY](evaluation/v6/dashboard.png)

</details>

## Latest VM results

**Google Cloud · December 17, 2026** · [StockPulse 32c3fa8](https://github.com/Jimmygodlight/stockpulse-ai/commit/32c3fa81e4f945132049d22cba8aecdcd8f7297c)

The VM reproduced the [502-stock V7 comparison](evaluation/v7/report.json) at all three trading costs. SPY led at each fee level. The 95% interval for V7's advantage over V6 ranged from −0.76 to +4.10 percentage points, so the paper portfolio keeps V6.

| Cost per side | V7 net | V6 net | SPY net | V7 drawdown |
| :--- | ---: | ---: | ---: | ---: |
| 0.05% | 19.91% | 18.89% | 22.28% | −16.69% |
| 0.10% | 18.69% | 17.75% | 22.16% | −16.74% |
| 0.20% | 16.28% | 15.50% | 21.91% | −16.85% |

### Earlier V6 VM run

**Google Cloud · December 14, 2026** · [StockPulse 9756df9](https://github.com/Jimmygodlight/stockpulse-ai/commit/9756df915f085a0627ed5ec782ffb756149d0604)

The VM reproduced the [V6 study](evaluation/v6/README.md) at the reported precision.
V6 earned **18.89%** including open positions sold at the final close and **23.24%**
on complete 40-session holdings. The V6.1 studies above were run separately.

### Earlier V5.1+ VM run

**Google Cloud · December 13, 2026** · [StockPulse 3eb2271](https://github.com/Jimmygodlight/stockpulse-ai/commit/3eb22712a1b406ed4034764c4fc8ebfdba20a582)

V5.1+ won **53.42% of 1,344 closed trades** and had a **−16.41% maximum drawdown**.
Its cumulative return was 5.69 percentage points below V5.1. V4 earned the most
among the StockPulse models, and buying and holding SPY earned slightly more.

| Historical replay | V5.1+ | V5.1 | V4 | SPY |
| :--- | ---: | ---: | ---: | ---: |
| Net return | **15.47%** | 21.16% | 21.59% | 22.28% |

The VM compared all four strategies on the same data from **January 2, 2025 through
December 11, 2026**, with simulated costs of 0.05% per side. These dates were
previously studied. Using current index members introduces survivorship bias.

<details>
<summary>How V5.1+ was selected · 2022–24 validation returns</summary>

The experiment compared six changes to V5.1. The **daily win target** ranked
first on the validation score, which weighs net return, Sharpe ratio, worst
calendar year and win rate. StockPulse locked that choice before the replay.

| Training variant | Validation net return |
| :--- | ---: |
| V5.1 reference | 42.89% |
| Daily sampling | 43.92% |
| Long history | 40.35% |
| Long history with volume and filings | 41.10% |
| Long history with volume, filings and ETFs | 40.31% |
| **Daily win target** | **44.66%** |
| Long history with win target | 44.04% |

</details>

[Run the expanded experiment](evaluation/v5.1-plus/README.md#run-locally-or-on-a-vm) · [Earlier V5.1+ report](evaluation/v5.1-plus/README.md) · [Earlier dashboard](evaluation/v5.1-plus/dashboard.png)

The banner and V5 dashboards use earlier snapshots ending December 10. The table above uses the December 13 VM output.

## V5.1 · Forecasting and paper trading

[View the dashboard and run V5.1](evaluation/v5.1/README.md) · [32 validation trials](evaluation/v5.1/validation.csv) · [Original V5](evaluation/v5/README.md)

V5.1 combines XGBoost rankings with a daily profitability check. It records new paper picks and compares them with SPY over the same 40 trading sessions.

| Historical replay | V5 | V5.1 | V4 | SPY |
|---|---:|---:|---:|---:|
| Net return | 17.14% | **18.59%** | 21.94% | 21.97% |
| Profitable trades | 52.87% | **53.62%** | 53.62% | — |
| Maximum drawdown | −17.71% | **−16.48%** | −15.72% | −18.76% |

January 2, 2025 through December 10, 2026 · five basis points per side. V5.1 won 10 more trades than V5 across 1,341 trades. The improvement is uncertain, and V4 remains the default. These dates were previously studied.

<details>
<summary>Preview the V5.1 dashboard</summary>

![V5.1 performance comparison and forecast diagnostics](evaluation/v5.1/dashboard.png)

</details>

## V4 results

<!-- stockpulse:latest:start -->

**Growth + momentum · 40 trading sessions**<br>
Google Cloud VM (reported) · 8 vCPUs available · Completed 2026-12-13 12:34 UTC

V4 compared 12 strategies across 502 stocks using 2022–24 validation data.
The historical test ran from 2025-01-02 to 2026-12-11.
Simulated costs were 0.05% per side.

| Metric | Validation | Test |
| :--- | ---: | ---: |
| Net return | 47.03% | **21.59%** |
| SPY return | 27.66% | 22.28% |
| Max drawdown | -11.18% | -15.72% |
| Profitable trades | 56.52% | **53.57%** |
| High-confidence wins | 44.39% | **73.02%** |

**Test wins** · 720 / 1,344 overall · 46 / 63 high confidence

> High-confidence signals covered **4.69%** of trades across 21 signal dates (2025-04-09 to 2025-05-08). Overlapping positions can share the same market move.

<!-- stockpulse:latest:end -->

[Resume training on a VM](#cloud-v4) · [How to publish a run](evaluation/v4/README.md#resume-and-report)

### Did the filings help?

In the [original V4 study](evaluation/v4/README.md), a simulated &#36;10,000
grew to **&#36;12,194** with StockPulse and **&#36;12,197** with SPY.
The 40-session price-only strategy returned **14.13%**, compared with
**21.94%** using SEC filings. Requiring financial data also changed which
stocks qualified for a trade.

<details>
<summary><strong>How V4 ranks stocks and tests trades</strong></summary>

1. **Rank stocks.** The [ranking model](v4/signals.py) weights momentum at 60%,
   sales growth at 30% and financial quality at 10%. It uses only
   [SEC filings](v4/fundamentals.py) published before each signal date.
2. **Select a strategy.** The [backtest](v4/__main__.py) compares four rankings
   across 10, 20 and 40 trading sessions. Growth plus momentum over 40 sessions
   won on the 2022–2024 validation data.
3. **Simulate trades.** The [portfolio simulator](v3/portfolio.py) buys at the
   next open, limits each day's picks to three distinct sectors and reduces
   exposure when SPY trades below its 200-day average.
4. **Check the results.** The high-confidence cutoff came from the top 10% of
   validation scores. Scores are uncalibrated. The current index membership
   introduces survivorship bias, and V3 research already used the test dates.

[All 12 strategies](evaluation/v4/metrics.csv) · [Trading costs](evaluation/v4/costs.csv) · [Uncertainty estimates](evaluation/v4/run.json)

</details>

## 📸 Dashboard demo

![V4 performance](evaluation/v4/performance.svg)

The chart and screenshot show the original study through December 10, 2026.
The **Overview** compares V4 with SPY. In the local dashboard, switch between
return and drawdown, inspect the latest **Signals** or open **Trades** to
review individual positions.

![V4 dashboard showing the simulated portfolio against SPY, trade win rates and alternative allocations](evaluation/v4/dashboard.png)

## 🛠️ Tech stack

| Component | Technology |
| :--- | :--- |
| V8 web app | JavaScript, SVG charts, CSS, Python and scheduled GitHub Actions |
| Market and financial data | Nasdaq screener quotes, Yahoo Finance price histories and SEC EDGAR Company Facts |
| V6.1 research | Dated index membership, earnings, news, probability calibration and three paper portfolios |
| V6 research | Volatility sizing, Treasury yields, filing changes and paired paper tracking |
| V5.1 research | XGBoost, LightGBM, CatBoost, daily ridge regression and an offline HTML dashboard |
| V4 research | Python, pandas, NumPy and daily ridge regression |
| Dashboard | HTML, CSS and JavaScript, with an offline HTML export |
| Optional cloud tools | BigQuery ML, Gemini and Google ADK |

<a name="quick-start"></a>

## 📦 Install and run

[Use the hosted V8 dashboard](https://stockpulse-v8.elated-basil-3696.chatgpt.site/) or [run V8 locally](v8/README.md#run-locally). The following steps reproduce the original V4 study.

V4 runs locally with **Git**, **Python 3.11–3.13** and internet access for
the downloads. It needs no Google Cloud account or paid API keys. It sends no
orders to a broker.

**1. Get the code and create a virtual environment.**

```bash
git clone https://github.com/Jimmygodlight/stockpulse-ai.git
cd stockpulse-ai
python3 -m venv .venv
source .venv/bin/activate
```

On Windows, replace the last two commands with `py -3.12 -m venv .venv`
and `.venv\Scripts\activate.bat` in Command Prompt. Use `-3.11` for Python 3.11.

**2. Install the dependencies and run the backtest.** Replace the example
organisation and email with your own [SEC contact details](https://www.sec.gov/about/developer-resources).

```bash
python -m pip install -r requirements-forecast.txt
python -m v3.universe --start 2015-01-01 --end 2026-12-11
python -m v4.fetch bars/constituents.csv --contact "Organisation contact@example.com"
python -m v4.fundamentals bars/constituents.csv facts --output filings.csv
python -m v4 us.csv filings.csv
```

**3. Open `results/v4/StockPulse.html` in your browser.** The same folder contains
`trades.csv` for closed positions, `latest.csv` for signals and `metrics.csv`
for strategy comparisons.

The end date is exclusive. Fresh downloads can differ from the published
[snapshot](evaluation/v4/run.json). See the [run guide](evaluation/v4/README.md#run-locally)
to record new paper trades. Run the test suite with `python -m unittest discover -v`.

## Earlier experiments

V3 and V4 measure **profit after trading costs**. The earlier forecasting
experiments measure **next-day direction accuracy**. A correct forecast can
still lose money after fees.

<details>
<summary><strong>V3 · Price signals and portfolio risk</strong></summary>

V3 compared 30 long-only strategies across 502 US stocks. The selected
strategy returned **3.34%** after costs against **21.97%** for SPY.
It refits daily and tracks portfolio value, drawdown and stock rankings.

```bash
python -m pip install -r requirements-forecast.txt
python -m v3.universe
python -m v3 us.csv
```

Open `results/v3/StockPulse.html`. Add `--record` to the last command to save
dated signals for paper trading.

[V3 report](evaluation/v3/README.md) · [Scheduled runs on Google Cloud](deploy/README.md)

</details>

<details>
<summary><strong>V2 · Next-day forecasts</strong></summary>

The evening model scored **51.93%** on 2,430 next-day outcomes. Always
predicting an increase scored **51.85%**. The separate opening update uses
information that becomes available the following morning.

```bash
python -m pip install -r requirements-forecast.txt
python download_history.py --output history.csv
python -m forecast history.csv
```

See `results/1d/metrics.csv` for baseline comparisons and
`results/1d/latest.csv` for the latest probabilities.

[V2 evaluation](evaluation/README.md) · [BigQuery ML training](sql/v2/README.md)

</details>

<details>
<summary><strong>Original BigQuery ML experiment · Validation and holdout results</strong></summary>

The original models predicted whether the next adjusted close would rise.
Inputs included one-day return, five- and twenty-day momentum, twenty-day
volatility, the moving-average ratio and relative volume.

**Validation results across 1,155 observations**

| Metric | Logistic Regression | Boosted Trees | Baseline |
|---|---:|---:|---:|
| Accuracy | 56.19% | 52.21% | 57.40% |
| ROC-AUC | 0.5051 | 0.4867 | — |
| Log Loss | 0.6907 | 0.6954 | 0.6857 |
| F1 Score | 0.7082 | 0.6402 | — |

**Final holdout test for logistic regression**

| Metric | Result |
|---|---:|
| Accuracy | 52.32% |
| Precision | 52.68% |
| Recall | 95.44% |
| F1 Score | 0.6789 |
| ROC-AUC | 0.5104 |
| Log Loss | 0.6921 |

The majority-class baseline beat both models on validation accuracy and
log loss. Logistic regression barely distinguished up days from down days
in the final test.

</details>

## Google Cloud research tools

<a name="cloud-v4"></a>

### Resume training on a VM

From an existing checkout with the Python environment installed, run this
in the VM's SSH terminal. The `tmux` session keeps working if SSH disconnects.

```bash
git pull --ff-only && tmux new-session -A -s stockpulse-v4 '.venv/bin/python -m v4.run --gce; exec bash'
```

Enter your public SEC contact when prompted. The run reuses cached prices,
builds the filing history, fits the models and prints the paths to the offline
dashboard and a shareable `summary.md`. To reconnect, run
`tmux attach -t stockpulse-v4`. [Publishing instructions](evaluation/v4/README.md#resume-and-report)
explain how to update the results above after a completed run.

<details>
<summary><strong>Run V4 once on a temporary Google Cloud VM</strong></summary>

Use this option if you want to run a backtest while your computer is off.
The [existing scheduled deployment](deploy/README.md) runs V3 only.

1. Choose a dedicated project in [Google Cloud](https://console.cloud.google.com/).
   In **Billing**, check your [account type](https://cloud.google.com/free/docs/free-cloud-features),
   credit eligibility and expiry. Review the cost estimate before creating
   resources. A [budget alert](https://cloud.google.com/billing/docs/how-to/budgets)
   only sends a notification.
2. In **Compute Engine → VM instances → Create instance**, choose Debian 12,
   an `e2-standard-2` CPU machine and a 20 GB boot disk. Set the boot disk to
   delete with the VM. The backtest needs outbound internet access and no
   service account or public web server.
3. Under **Availability policies → VM provisioning model advanced settings**,
   enable **Set a time limit for the VM**. Choose **By date** and check the
   time zone. Pick a deadline a few hours from now, safely before your credit
   expires. Set **On VM termination → Delete**. Check the
   [termination time](https://cloud.google.com/compute/docs/instances/limit-vm-runtime)
   after creation.
4. Click **SSH** next to the VM. Run
   `sudo apt-get update && sudo apt-get install -y git python3-venv tmux`.
   Follow step 1 of [Install and run](#quick-start), install the dependencies
   with `python -m pip install -r requirements-forecast.txt` and use the VM
   command above. To disconnect, press `Ctrl+B`, release, then press `D`.
5. **Save the results before deletion.** Run `tar -czf ~/stockpulse-v4.tar.gz results/v4-runs`
   in the repository and `realpath ~/stockpulse-v4.tar.gz` to get the path.
   Use **Download file** in the SSH window to copy the archive to your computer.
   Extract it and open `StockPulse.html` inside the timestamped run folder.

Once the download is verified, delete the temporary VM early or let its timer
run out. Check **VM instances** and **Disks** for leftover resources. The
timer applies only to this VM. Other jobs, disks and storage can still incur
charges.

</details>

The optional [Gemini agent](agent.py) uses Google ADK to coordinate four
specialists. They analyse market data, backtest strategies, audit risk and
evaluate forecasts.

<details>
<summary><strong>Set up BigQuery, the moving-average backtest and the research agents</strong></summary>

Cloud queries and training can incur charges. Use a dedicated dataset because
the loaders replace existing tables.

1. Create a Google Cloud project with a `stockpulse` dataset. Configure
   authentication, set `GOOGLE_CLOUD_PROJECT` and update the project and
   MCP server references in the SQL files and [agent configuration](agent.py).
2. Install [cloud dependencies](requirements.txt) with
   `python -m pip install -r requirements.txt`. Run [`python load_prices.py`](load_prices.py)
   to import AAPL, NVDA, MSFT, GOOGL and SPY.
3. Run [`python backtest.py`](backtest.py) to compare the 20/50-day
   moving-average strategy with buy and hold. The simulation delays execution
   and charges 0.05% per position change. Its BigQuery output still needs
   independent numerical verification.
4. For the original forecast, run [features](sql/features.sql),
   [logistic regression](sql/logistic.sql), [boosted trees](sql/boosted.sql)
   and [evaluation](sql/evaluation.sql) in order. Compare with the
   [test baseline](test_baseline.sql).
5. Configure read-only BigQuery MCP access and test the exported agent in
   Google ADK. Read-only queries have been verified. Agent delegation has
   been partially tested, and a full run in a fresh environment remains unverified.

</details>

---

[MIT License](LICENSE) · [V4 source](v4/) · [Tests](tests/)
