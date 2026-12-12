# ![StockPulse AI](evaluation/v4/performance.svg)

<p align="center">
  <a href="#quick-start"><strong>Run&nbsp;V4</strong></a>&nbsp;·
  <a href="evaluation/v4/dashboard.png">Dashboard</a>&nbsp;·
  <a href="evaluation/v4/README.md">Report</a>&nbsp;·
  <a href="evaluation/v4/metrics.csv">Data</a>
</p>

## 🧠 What it does

StockPulse AI ranks US stocks using price momentum, sales growth and financial
quality. The V4 backtest compared **12 strategies across 502 stocks**, using only
SEC filings available before each signal. It simulated buying at the next market
open and holding for 10, 20 or 40 trading sessions.

## 🎯 Why it matters

A strategy can win more trades and still earn less than an index fund.
StockPulse shows how much money each strategy made after costs, how far the
portfolio fell from its peak and what buying and holding SPY would have earned.

## V4 results

From **January 2, 2025 to December 10, 2026**, a simulated &#36;10,000 grew to
**&#36;12,194** with StockPulse and **&#36;12,197** with SPY, an S&P 500 index fund.
Both simulations charged 0.05% on entry and exit.

| Trades | Wins | Win rate |
| :--- | ---: | ---: |
| All closed | 719 / 1,341 | **53.62%** |
| High confidence | 46 / 63 | **73.02%** |

> **How to read the 73.02% win rate**
>
> All 63 high-confidence trades came from just 21 signal dates between April 9
> and May 8, 2025. They accounted for 4.70% of all trades. The same rule won
> **44.39%** of trades in 2022–2024 validation.

### Did the filings help?

With a 40-session holding period, the price-only strategy returned
**14.13%**. The strategy using SEC filings returned **21.94%**, just behind SPY
at **21.97%**. V4's maximum drawdown was **15.72%**. Requiring financial data
also changed which stocks qualified for a trade.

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

The **Overview** compares V4 with SPY. In the local dashboard, switch between
return and drawdown, inspect the latest **Signals** or open **Trades** to
review individual positions.

![V4 dashboard showing the simulated portfolio against SPY, trade win rates and alternative allocations](evaluation/v4/dashboard.png)

## 🛠️ Tech stack

| Component | Technology |
| :--- | :--- |
| Market and financial data | Yahoo Finance daily prices and SEC EDGAR Company Facts |
| V4 research | Python, pandas, NumPy and daily ridge regression |
| Dashboard | HTML, CSS and JavaScript, with an offline HTML export |
| Optional cloud tools | BigQuery ML, Gemini and Google ADK |

<a name="quick-start"></a>

## 📦 Install and run

V4 runs locally with **Git**, **Python 3.11 or 3.12** and internet access for
the downloads. It needs no Google Cloud account or paid API keys. It sends no
orders to a broker.

**1. Get the code and create a virtual environment.**

```bash
git clone https://github.com/Jimmygodlight/stockpulse-aistockpulse-ai.git
cd stockpulse-aistockpulse-ai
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
   Start a session with `tmux new -s stockpulse` and follow steps 1 and 2 of
   [Install and run](#quick-start) inside it. To disconnect during the run,
   press `Ctrl+B`, release, then press `D`. Reconnect over SSH and run
   `tmux attach -t stockpulse` before the deadline.
5. **Save the results before deletion.** Run `tar -czf ~/stockpulse-v4.tar.gz results/v4`
   in the repository and `realpath ~/stockpulse-v4.tar.gz` to get the path.
   Use **Download file** in the SSH window to copy the archive to your computer.
   Extract it and open `results/v4/StockPulse.html`.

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
