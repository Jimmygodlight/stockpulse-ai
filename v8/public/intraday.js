// TradingView owns the display and timing of the delayed quotes. No widget data
// is read back, stored in a snapshot, or used to change the daily paper model.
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
const loaders = {
  'tv-market-data': () => import('https://widgets.tradingview-widget.com/w/en/tv-market-data.js'),
  'tv-advanced-chart': () =>
    import('https://widgets.tradingview-widget.com/w/en/tv-advanced-chart.js'),
  'tv-screener': () => import('https://widgets.tradingview-widget.com/w/en/tv-screener.js'),
}
let directory
async function venues() {
  if (!directory)
    directory = fetch('venues.json')
      .then((r) => {
        if (!r.ok) throw Error('Venue directory unavailable')
        return r.json()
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
const note = `<p class="intraday-note">TradingView provides delayed US prices. StockPulse requests a refresh every 60 seconds during regular US market hours while this view is visible. The timestamp shows when StockPulse requested the display. Exchange delays still apply. <a href="https://www.tradingview.com/widget-docs/markets/north-america/" target="_blank" rel="noopener noreferrer">Data coverage ${external}</a></p>`

export function intradayPage(useWatch) {
  return `<div class="heading"><h1>Intraday market</h1><button class="find-now" data-action="search"><svg class="icon" aria-hidden="true"><use href="icons.svg#search"/></svg>Find a stock</button></div>
    <section class="card intraday" aria-label="Intraday prices">
    ${timerBar()}
    <div class="card-head"><h2>Stock prices</h2><div class="switch">
      <button data-prices="leaders" aria-pressed="${!useWatch}">US leaders</button>
      <button data-prices="watch" aria-pressed="${useWatch}">My watchlist</button>
    </div></div>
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
export function intradayQuote(ticker) {
  if (typeof ticker !== 'string' || !/^[A-Z][A-Z0-9-]{0,10}$/.test(ticker))
    throw new TypeError('Invalid ticker')
  return `<h2 id="title">${ticker} <span class="meta">Intraday</span></h2>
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

// Make the supported widget itself the quote surface. Keep the existing close
// and the fallback link reachable if the browser blocks the external service.
async function display(host, tag, settings, active) {
  if (!host.childElementCount) message(host, 'Loading delayed quotes…')
  let timeout
  try {
    await Promise.race([
      loaders[tag](),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error('Timeout')), 15000)
      }),
    ])
    if (!active()) return
    if (!customElements.get(tag)) throw Error('Widget unavailable')
    const el = document.createElement(tag)
    el.setAttribute('theme', document.documentElement.dataset.theme === 'light' ? 'light' : 'dark')
    for (const [key, value] of Object.entries(settings)) el.setAttribute(key, value)
    host.replaceChildren(el)
  } catch {
    if (active())
      message(host, 'Cannot load TradingView. Check your connection or use the daily close.')
  } finally {
    clearTimeout(timeout)
  }
}

export function mountIntraday(root, { ticker, fallback, watch = [], useWatch = false } = {}) {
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
  function refresh() {
    const id = ++generation
    const active = () => !stopped && id === generation && root.isConnected
    if (!ticker) {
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
      if (!active()) return
      if (ticker) {
        const symbol = resolveVenue(ticker, map)
        if (!symbol) {
          message(quotes, 'No verified intraday listing for this ticker. Use the daily close.')
          return
        }
        const { tag, settings } = dayWidget(symbol)
        display(quotes, tag, settings, active)
        return
      }
      const group = watchPage(useWatch ? watch : liquid, map, index)
      index = group.page
      pageBar.hidden = group.count <= 1 && !group.missing
      pageBar.innerHTML = `${group.missing ? `<span>${group.missing} without verified listings</span>` : ''}
    ${group.count > 1 ? `<button class="reload" data-step="-1" ${!index ? 'disabled' : ''}>Previous</button> ${index + 1} / ${group.count} <button class="reload" data-step="1" ${index + 1 === group.count ? 'disabled' : ''}>Next</button>` : ''}`
      if (!group.symbols.length) {
        message(
          quotes,
          useWatch && !watch.length
            ? 'Star a stock in search to add it to your watchlist.'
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
            { sectionName: useWatch ? 'Watchlist' : 'US leaders', symbols: group.symbols },
          ]),
        },
        active,
      )
    })
  }
  const clock = startClock({
    refresh,
    status(s) {
      const { active, state: label, stamp: when } = stageText(s)
      state.textContent = label
      state.classList.toggle('open', active)
      badge.textContent = active ? 'Delayed · 60s refresh' : 'Delayed quotes'
      stamp.textContent = when
      button.disabled = !s.online
      if (!s.online || !s.visible) generation++
      if (fallback && !s.online) message(quotes, 'Intraday chart offline.')
    },
  })
  button.onclick = () => clock.request()
  if (pageBar)
    pageBar.onclick = (e) => {
      const change = Number(e.target.closest('button')?.dataset.step)
      if (Math.abs(change) === 1) {
        index += change
        clock.request()
      }
    }
  return () => {
    stopped = true
    clock.stop()
    button.onclick = null
    if (pageBar) pageBar.onclick = null
  }
}
