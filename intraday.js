// TradingView owns the display and timing of the delayed quotes. No widget data
// is read back, stored in a snapshot, or used to change the daily paper model.
import { readJson } from './feed-validation.js'
import { dayWidget, mountWidget, pricesWidget, screenerWidget } from './widget.js'
import { chart, clearCharts, dateLabel, dollars } from './charts.js'
import { startClock } from './refresh-clock.js'

const timezone = 'America/New_York'
const time = new Intl.DateTimeFormat('en-US', {
  timeZone: timezone,
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
})
const liquid = ['SPY', 'AAPL', 'NVDA', 'MSFT', 'AMZN', 'GOOGL', 'META', 'TSLA']
const pageSize = 8
async function loadVenues() {
  const response = await fetch('venues.json', {
    signal: AbortSignal.timeout(8000),
    cache: 'no-cache',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  })
  if (!response.ok) throw Error('Venue directory unavailable')
  const map = await readJson(response, 1024 * 1024)
  if (!map || typeof map !== 'object' || !Object.keys(map).some((t) => resolveVenue(t, map)))
    throw Error('Invalid venue directory')
  return map
}
let directory
function venues() {
  // Share a successful listing request. Never cache an error response as an
  // empty directory, otherwise every future Refresh fails until a full reload.
  directory ??= loadVenues().catch(() => {
    directory = null
    return null
  })
  return directory
}
export function resolveVenue(ticker, map) {
  if (typeof ticker !== 'string' || !/^[A-Z][A-Z0-9-]{0,10}$/.test(ticker)) return null
  const symbol = map?.[ticker]
  return typeof symbol === 'string' &&
    /^(NASDAQ|NYSE|AMEX):/.test(symbol) &&
    symbol.split(':').length === 2 &&
    symbol.split(':')[1] === ticker.replaceAll('-', '.')
    ? symbol
    : null
}

function slicePage(symbols, index) {
  const count = Math.max(1, Math.ceil(symbols.length / pageSize))
  const page = Math.max(0, Math.min(count - 1, index))
  return {
    symbols: symbols.slice(page * pageSize, (page + 1) * pageSize),
    page,
    count,
  }
}

export function watchPage(symbols, map, index = 0) {
  const unique = [...new Set(symbols)]
  const supported = unique.map((t) => resolveVenue(t, map)).filter(Boolean)
  return { ...slicePage(supported, index), missing: unique.length - supported.length }
}

function trackedSymbols(useWatch, watch, closes) {
  return [...new Set(useWatch ? watch : liquid)].filter((t) => Object.hasOwn(closes || {}, t))
}

export function stageText({ market, visible, online, last }) {
  const state = !online
    ? 'Offline'
    : !visible
      ? 'Paused'
      : !market
        ? 'Calendar unavailable'
        : market.open
          ? 'US market open'
          : 'US market closed'
  return {
    state,
    active: !!(market?.open && online && visible),
    stamp: last == null ? 'Waiting for connection' : `Requested ${time.format(last)} ET`,
  }
}

// Keep permission scoped to this document and this kind of display. A user
// can have two charts open (the dashboard and a dialog), so revoking in
// either place must immediately tear down both connections.
const enabled = new Set()
const choices = new EventTarget()
const disclosures = {
  chart: 'For delayed 1D charts, TradingView receives each chart’s ticker',
  leaders: 'For delayed US leaders and market movers, TradingView receives the leaders’ tickers',
  watchlist:
    'For delayed watchlist prices and market movers, TradingView receives your watchlist tickers',
  holdings: 'For delayed prices, TradingView receives your practice holdings’ tickers',
}
function revokeAll() {
  for (const scope of enabled) {
    enabled.delete(scope)
    choices.dispatchEvent(new Event(scope))
  }
}
function toggle(scope) {
  if (!enabled.delete(scope)) {
    enabled.add(scope)
    window.addEventListener('pagehide', revokeAll, { once: true })
  }
  choices.dispatchEvent(new Event(scope))
}

function timerBar(scope = 'chart') {
  return `<div class="clock-line">
    <div class="trading-state"><span class="session-state"></span><span class="delayed">Delayed quotes</span></div>
    <div class="clock-tools"><span class="request-time"></span><button class="reload" type="button" data-reload><svg class="icon" aria-hidden="true"><use href="icons.svg#repeat"/></svg>Refresh</button></div>
    <div class="widget-choice">
      <p><span>${disclosures[scope]}, your IP address and browser details. </span>This tab only, until reload. <a href="privacy.html#tradingview" target="_blank" rel="noopener noreferrer">Privacy policy</a></p>
      <button class="reload" type="button" data-tradingview="${scope}" aria-pressed="false">Enable TradingView</button>
    </div>
  </div>`
}
const external =
  '<svg class="icon link-mark" aria-hidden="true"><use href="icons.svg#external-link"/></svg>'
