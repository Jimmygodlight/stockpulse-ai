// TradingView owns the display and timing of the delayed quotes. No widget data
// is read back, stored in a snapshot, or used to change the daily paper model.
import { readJson } from './feed-validation.js'
import { dateLabel, dollars } from './charts.js'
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
let directory
async function venues() {
  if (!directory)
    directory = fetch('venues.json', {
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })
      .then((r) => {
        if (!r.ok) throw Error('Venue directory unavailable')
        return readJson(r, 1024 * 1024)
      })
      .catch(() => {
        directory = null
        return {}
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

export function watchPage(symbols, map, index = 0) {
  const unique = [...new Set(symbols)]
  const supported = unique.map((t) => resolveVenue(t, map)).filter(Boolean)
  const count = Math.max(1, Math.ceil(supported.length / pageSize))
  const page = Math.max(0, Math.min(count - 1, index))
  return {
    symbols: supported.slice(page * pageSize, (page + 1) * pageSize),
    missing: unique.length - supported.length,
    page,
    count,
  }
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

function timerBar() {
  return `<div class="clock-line">
    <div class="trading-state"><span class="session-state"></span><span class="delayed">Delayed quotes</span></div>
    <div class="clock-tools"><span class="request-time"></span><button class="reload" type="button" data-reload><svg class="icon" aria-hidden="true"><use href="icons.svg#repeat"/></svg>Refresh</button></div>
  </div>`
}
const external =
  '<svg class="icon link-mark" aria-hidden="true"><use href="icons.svg#external-link"/></svg>'
const note = `<p class="intraday-note">TradingView provides delayed US prices. TradingView updates the chart on its own connection. Refresh reloads it. The request time shows when the chart was opened. Exchange delays still apply. <a href="https://www.tradingview.com/widget-docs/markets/north-america/" target="_blank" rel="noopener noreferrer">Data coverage ${external}</a></p>`

export function holdingsBoard() {
  return `<section class="card intraday holdings-board" aria-label="Intraday prices for holdings">
    <div class="card-head"><h2>Intraday prices</h2><button class="reload" data-action="newTrade">Practice trade</button></div>
    ${timerBar()}
    <div data-board="prices" class="provider prices"></div>
    <div class="quote-pages" hidden></div>
    <p class="intraday-note">TradingView displays delayed prices for your holdings and receives only their tickers. Refresh reloads the display. They do not set your practice prices or P&amp;L.</p>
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
    ${delayed ? timerBar() : ''}
    <div class="card-head"><h2>Practice trading</h2><div class="switch">
      <button data-prices="leaders" aria-pressed="${!useWatch}">US leaders</button>
      <button data-prices="watch" aria-pressed="${useWatch}">My watchlist</button>
    </div></div>
    `
  const tracked = (useWatch ? watch : liquid).filter((t) => Object.hasOwn(closes || {}, t))
  if (!delayed)
    return (
      head +
      `<div class="quote-shortcuts" role="group" aria-label="Chart and trade">${shortcuts(tracked, closes)}</div>
    ${tracked.length ? '' : '<p class="empty">Star a stock in search to add it to your watchlist.</p>'}
    </section><section class="card daily closing-board" aria-label="Last session movers"></section>`
    )
  return (
    head +
    `<div class="quote-shortcuts" role="group" aria-label="Open intraday chart or buy virtual shares"></div>
    <div class="board-source">Delayed prices · TradingView</div>
    <div data-board="prices" class="provider prices"></div>
    <div class="quote-pages" hidden></div>
    <p class="pan-hint">Swipe across the tables for more columns.</p>
    </section>
    <div class="scans">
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
    ${note}<p class="intraday-note">TradingView ranks its own US universe and provides the technical ratings in these tables. The <a href="#overview">daily rankings</a>, 40-session forecasts and paper portfolio use completed sessions. Viewing a symbol or watchlist here sends its tickers to TradingView.</p>`
  )
}
// Let TradingView locate each bar on its own time axis. Interpolating the
// regular session in pixels would invent times across halts and early closes.
export function dayWidget(symbol) {
  return {
    tag: 'tv-advanced-chart',
    settings: {
      symbol,
      'time-frame': '1D',
      interval: '1',
      timezone,
      'chart-type': 'area',
      'hide-top-toolbar': '',
      'hide-volume': '',
      'hide-snapshot-button': '',
    },
  }
}
function dayBoard(className) {
  return `<div class="provider ${className}" data-board="single" role="group" aria-label="Delayed one-day chart from TradingView. Times in US Eastern time."></div>
    <p class="chart-hint"><span>Hover</span><span>Touch and hold</span> for price and time (ET)</p>`
}
export function dayChart() {
  return dayBoard('day-now') + timerBar()
}
export function intradayQuote(ticker, close, connected = false) {
  if (typeof ticker !== 'string' || !/^[A-Z][A-Z0-9-]{0,10}$/.test(ticker))
    throw new TypeError('Invalid ticker')
  return `<h2 id="title">${ticker} <span class="meta">Intraday</span></h2>
    <div class="reference-price"><div data-spot="${ticker}" data-format="detail">${close ? `<span><b>${dollars(close.price)}</b> · ${dateLabel(close.asof)} close</span>` : ''}
      </div><a data-chart-external hidden target="_blank" rel="noopener noreferrer" class="venue-link">Open on TradingView ${external}</a>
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

// Run third-party code in an opaque origin. Do not grant allow-same-origin
// or send account, storage, or personal feed credentials to the frame.
function display(host, tag, settings, active) {
  if (!active()) return
  const frame = document.createElement('iframe')
  if (!frame.setAttribute) return message(host, 'TradingView unavailable.')
  frame.title = settings.symbol
    ? settings.symbol + ' · delayed TradingView chart'
    : settings.screen
      ? settings.screen.replace('_', ' ') + ' · TradingView'
      : 'Delayed TradingView prices'
  frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox')
  const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
  const config = { tag, settings, theme, fallback: host.dataset.fallback }
  frame.src = 'widget.html#' + encodeURIComponent(JSON.stringify(config))
  frame.onerror = () => {
    if (active())
      message(host, 'Cannot load TradingView. Check your connection or use the daily close.')
  }
  host.replaceChildren(frame)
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
  { ticker, fallback, watch = [], useWatch = false, holdings, closes, onReady, onSession } = {},
) {
  const positions = Array.isArray(holdings)
  let generation = 0,
    index = 0,
    stopped = false
  const find = (selector) => root.querySelector(selector)
  const button = find('[data-reload]')
  const pageBar = find('.quote-pages')
  const state = find('.session-state')
  const stamp = find('.request-time')
  const badge = find('.delayed')
  const quotes = find(ticker ? '[data-board="single"]' : '[data-board="prices"]')
  if (fallback) quotes.dataset.fallback = fallback
  let mounted = false
  function refresh() {
    // A connected TradingView widget owns its updates. Replacing the iframe
    // on every clock tick drops the connection and resets chart interaction.
    if (mounted) return
    mounted = true
    const id = ++generation
    const active = () => !stopped && id === generation && root.isConnected
    if (!ticker && !positions) {
      for (const side of ['gainers', 'losers']) {
        const host = find(`[data-board="${side}"]`)
        display(
          host,
          'tv-screener',
          {
            'screener-type': 'stock',
            market: 'america',
            screen: 'top_' + side,
            columns: 'overview',
            'hide-toolbar': '',
          },
          active,
        )
      }
    }
    venues().then((map) => {
      if (!active()) {
        mounted = false
        return
      }
      if (ticker) {
        const symbol = resolveVenue(ticker, map)
        if (!symbol) {
          message(quotes, 'No verified intraday listing for this ticker. Use the daily close.')
          return
        }
        const externalChart = find('[data-chart-external]')
        if (externalChart) {
          externalChart.href =
            'https://www.tradingview.com/chart/?symbol=' + encodeURIComponent(symbol)
          externalChart.hidden = false
        }
        const { tag, settings } = dayWidget(symbol)
        display(quotes, tag, settings, active)
        return
      }
      const group = watchPage(positions ? holdings : useWatch ? watch : liquid, map, index)
      if (!positions) {
        const links = find('.quote-shortcuts')
        const html = shortcuts(group.symbols, closes)
        if (links.innerHTML !== html) links.innerHTML = html
        onReady?.()
      }
      index = group.page
      pageBar.hidden = group.count <= 1 && !group.missing
      pageBar.innerHTML = `${group.missing ? `<span>${group.missing} without verified listings</span>` : ''}
    ${group.count > 1 ? `<button class="reload" data-step="-1" ${!index ? 'disabled' : ''}>Previous</button> ${index + 1} / ${group.count} <button class="reload" data-step="1" ${index + 1 === group.count ? 'disabled' : ''}>Next</button>` : ''}`
      if (!group.symbols.length) {
        message(
          quotes,
          useWatch && !watch.length
            ? 'Star a stock in search to add it to your watchlist.'
            : positions && !holdings.length
              ? 'Open a practice position to follow its price here.'
              : 'Intraday listings unavailable. Use the daily close.',
        )
        return
      }
      quotes.style.setProperty('--symbols', String(group.symbols.length))
      display(
        quotes,
        'tv-market-data',
        {
          'symbol-sectors': JSON.stringify([
            {
              sectionName: positions ? 'Stocks' : useWatch ? 'Watchlist' : 'US leaders',
              symbols: group.symbols,
            },
          ]),
        },
        active,
      )
    })
  }
  let loaded = null
  const clock = startClock({
    refresh,
    status(s) {
      const { active, state: label, stamp: when } = stageText(s)
      onSession?.(s.market?.open)
      state.textContent = label
      state.classList.toggle('open', active)
      if (!mounted && s.visible && s.online) loaded = s.last
      badge.textContent = 'Delayed quotes'
      stamp.textContent =
        loaded == null
          ? when
          : (ticker ? 'Chart requested ' : 'Tables requested ') + time.format(loaded) + ' ET'
      if (!s.online) mounted = false
      button.disabled = !s.online
      if (!s.online || !s.visible) generation++
      if (fallback && !s.online) message(quotes, 'Intraday chart offline.')
    },
  })
  function reload() {
    mounted = false
    clock.request()
  }
  button.onclick = reload
  if (pageBar)
    pageBar.onclick = (e) => {
      const change = Number(e.target.closest('button')?.dataset.step)
      if (Math.abs(change) === 1) {
        index += change
        reload()
      }
    }
  return () => {
    stopped = true
    clock.stop()
    button.onclick = null
    if (pageBar) pageBar.onclick = null
  }
}
