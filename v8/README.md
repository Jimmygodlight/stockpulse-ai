# StockPulse

[Open the dashboard](https://stockpulse-v8.elated-basil-3696.chatgpt.site/) · [Privacy policy](https://stockpulse-v8.elated-basil-3696.chatgpt.site/privacy.html) · [Latest data](https://github.com/Jimmygodlight/stockpulse-ai/tree/v8-data) · [Daily job](https://github.com/Jimmygodlight/stockpulse-ai/actions/workflows/stockpulse.yml)

V8 brings the existing V6 paper strategy and V7 benchmark research into a single site. It keeps the original ranking, position sizing and exit rules. A release of the interface provides no new evidence that the strategy beats SPY.

## Use the dashboard

- The **quote strip** on every page shows the US session and the next opening or closing time in New York (ET). Select a symbol to open a chart or practice trade. Select the market status to see the source and time for each tracked price. A dated close remains visible when a newer quote is unavailable.
- **Forecasts** opens with the latest paper selections. **All forecasts** opens the eligible list sorted by ranking score. Click a stock for the cutoff date, scheduled trade window, risk, estimated chance of a gain and the two most influential ranking factors.
- The **illustrative range** is the estimated net return plus or minus annualized volatility from 63 sessions multiplied by the square root of 40/252. The downside stops at a 100% loss. It has no assigned coverage probability. **Risk, costs & evidence** also shows the 10th and 90th percentiles of the past year’s overlapping 40-session close changes before costs. Both calculations use only prices available in the forecast file.
- **Market overview** opens on SPY. Select the symbol above the chart to change stocks. Choose **SPY** to return to the benchmark. Open stock details from the chart, search or screener. **Show on main chart** brings that stock and range to the main chart.
- On **1D**, choose **Enable TradingView** to request a delayed chart. While it connects, **Recent daily closes** shows up to six dated prices. With only one close you’ll see that price and its date. Hover or touch and hold to inspect the time and price of a bar. **Chart requested** shows when the browser opened the chart. Individual bars have their own timestamps.
- **1W through 1Y** show daily closes. Hover or tap for the weekday, full date and price. Use the arrow keys to step through sessions, Home and End to jump to either edge, and Escape to dismiss. Stocks with less than a week of history have a **Close** option.
- **Studies** adds simple moving averages over 20, 50 or 200 sessions and Bollinger bands at two population standard deviations above and below the 20-session mean. Calculations use earlier closes even on a short chart. A gap restarts the lookback. The chart shows available studies for a single stock on daily ranges. Switch out of **Compare** or **1D** to use them.
- **Heatmap** shows up to 24 of the largest eligible US listings by market cap. The number depends on available space. Choose a sector or switch between 1D, 1W and 1M. Color indicates the change over that period. The separate **up** and **down** counts above the chart always open the latest daily gainers and losers in the screener.
- **Stock pages** open from a watchlist row or **Open stock page** in a stock preview. Bookmark a ticker such as [NVDA](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#stock/NVDA). The page follows the selected weekly or monthly range when available. The 1D list opens with a month of closing prices for context. Choose **1D** on the page to request the delayed provider chart. **Latest quote** follows your personal feed if connected. The closing price, volume, returns and any available forecast keep their own dates. Use Back to return to the watchlist, or **Show on main chart** to compare with another stock.
- **Watchlist** changes the return period between 1D, 1W, 1M, 3M and 1Y. Mini charts use the selected period. On 1D the neutral line gives one month of context alongside the daily change. A dash indicates missing history. Click a company in search or the screener to see period returns, its one-year closing range and SEC revenue growth and return on assets where available.
- **Compare** on the Forecasts page lets you search for a second stock or SPY on ranges from **1W** to **1Y**. Both lines start at 0% on the first shared close. Use the pointer, touch or arrow keys to inspect individual dates. The chart shows its exact dates because the two feeds can publish a session apart. Missing observations leave gaps. Switching to 1D ends the comparison.
- **[Intraday](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#intraday)** lets you switch between **US leaders** and **My watchlist**. Choose **Delayed tables** and **Enable TradingView** for TradingView’s gainers and losers or **Last close** for the latest completed session. Search here to open a one-day chart.
- **Daily signals** shows the 10 biggest gainers and 10 biggest losers by percentage change from the previous close. Choose 5, 10, 20 or 50 rows per side. Use the `$1B+` or `$10B+` market cap filter to exclude small companies whose shares may trade infrequently.
- **40-session forecast** ranks eligible stocks from V6’s fixed 502-stock roster by estimated net return after costs. A negative forecast indicates expected downside. The paper strategy is long-only and chooses up to three stocks per session. Check the dates above each ranking because quotes and forecasts can update at different times.
- **Screener** covers over 5,000 US listings. Use the page selector to jump across results in groups of 25. Press `/` to search for a ticker or company. Try ARM, ASML, RKLB or TSM. Select a stock to see its quote and available price history. A dash means the data or estimate is unavailable. Stars and theme preferences stay in the browser. Select a sector bar on the Forecasts page to filter the screener by sector.
- **Filters** combines minimum and maximum price, minimum market cap and share volume, minimum and maximum daily move, minimum forecast net return and minimum estimated chance of a gain. An active limit excludes listings without the required data. **Saved** offers three starters and up to 20 named screens. **Export CSV** includes every match in the selected sort order, across pages.
- **Set alert** in stock details creates a closing-price rule. The bell opens up to 40 rules for editing, rearming or removal. An alert can first trigger at the next confirmed close, including a close exactly at the threshold. The browser checks the latest completed session when it refreshes and skips missed sessions. Alerts ignore intraday ticks and have no background, email or push delivery.
- **Paper portfolio** starts at $10,000. Search the journal by ticker or company, filter by status and page through 25 signals at a time. The CSV includes the full journal. A pending order has no P&L. Open positions use the model close. Closed positions show the exit price. Only completed positions count toward the observed win rate.
- **Backtests** replays the original 502-stock study and a 547-stock study with historical membership. Each point comes from the [V7 evaluation](../evaluation/v7/README.md). Select a cost per side to compare the final dollar values of $10,000 in StockPulse and SPY and the difference between them. The chart above keeps its original 0.05% cost assumption. Both are fixed historical results from January 2, 2025 through December 11, 2026. Expand the model changelog in the methodology dialog for earlier research.

Use the arrow keys on a focused chart to inspect a price and date, or on the heatmap to move between neighboring stocks. Choose **Home** or **End** to jump to the first or last point or tile.

### Compare up to five stocks with SPY

[Open a three-stock comparison](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#compare/3M/AAPL,MSFT,NVDA) or choose **Compare stocks** in the screener. Select tickers across pages and filters, then choose **Compare with SPY**. From the watchlist, **Compare** opens the first five stocks, skipping SPY because it is always included. The 1D watchlist opens a week of history. You can also start from an individual stock page.

**Add stock** shows the return for your selected period or flags missing history. All series use the same SPY dates. The six periods cover 1, 5, 21, 63, 126 or 252 trading sessions. The 1D comparison uses two consecutive daily closes. A missing close anywhere in that window leaves the stock off the chart. Shorten the period to check for more coverage.

The chart rebases each series to zero at the first close. The table shows the last matched close, the cumulative return, the difference from SPY in percentage points and the worst drop from any previous closing high in the window. These figures use published price histories, which can differ in their treatment of dividends and splits. They exclude transaction costs.

**Copy link** includes the selected symbols and period. They can appear in your browser history. Opening a link uses the latest available prices. **Export CSV** preserves each day's cumulative change from the first date, in percent, and leaves unavailable series blank.

## Personal practice account

You start with **$10,000 in virtual USD**. You can trade without a key, including outside market hours. The [paper portfolio](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#portfolio) follows the model separately.

1. Open [Intraday](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#intraday) and choose **Buy** next to a ticker. For other stocks, use **Find a stock** and choose **Buy** or **Sell** above the 1D chart. You can also start with **New practice trade** in [Practice](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#practice).
2. Check the price and its date. If the latest daily file is late, explicitly accept the saved close or choose **Use my price**. Enter whole shares, review the fee, cash and shares remaining, then confirm. Review again if the balance or price source changes, including a switch from streaming to minute quotes.
3. In **Practice → Holdings**, open a ticker’s chart, buy more, sell or choose **Set price** to recalculate your position and P&L. Manual prices override automatic prices in this tab until cleared, superseded by a newer close or the New York day ends. Use **Set price → Clear manual price** to resume updates.
4. Trade history starts with the newest 25 trades. Use **Older** and **Newer** to move between pages. **Export CSV** includes every trade.

### Preview a price change

With a practice holding open, expand **What if prices change?** below Holdings. Apply a 5%, 10% or 20% rise or fall to one position or to all holdings. The preview adjusts each current price before rounding the position to cents. Other positions and cash stay fixed. It recalculates when the underlying prices update. No trade, fee or manual price is created. Missing prices prevent a complete preview.

### Back up or restore

In **Practice → Back up or restore**, download a JSON copy of your simulated trades. Store it privately. To move browsers or switch between the hosted dashboard and GitHub Pages, open the same control on the destination, select your trusted backup, check the trade count, cash and last trade date, then choose **Replace practice trades**. The backup replaces the destination history. Download a copy of that history first.

The app checks each receipt and recalculates all balances locally. The limit is 2 MiB and 10,000 trades. CSV is a report only. Backups exclude your quote key, watchlist, alerts, saved screens and manual marks. A successful restore clears temporary manual prices. If storage fails and another tab saves changes, back up your session before reloading. Keep practice trading to one tab at a time. Browsers cannot make simultaneous updates across tabs atomic. Restored symbols can be sent to the quote providers if updates are enabled.

### Automatic practice prices

**No subscription is required for daily updates.** The label beside account value shows whether the total uses closing prices, your own prices, a connected feed or a mixture. The next US market close is a calendar time. Prices arrive later, after publication. A visible, online tab checks for updates every five minutes. Choose **Check closes** to check immediately. The delayed chart updates separately.

For a no-cost scenario, choose **Set price** beside a holding. Enter a price to preview the position value, open profit or loss and total account value. Close the dialog to discard the preview. **Update holding and P&L** applies a temporary price in this tab. To return to automatic pricing, choose **Set price** and **Clear manual price**.

For intraday updates, check your provider's [data usage rights and limits](https://twelvedata.com/pricing). Twelve Data Basic is for internal testing and evaluation. It does not cover serving public quotes or production use. Each [quote](https://twelvedata.com/docs/market-data/quote) uses one credit per symbol. At one check per minute over 390 minutes, a single symbol uses about 390 credits before additional checks. Five symbols use about 1,950. Other tabs, chart requests and manual refreshes also consume credits.

With an eligible plan, choose **Connect quotes** on any page and enter a personal [Twelve Data](https://twelvedata.com/pricing) key. Keep the tab visible and online. The same feed follows your holdings across pages. It also updates tracked symbols in the 1D watchlist, search, Intraday, screener and open model positions. Daily rankings, studies, forecasts and the model journal continue to use completed sessions.

- **Minute updates** rotate through up to five automatic quote requests per minute during regular US hours, leaving room for a chart request. The tab shares a six-request REST limit across quotes, chart requests, tickets and manual refreshes. Larger lists take longer to cycle. **Quote status** shows coverage, the last check and available requests.
- **Enable streaming where supported** opts in to updates for up to six supported symbols. The app can fall back to minute checks. Coverage, delays and quotas depend on your plan and the exchange.
- Open a ticker from the quote strip and choose **1D chart · My feed** to request completed one-minute bars. The chart checks each minute while open during regular hours. **Observed quotes only** means the chart uses samples collected in this tab. Gaps indicate missing prices. Practice orders use a separate quote.

**Minute checks go directly to Twelve Data.** The app sends your key in a request header and may use AAPL to check coverage. The key stays in tab memory until disconnect or reload. Enabling streaming also sends the key and up to six symbols through the StockPulse server to Twelve Data. Streaming is off by default and unavailable on GitHub Pages. Never enter brokerage credentials. If you used streaming before v8.1.0, rotate that key as a precaution. See [Security and privacy](../SECURITY.md).

### Practice accounting

- Check the source beside each holding. **Twelve Data** shows the provider’s quote time in New York. During a session the app rejects quotes over 20 minutes old. Outside regular hours it checks against the last closing bell. **Saved close**, **Manual** and **Last fill** identify other valuations. Missing prices leave totals blank.
- TradingView displays delayed quotes independently. Its widgets cannot supply the simulator’s prices. If a chart fails to load, the dated close, direct chart link for verified listings and practice controls remain available.
- Each buy or sell costs 0.05% of trade value, rounded to cents. Purchases require available cash. Sales require shares you own. Average cost includes purchase fees. Realized profit includes sale fees. Open P&L excludes future exit fees.
- These are simulated fills. Prices may be unavailable in actual trading. The account omits slippage, dividends and share adjustments for splits. No order goes to a broker.
- Trade history is local to this browser. Export it as CSV before resetting or clearing site data. Practice trades never change the public model journal or performance results.

## Run locally

From the repository root, serve the bundled site with Python.

```bash
python3 -m http.server 8000 --bind 127.0.0.1 --directory v8/public
```

Open [localhost](http://127.0.0.1:8000/). Each load checks the bundled snapshots and any saved public feeds against their schemas, then checks GitHub for newer closes and same-day revisions. If storage permits, one copy of each validated public feed can survive reloads during a data outage. These files can be evicted and do not make the website available offline. An unavailable bundled model falls back to a saved or published recorded model. If all copies fail, the page offers a retry and checks again automatically. While the tab is visible and online it checks every five minutes, on return and on reconnect. Select **Check daily updates** beside the date to check manually. The heading compares the received dates with the last completed New York trading session, including holidays and early closes. Open **Methodology & model changelog** to check the sources and time of the last request. The site contains no broker integration or API keys.

### Intraday quotes

The [TradingView widgets](https://www.tradingview.com/widget-docs/markets/north-america/) maintain their own connection for [delayed US quotes](https://www.tradingview.com/widget-docs/faq/data/). **Refresh** reconnects the display. After verifying the exchange, StockPulse waits up to 12 seconds for TradingView to confirm that the chart has rendered. If the provider is blocked, times out or reports an error, StockPulse keeps the daily prices visible. **Open on TradingView** opens the verified symbol in a new tab. The request time shows when the browser asked for the display. Prices may stay unchanged across refreshes. TradingView’s intraday rankings and technical ratings use a different listing universe and filters from the daily screener.

The [US session calendar](public/session.js) accounts for holidays, early closes and daylight saving through 2035. [NYSE publishes dates through 2029](https://www.nyse.com/markets/hours-calendars). The 2030–2035 dates are projections. Check both the browser and [research calendars](../v61/journal.py) against new announcements and extraordinary closures. Extend the calendar before November 2035 to keep the next 40-session windows available.

TradingView starts disabled. Enable individual charts, US leaders, watchlists and holdings separately. Each choice lasts in the current tab until you choose **Turn off TradingView** or reload. Enabled displays send their ticker symbols, site hostname and view settings to TradingView. A personal Twelve Data connection is independent and can also request those symbols. See the [privacy policy](https://stockpulse-v8.elated-basil-3696.chatgpt.site/privacy.html) for controls and provider details. The widgets run in sandboxed frames on TradingView’s own origin without access to the practice account or personal key. Chart and screener readiness relies on the provider’s versioned messages. A protocol change can trigger the fallback. The classic quote table exposes only document load, so check the provider’s data or use **Last close** if the rows stay blank. The free widgets require network access. If a browser blocks them, the daily snapshot remains available. Listing verification does not guarantee a price for every ticker. The initial directory maps 5,207 of 5,210 stocks and SPY. Rebuild it when listings change with `python -m v8.venues`. This matches the bundled market file to [Nasdaq Trader](https://www.nasdaqtrader.com/trader.aspx?id=symboldirdefs) and [SEC ticker data](https://www.sec.gov/files/company_tickers_exchange.json), skipping unresolved listings.

### Refresh daily closing quotes only

With Python 3.13, run the following between 16:15 New York time and the next market open. Reuse the same output file to accumulate history. This command leaves forecasts and the journal untouched.

```bash
python -m pip install -r requirements-forecast.txt
python -m v8.discover --output results/market.json
```

The [Nasdaq screener](https://www.nasdaq.com/market-activity/stocks/screener) supplies end-of-day quotes, including US-listed shares of foreign companies. Coverage varies. Name and industry filters aim to exclude funds, warrants and preferred shares. Missing or inconsistent prices can also exclude a stock.

StockPulse retries a delayed table or transient connection failure after 5 seconds and then 25 seconds. A rate limit or a server backoff instruction ends the retries for that provider. When Nasdaq is late or unavailable, the previous directory supplies tickers, sectors and dated market caps. StockPulse checks daily prices in batches of 20 through Yahoo Finance’s unofficial spark endpoint. For missing, flat, disputed or unusually large moves, the chart endpoint must supply a traded daily bar. The backup publishes only with at least 3,000 verified daily changes and at least 95% coverage. If validation fails the last good snapshot stays in place.

Backup quotes have no published volume. Market caps retain their original date. Unverified changes show a dash. Older quotes carry their own date and stay out of current movers and sector averages. The next valid Nasdaq close can replace the backup for the same day. A newer V6 close for an individual stock takes priority over an older directory price.

The daily job separately checks SPY’s 253 adjusted Yahoo Finance closes against the trading calendar. A verified newer chart can appear before the next forecast. If the benchmark download fails, valid equity quotes can still publish. The dashboard keeps a verified SPY chart for the same date or falls back to the model’s dated history. SPY stays outside the stock mover rankings.

The regular **1W** chart needs six consecutive closes. The 1D widget uses an independent intraday feed. Selected stocks start with adjusted Yahoo Finance history and can show up to a year. Other new listings build up to a month of daily closes. A missed session or inconsistent prior close restarts the series.

### Rebuild the research feed

Use Python 3.13 in a virtual environment. To reuse a validated V8 snapshot, supply a folder with `us.csv` and `filings.csv` covering the pinned universe through December 16, 2026 or later.

```bash
python -m pip install -r requirements-forecast.txt
python -m v8 --snapshot results/v8-inputs --output results/preview.json
```

To fetch prices and **record** a new close in a separate local journal, run the following between 16:15 New York time and the next scheduled opening at 09:30. Allow time for the downloads and model fits. Omitting `--record` produces a preview for an unrecorded close.

```bash
python -m v8 --refresh --record --journal results/v8-journal --output results/close.json
```

The first download starts in 2010 and uses a few hundred MB. Repeated runs reuse `results/v8-inputs`. To reproduce the public book, also copy its complete [journal directory](https://github.com/Jimmygodlight/stockpulse-ai/tree/v8-data) once it exists. An empty journal starts from the [December 16 V6 picks](../evaluation/v6.1/paper/2026-12-16.json). Never combine local experiments with the public journal. To rebuild the historical browser data after a new paired evaluation, run `python -m v8.history`.

## How the daily job works

The [GitHub Actions workflow](../.github/workflows/stockpulse.yml) runs from `main` and publishes to `v8-data`. GitHub can delay scheduled runs.

- **22:40 UTC Monday through Friday** refreshes `market.json` for search and daily movers. To retry just this step, select **Run workflow** on `main` with `market_only` enabled.
- **05:35 UTC Tuesday through Saturday** retries the market feed and separately validates adjusted prices for SPY and every stock in [the roster](roster.csv). It publishes the model feed in `data.json` and saves new dated decisions in `journal/`. Keep the journal intact.
- **08:17 UTC Tuesday through Saturday** checks the latest permitted close and retries only missing publications. The [recovery check](recovery.py) skips provider calls if both feeds and the dated decision are present. It also skips late starts at or after 09:30 New York time. New decisions must have been captured between 16:00 New York time on their date and the next trading day's opening bell, exclusive. This rule also applies on early-close days.
- **To refresh company filings**, add a repository secret called `SEC_USER_AGENT` in [Settings → Secrets and variables → Actions](https://github.com/Jimmygodlight/stockpulse-ai/settings/secrets/actions). Use your name or organization followed by your contact email. It goes to SEC EDGAR in the request header. Never put it in the public feed. Without this secret the job keeps prior ratios, initially through December 11, 2026. New records stop when the newest usable filing exceeds 90 days of age, after March 11, 2027 with the initial file. Individual company data can age out earlier. The dashboard warns in the last 14 days. With no contact configured, the workflow warns too and skips the full price download if the retained filings are already too old. Confirm successful updates by checking the latest filing in **Data & methodology** and the scheduled model job.
- **If a run fails**, check which feed failed on the Actions page. One feed can publish while the other retains its previous close. Invalid or missing bars, incomplete requested SEC updates, an outdated calendar or a missed deadline can stop the model update. A delisting or ticker change may need a reviewed roster and policy migration. Retry temporary outages with **Run workflow** on `main` before the next open. Skipped sessions remain visible. No retrospective trades are fabricated.
- **For unattended operation**, check the [Actions runs](https://github.com/Jimmygodlight/stockpulse-ai/actions/workflows/stockpulse.yml) periodically. GitHub can [disable scheduled workflows after 60 days of inactivity in a public repository](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows). Re-enable the workflow in Actions if needed.
- **To pause**, disable the workflow in GitHub Actions. Hosting and the last valid snapshot remain available. Redeploy the interface separately when its code changes. Daily data updates require no redeployment or Google Cloud VM.

## Release checks

The daily workflow separates read-only quote collection from publishing. The publisher verifies the data branch revision, snapshots and journal before it commits. To investigate a missed refresh, check **prepare** and **publish** separately. See [security and rollback](../security/v8.1.1.md).

For the hosted dashboard, run `node v8/hosting/build.mjs build/index.js` with Node.js 24 from the repository root. Use a fresh output path. Append the path to a directory containing verified `market.json` and `data.json` to replace the bundled snapshots. Scan the generated worker for secrets before deploying it to a compatible HTTPS host. For a static mirror, publish only `v8/public`. Keep [privacy.html](public/privacy.html) accessible without JavaScript, and review it whenever data flows, storage or providers change. The mirror supports direct minute updates without the server relay.

Run `python -m unittest discover -s tests -p 'test_v8*.py'` for the Python checks. With Node.js 24, run `node --test tests/test_v8*.mjs` to test feed revisions, navigation, market map sizing, study calculations, watchlist periods, screener filters, CSV exports, closing alerts and practice accounting offline.

### Dashboard checks before publishing

Use an isolated browser profile with disposable data. Test the hosted build, the static mirror at a narrow width and a session with the published feeds unavailable. Check the result of each action, including the displayed ticker, dates and price source.

| Area | What to verify |
| --- | --- |
| Forecasts and stocks | Open a watchlist row and follow its stock link in another tab. Change periods and theme, inspect prices, apply studies, compare two stocks, then return. Check that a symbol missing from the bundled snapshot reappears when the current feed arrives. |
| Comparisons | Choose stocks on two screener pages, change periods, use Enter to add one stock and check the chart against SPY. Verify the copy link excludes query parameters and the CSV contains matching dates. Check a stock with incomplete history. |
| Intraday | Verify there are no TradingView frames before opting in. Enable each display separately and check that turning it off removes its frames. Switch between the last close and delayed tables. Page through a long watchlist, open a stock and retry its chart. Block the provider in the test environment and confirm the dated close stays available with the practice controls. |
| Screener and alerts | Search for GOOG, sort the matches both ways and verify CSV order. Save, load and remove a filtered screen. Edit an alert in a second tab and check that an outdated form cannot overwrite it. |
| Practice | Use simulated quotes to buy, mark and sell. Check shares, fees, cash and history. Change a single holding in the scenario preview and verify that the real practice balances and receipts remain unchanged. Export a backup, cancel a restore, then restore in a disposable profile. Confirm unreadable storage blocks new trades until recovery. |
| Portfolio and backtests | Filter the journal and inspect its export. Change the historical universe and cost assumptions. Simulate a failed history request, restore access and retry without leaving the page. |

A local test can verify fallback behavior and the request to start a download. Confirm provider availability and saved file contents separately. A delayed chart does not supply a practice fill.

## Model notes and safeguards

The default explanations use actual signed contributions to the V6 rank and the separate V7 spread estimate. The probabilities are statistical estimates and can be poorly calibrated. V6 assigns up to three different sectors a share of each day's allocation and adjusts exposure with SPY volatility. The simulator rotates through 40 daily allocations, charges five basis points on both entry and exit, and halts new entries at the drawdown limit. A halt cannot guarantee a maximum loss.

The first three decisions are frozen from the V6.1 journal. Further decisions use linked checksums and a cutoff before the next open. Historical adjustments can change valuations. The fixed roster excludes HUBB because its original price history failed validation. Selection and revision bias remain. For the full methodology see [V6](../evaluation/v6/README.md) and [V7](../evaluation/v7/README.md).

An optional `--explain-with openai` or `--explain-with gemini` makes one potentially billable request with the selected tickers and candidate facts. Supply `OPENAI_API_KEY` or `GEMINI_API_KEY` through your local environment. Only validated fact choices enter notes. Provider output cannot change a trade. This option is off in the scheduled job.

Inter, Lucide and Simple Icons notices are in [licenses.txt](public/licenses.txt). Company marks belong to their owners. Price and filing data remain subject to their providers' terms.