const note = `<p class="intraday-note">TradingView updates delayed US prices independently. Refresh reconnects. The request time shows when you opened the display. <a href="https://www.tradingview.com/widget-docs/markets/north-america/" target="_blank" rel="noopener noreferrer">Data coverage ${external}</a></p>`

export function holdingsBoard() {
  return `<section class="card intraday holdings-board" aria-label="Intraday prices for holdings">
    <div class="card-head"><h2>Intraday prices</h2><button class="reload" data-action="newTrade">Practice trade</button></div>
    ${timerBar('holdings')}
    <div data-board="prices" class="provider prices" hidden></div>
    <div class="quote-pages" hidden></div>
    <p class="intraday-note">Share counts, balances and trade history stay in your browser. Delayed quotes are for reference. They do not set your practice prices or P&amp;L.</p>
    </section>`
}

export function intradayPage(useWatch, delayed = true, closes, watch = []) {
  const head = `<div class="heading intraday-heading"><h1>Intraday market</h1><div class="intraday-actions">
    <a href="#practice" class="venue-link">My practice account</a>
    <button class="find-now" data-action="search"><svg class="icon" aria-hidden="true"><use href="icons.svg#search"/></svg>Find a stock</button>
    <button class="practice-button" data-action="newTrade">Practice trade</button></div></div>
    <section class="card intraday" aria-label="Intraday prices">
    <div class="board-tabs">
    <div class="switch" role="group" aria-label="Market tables">
      <button data-tables="daily" aria-pressed="${!delayed}">Last close</button>
      <button data-tables="provider" aria-pressed="${delayed}">Delayed tables</button>
    </div>
    <span>${delayed ? 'TradingView · Use Last close if the display stalls' : 'Closing movers · Select Delayed tables for TradingView'}</span>
    </div>
    ${delayed ? timerBar(useWatch ? 'watchlist' : 'leaders') : ''}
    <div class="card-head"><h2>Practice trading</h2><div class="switch">
      <button data-prices="leaders" aria-pressed="${!useWatch}">US leaders</button>
      <button data-prices="watch" aria-pressed="${useWatch}">My watchlist</button>
    </div></div>
    `
  const tracked = trackedSymbols(useWatch, watch, closes)
  if (!delayed)
    return (
      head +
      `<div class="quote-shortcuts" role="group" aria-label="Chart and trade">${shortcuts(tracked, closes)}</div>
    ${tracked.length ? '' : '<p class="empty">Star a stock in search to add it to your watchlist.</p>'}
    </section><section class="card daily closing-board" aria-label="Last session movers"></section>`
    )
  return (
    head +
    `<div class="quote-shortcuts" role="group" aria-label="Open intraday chart or buy virtual shares">${shortcuts(tracked.slice(0, pageSize), closes)}</div>
    ${tracked.length ? '' : '<p class="empty" data-empty-watch>Star a stock in search to add it to your watchlist.</p>'}
    <div class="board-source">Delayed prices · TradingView</div>
    <div data-board="prices" class="provider prices" hidden></div>
    <div class="quote-pages" hidden></div>
    <p class="pan-hint">Swipe across the tables for more columns.</p>
    </section>
    <div data-tv-movers hidden><div class="scans">
    ${['gainers', 'losers']
      .map(
        (side, i) => `<section class="card">
      <div class="card-head"><h2 class="${i ? 'down' : 'up'}"><svg class="trend-icon" aria-hidden="true" viewBox="0 0 22 14"><path d="${i ? 'M1 2L8 9L13 5L21 13' : 'M1 12L8 5L13 9L21 1'}" stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>Top ${side}</h2>
      <a class="venue-link" target="_blank" rel="noopener noreferrer" href="https://www.tradingview.com/markets/stocks-usa/market-movers-${side}/">All ${side} ${external}</a></div>
      <div data-board="${side}" class="provider scan"></div>
    </section>`,
      )
      .join('')}
    </div>
    ${note}<p class="intraday-note">TradingView ranks its own US universe and provides the technical ratings in these tables. The <a href="#overview">daily rankings</a>, 40-session forecasts and paper portfolio use completed sessions.</p></div>`
  )
}
const chartLink = `<a data-chart-external hidden target="_blank" rel="noopener noreferrer" class="venue-link">Open on TradingView ${external}</a>`
function dayBoard(className) {
  return `<div class="provider ${className}" data-board="single" role="group" aria-label="Stock chart"></div>
    <div class="chart-hint">
      <span class="bar-hint"><span>Hover</span><span>Touch and hold</span> for price and time (ET)</span>
      <span class="close-hint">Select a point for its closing price and date</span>
      ${className === 'day-now' ? chartLink : ''}
    </div>`
}
export function dayChart() {
  return dayBoard('day-now') + timerBar()
}
export function intradayQuote(ticker, close, connected = false) {
  if (typeof ticker !== 'string' || !/^[A-Z][A-Z0-9-]{0,10}$/.test(ticker))
    throw new TypeError('Invalid ticker')
  return `<h2 id="title">${ticker} <span class="meta">Intraday</span></h2>
    <div class="reference-price"><div data-spot="${ticker}" data-format="detail">${close ? `<span><b>${dollars(close.price)}</b> · ${dateLabel(close.asof)} close</span>` : ''}
      </div>${chartLink}
    </div>
    <div data-spot="${ticker}" data-format="observed"></div>
    <div class="intraday-actions order-links">
      <button class="practice-button" data-practice="${ticker}" data-side="buy">Buy</button>
      <button class="practice-button subtle" data-practice="${ticker}" data-side="sell">Sell</button>
      <button class="reload" data-mark="${ticker}">Use my price</button>
    </div>
    ${connected ? `<button class="reload own-bars" data-minutes="${ticker}">1D chart · My feed</button>` : ''}
    <p class="order-note">Practice only · Review your price before confirming. The chart is for reference.</p>
    ${timerBar()}${dayBoard('quote-now')}
    <div class="clock-tools"><button class="reload" data-action="closePrice">View closing prices</button><button class="reload" data-action="search">Find a stock</button></div>
    ${note}`
}

function message(host, text) {
  const el = document.createElement('p')
  el.className = 'empty'
  el.textContent = [text, host.dataset.fallback].filter(Boolean).join('\n')
  host.replaceChildren(el)
}

// Until the provider reports a usable chart, keep a separate, clearly dated
// plot. Never project closing prices onto an intraday time axis.
function localChart(host, history, reason) {
  const currentStatus = host.querySelector('.close-caption span')
  if (currentStatus) {
    currentStatus.textContent = reason
    return
  }
  const prices = history?.prices?.slice(-6)
  const dates = history?.dates?.slice(-6)
  host.dataset.local = 'true'
  host.setAttribute('aria-label', 'Recent daily closes')
  if (!prices || prices.length !== dates?.length || !Number.isFinite(prices.at(-1))) {
    message(host, reason)
    return
  }
  // Keep gaps inside the range. Only plot if two actual closes are available.
  const start = prices.findIndex(Number.isFinite)
  if (start < 0 || start === prices.length - 1) {
    message(host, reason)
    return
  }
  const caption = document.createElement('div')
  caption.className = 'close-caption'
  caption.setAttribute('role', 'status')
  const title = document.createElement('strong')
  title.textContent = 'Recent daily closes'
  const status = document.createElement('span')
  status.textContent = reason
  caption.append(title, status)
  const plot = document.createElement('div')
  plot.className = 'chart'
  plot.tabIndex = 0
  plot.setAttribute('role', 'group')
  plot.setAttribute(
    'aria-label',
    history.ticker + ' daily closes in USD. Use arrow keys to inspect prices and dates.',
  )
  host.replaceChildren(caption, plot)
  const values = prices.slice(start)
  chart(plot, dates.slice(start), [
    {
      name: history.ticker,
      values,
      color: values.at(-1) < values[0] ? 'var(--red)' : 'var(--green)',
    },
  ])
}

function shortcuts(symbols, closes) {
  return symbols
    .filter((symbol) => /^(?:(?:NASDAQ|NYSE|AMEX):)?[A-Z][A-Z0-9.-]{0,10}$/.test(symbol))
    .map((symbol) => {
      const ticker = symbol.split(':').at(-1).replaceAll('.', '-')
      const s = closes?.[ticker]
      const price = s ? dollars(s.price) : ''
      const day = s ? dateLabel(s.asof, false) + ' close' : 'Chart'
      const move = Number.isFinite(s?.day)
        ? `<small class="${s.day < 0 ? 'down' : s.day > 0 ? 'up' : ''}">${s.day > 0 ? '+' : ''}${(s.day * 100).toFixed(2)}%</small>`
        : ''
      return `<span><button data-stock="${ticker}" aria-label="Chart ${ticker}" data-spot="${ticker}" data-format="card"><b>${ticker}</b>${move}
        <span>${price}</span><small class="card-date">${day}</small></button><button data-practice="${ticker}" aria-label="Practice buy ${ticker}">Buy</button></span>`
    })
    .join('')
}

export function mountIntraday(
  root,
  {
    ticker,
    history,
    fallback,
    watch = [],
    useWatch = false,
    holdings,
    closes,
    onReady,
    onSession,
  } = {},
) {
  const positions = Array.isArray(holdings)
  const scope = ticker ? 'chart' : positions ? 'holdings' : useWatch ? 'watchlist' : 'leaders'
  const permitted = () => enabled.has(scope)
  let generation = 0,
    index = 0,
    stopped = false
  const find = (selector) => root.querySelector(selector)
  const button = find('[data-reload]')
  const consent = find('[data-tradingview]')
  const pageBar = find('.quote-pages')
  const state = find('.session-state')
  const stamp = find('.request-time')
  const badge = find('.delayed')
  const quotes = find(ticker ? '[data-board="single"]' : '[data-board="prices"]')
  if (fallback) quotes.dataset.fallback = fallback
  const widgets = new Map()
  const tracked = ticker || positions ? [] : trackedSymbols(useWatch, watch, closes)
  let mounted = false
  function disconnect() {
    generation++
    mounted = false
    for (const stop of widgets.values()) stop()
    widgets.clear()
    if (pageBar) {
      pageBar.hidden = true
      pageBar.onclick = null
    }
  }
  function showCloses(reason) {
    badge.textContent = 'Daily close'
    localChart(quotes, history?.ticker === ticker ? history : null, reason)
  }
  function refresh() {
    // A connected TradingView widget owns its updates. Replacing the iframe
    // on every clock tick drops the connection and resets chart interaction.
    if (mounted || !permitted() || stopped || !root.isConnected) return
    mounted = true
    const id = ++generation
    const active = () => !stopped && id === generation && root.isConnected && permitted()
    function display(host, config) {
      if (!active()) return
      if (!ticker) message(host, 'Loading delayed prices…')
      function onError() {
        if (!active()) return
        if (ticker) showCloses('1D unavailable · Refresh to retry')
        else message(host, 'Delayed prices unavailable. Try Refresh or use the daily close.')
      }
      try {
        widgets.set(
          host,
          mountWidget(host, config, {
            onReady(frame) {
              if (!active()) return
              // Keep the connected iframe in place. Reparenting would reload it.
              for (const child of [...host.children]) if (child !== frame) child.remove()
              if (ticker) {
                delete host.dataset.local
                host.setAttribute(
                  'aria-label',
                  'Delayed one-day chart from TradingView. Times in US Eastern time.',
                )
                badge.textContent = 'Delayed quotes'
                clearCharts()
              }
            },
            onError,
          }),
        )
      } catch {
        onError()
      }
    }
    if (ticker) showCloses('Connecting to 1D…')
    else if (!positions) {
      for (const side of ['gainers', 'losers'])
        display(find(`[data-board="${side}"]`), screenerWidget(side))
    }
    venues().then((map) => {
      if (!active()) return
      if (ticker) {
        const symbol = resolveVenue(ticker, map)
        if (!symbol) {
          showCloses(
            map ? 'No verified intraday listing.' : 'Listings unavailable · Refresh to retry',
          )
          return
        }
        const externalChart = find('[data-chart-external]')
        if (externalChart) {
          externalChart.href =
            'https://www.tradingview.com/chart/?symbol=' + encodeURIComponent(symbol)
          externalChart.hidden = false
        }
        display(quotes, dayWidget(symbol))
        return
      }
      showPage(map)
    })
    function showPage(map, direction) {
      // Keep local chart and practice controls even for stocks that cannot be
      // sent to the provider. Only verified symbols go into the delayed table.
      const page = slicePage(tracked, index)
      const group = positions
        ? watchPage(holdings, map, index)
        : { ...watchPage(page.symbols, map), page: page.page, count: page.count }
      if (!positions) {
        const links = find('.quote-shortcuts')
        const html = shortcuts(page.symbols, closes)
        if (links.innerHTML !== html) links.innerHTML = html
        onReady?.()
      }
      index = group.page
      pageBar.hidden = group.count <= 1 && (!map || !group.missing)
      pageBar.innerHTML = `${map && group.missing ? `<span>${group.missing} without verified listings</span>` : ''}
    ${group.count > 1 ? `<button class="reload" data-step="-1" ${!index ? 'disabled' : ''}>Previous</button> ${index + 1} / ${group.count} <button class="reload" data-step="1" ${index + 1 === group.count ? 'disabled' : ''}>Next</button>` : ''}`
      pageBar.onclick = (e) => {
        const step = Number(e.target.closest('button')?.dataset.step)
        if (!active() || Math.abs(step) !== 1 || index + step < 0 || index + step >= group.count)
          return
        index += step
        showPage(map, e.detail === 0 ? step : undefined)
      }
      if (direction) {
        const next = !index ? 1 : index + 1 === group.count ? -1 : direction
        pageBar.querySelector(`[data-step="${next}"]`)?.focus({ preventScroll: true })
      }
      // Paging the watchlist must not restart both independent ranking tables.
      widgets.get(quotes)?.()
      widgets.delete(quotes)
      if (!group.symbols.length) {
        message(
          quotes,
          useWatch && !tracked.length && !positions
            ? 'Star a stock in search to add it to your watchlist.'
            : positions && !holdings.length
              ? 'Open a practice position to follow its price here.'
              : map
                ? 'Intraday listings unavailable. Use the daily close.'
                : 'Listings unavailable. Refresh to retry.',
        )
        return
      }
      quotes.style.setProperty('--symbols', String(group.symbols.length))
      display(
        quotes,
        pricesWidget(positions ? 'Stocks' : useWatch ? 'Watchlist' : 'US leaders', group.symbols),
      )
    }
  }
  let loaded = null
  function updateChoice() {
    const allowed = permitted()
    consent.textContent = allowed ? 'Turn off TradingView' : 'Enable TradingView'
    consent.setAttribute('aria-pressed', String(allowed))
    find('.clock-line').dataset.sharing = String(allowed)
    if (!ticker) {
      quotes.hidden = !allowed
      if (!positions) {
        find('[data-tv-movers]').hidden = !allowed
        const empty = find('[data-empty-watch]')
        if (empty) empty.hidden = allowed
        // Every stock keeps its local price and practice controls while the
        // paged third-party table is off, including stocks beyond page one.
        if (!allowed) {
          find('.quote-shortcuts').innerHTML = shortcuts(tracked, closes)
          onReady?.()
        }
      }
    } else if (!allowed) {
      const link = find('[data-chart-external]')
      if (link) {
        link.hidden = true
        link.removeAttribute('href')
      }
    }
  }
  updateChoice()
  const clock = startClock({
    refresh,
    status(s) {
      const { active, state: label, stamp: when } = stageText(s)
      onSession?.(s.market?.open)
      state.textContent = label
      state.classList.toggle('open', active)
      if (!permitted()) {
        stamp.textContent = ''
        button.disabled = true
        if (ticker) showCloses(s.online ? '1D chart off' : 'Intraday chart offline.')
        return
      }
      if (!mounted && s.visible && s.online) loaded = s.last
      stamp.textContent =
        loaded == null
          ? when
          : (ticker ? 'Chart requested ' : 'Tables requested ') + time.format(loaded) + ' ET'
      button.disabled = !s.online
      if (!s.online) {
        disconnect()
        if (ticker) showCloses('Intraday chart offline.')
        else {
          message(quotes, 'Offline. Reconnect to reload prices.')
          if (!positions)
            for (const side of ['gainers', 'losers'])
              message(find(`[data-board="${side}"]`), 'Offline.')
        }
      }
    },
  })
  function reload() {
    if (stopped) return
    disconnect()
    if (!root.isConnected) return
    loaded = null
    updateChoice()
    clock.request()
  }
  choices.addEventListener(scope, reload)
  consent.onclick = () => {
    if (!stopped && root.isConnected) toggle(scope)
  }
  button.onclick = reload
  return () => {
    stopped = true
    disconnect()
    clock.stop()
    choices.removeEventListener(scope, reload)
    consent.onclick = null
    button.onclick = null
  }
}
