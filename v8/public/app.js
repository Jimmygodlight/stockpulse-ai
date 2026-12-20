import { expectedClose, watchFeeds } from './freshness.js'
import { dayChart, intradayPage, intradayQuote, mountIntraday } from './intraday.js'
import { validMarket, change, mergeQuotes, movers, matches, relevance } from './market.js'
import { chart, compareSeries, clearCharts, dateLabel, dollars, spark } from './charts.js'

const $ = (selector) => document.querySelector(selector)
const main = $('main'),
  dlg = $('dialog')
const source = 'https://raw.githubusercontent.com/Jimmygodlight/stockpulse-ai/v8-data/data.json'
const repo = 'https://github.com/Jimmygodlight/stockpulse-ai'
const views = {
  overview: 'Market overview',
  intraday: 'Intraday market',
  screener: 'Stock screener',
  portfolio: 'Paper portfolio',
  backtests: 'Backtests',
}
const periods = { '1W': 5, '1M': 21, '3M': 63, '6M': 126, '1Y': 252 }
const escape = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const ic = (key, klass = 'icon') =>
  `<svg class="${klass}" aria-hidden="true"><use href="icons.svg#${key}"/></svg>`
const action = (key, title, icon) =>
  `<button class="iconbtn" title="${title}" aria-label="${title}" data-action="${key}">${ic(icon)}</button>`
const pct = (n, dec = 2, signed = false) =>
  Number.isFinite(n) ? (signed && n > 0 ? '+' : '') + (100 * n).toFixed(dec) + '%' : '—'
const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : 'muted')
// Preserve the direction of real sub-basis-point moves, including penny stocks.
const signedPercent = (n) => {
  const decimals = n && Math.abs(n) < 0.00005 ? 4 : 2
  return pct(n, decimals, true)
}
const delta = (n) => `<span class="${tone(n)}">${signedPercent(n)}</span>`
const last = (s) => s.prices.at(-1)
const availablePeriods = (s) =>
  Object.keys(periods).filter((k) => Number.isFinite(change(s, periods[k])))
let marketFeed = null,
  allQuotes = []
const marketDate = () => (marketFeed && marketFeed.asof > data.asof ? marketFeed.asof : data.asof)
const metric = (label, value) =>
  `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`
const chartBox = (label) =>
  `<div class="chart" role="group" tabindex="0" aria-label="${label}. Hover, tap or use arrow keys to inspect each close."></div>`
const get = (key, other) => {
  try {
    return JSON.parse(localStorage.getItem('sp8.' + key)) ?? other
  } catch {
    return other
  }
}
const save = (key, val) => {
  try {
    localStorage.setItem('sp8.' + key, JSON.stringify(val))
  } catch {
    notify('Storage blocked. Changes last for this session.')
  }
}

let stopBoard,
  stopHero,
  stopQuote,
  useWatch = false
let data,
  byTicker,
  stocks,
  sectors,
  historyData,
  page,
  status = 'Bundled snapshot',
  toastTimeout
let watch = get('watch', ['AAPL', 'NVDA', 'TSLA', 'META', 'GOOGL'])
let cohort = 'expanded',
  symbol = 'SPY',
  compareTo = '',
  range = '1Y',
  detail = '',
  detailRange = '1Y',
  portfolioFilter = 'All'
let screen = { term: '', sector: '', mode: 'All stocks', sort: 'cap', desc: true, page: 1 }
function theme(value) {
  document.documentElement.dataset.theme = value
  $('#theme').innerHTML = ic(value === 'light' ? 'moon' : 'sun')
}
theme(get('theme', 'dark'))
function notify(message) {
  clearTimeout(toastTimeout)
  $('#toast').textContent = message
  toastTimeout = setTimeout(() => ($('#toast').textContent = ''), 2600)
}
const brand = {
  AAPL: ['apple', '#121318'],
  NVDA: ['nvidia', '#73b400'],
  META: ['meta', '#0866ff'],
  TSLA: ['tesla', '#e31a34'],
  NFLX: ['netflix', '#e50914'],
  AMD: ['amd', '#111'],
  V: ['visa', '#192377'],
  ABNB: ['airbnb', '#ff5864'],
  UBER: ['uber', '#171717'],
  PYPL: ['paypal', '#0651ad'],
  INTC: ['intel', '#1477dc'],
  QCOM: ['qualcomm', '#4356d3'],
  NKE: ['nike', '#111'],
  CSCO: ['cisco', '#1287c9'],
  INTU: ['intuit', '#2b57db'],
  DELL: ['dell', '#0077bd'],
  F: ['ford', '#0b499a'],
}
function logo(t) {
  let bg = '#fff',
    fg = '#12131a',
    content = ''
  if (brand[t]) {
    fg = brand[t][1]
    content = ic(brand[t][0], 'brand-icon')
  } else if (t === 'MSFT') content = '<span class="msft"></span>'
  else if (t === 'GOOGL' || t === 'GOOG') content = '<span class="google">G</span>'
  else if (t === 'SPY') {
    bg = '#2459d8'
    fg = 'white'
    content = '<span class="spy">S&amp;P</span>'
  } else if (t === 'SN') {
    bg = '#f6f5f3'
    content = '<b class="sn">SN</b>'
  } else if (t === 'PSX') {
    bg = '#ef3147'
    fg = '#fff'
    content = '<b class="shield">66</b>'
  } else if (t === 'WELL') {
    bg = '#0e7972'
    fg = 'white'
    content = '<b class="well">W</b>'
  } else {
    bg = `hsl(${[...t].reduce((n, l) => 31 * n + l.charCodeAt(0), 0) % 360} 48% 41%)`
    fg = 'white'
    content = t.slice(0, 2)
  }
  return `<span class="logo" style="background:${bg};color:${fg}" aria-hidden="true">${content}</span>`
}
const identity = (s, subtitle = s.name) =>
  `<span class="identity">${logo(s.ticker)}<span><strong>${s.ticker}</strong><small>${escape(subtitle)}</small></span></span>`
const star = (t) =>
  `<button class="iconbtn star" data-star="${t}" aria-label="Watch ${t}" title="Toggle ${t} on watchlist" aria-pressed="${watch.includes(t)}">${ic('star')}</button>`
const pick = (t) => data.picks.find((p) => p.ticker === t)
const probability = (p) =>
  Number.isFinite(p)
    ? `<span class="probability"><i style="--prob:${Math.max(0, Math.min(100, 100 * p))}%"></i>${pct(p, 1)}</span>`
    : '—'
let checking = false
let checked = null
let failed = false

function feedStatus() {
  const target = expectedClose()
  const latest = page === 'portfolio' ? data.asof : marketDate()
  const directory = marketFeed?.asof
  const forecast = data.asof
  const behind = target && latest < target
  const mixed = page !== 'portfolio' && (!directory || directory !== forecast)
  const older = page === 'portfolio' ? 0 : stocks.filter((s) => s.asof < latest).length
  const warning = failed || !target || behind || mixed
  const stamp = checked?.toLocaleTimeString('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: '2-digit',
  })
  const hint = checking
    ? 'Checking daily feeds'
    : 'Check for new daily prices and forecasts' + (stamp ? ' · Last check ' + stamp + ' ET' : '')
  const label = !target ? 'Snapshot' : behind ? 'Last close' : mixed ? 'Latest prices' : 'Close'
  const notes = []
  if (failed) notes.push('Could not verify both feeds. Showing saved prices.')
  if (behind) notes.push(`Waiting for the ${dateLabel(target, false)} close.`)
  if (mixed)
    notes.push(
      `${directory ? 'US listings ' + dateLabel(directory, false) : 'US directory unavailable'} · V6 ${dateLabel(forecast, false)}.`,
    )
  if (older)
    notes.push(
      `${older.toLocaleString('en-US')} older ${older === 1 ? 'quote is' : 'quotes are'} excluded from daily movers.`,
    )
  return `<div class="sync-tools">
    <button class="date" data-action="method">${ic(warning ? 'clock-3' : 'circle-check')}<span>${label} · ${dateLabel(latest)}</span>${ic('info')}</button>
    <button class="iconbtn check-feeds" data-action="sync" aria-label="Check daily updates" title="${hint}" ${checking ? 'disabled' : ''}>${ic('repeat')}</button>
    </div>${notes.length ? `<div class="sync-note">${notes.join(' ')}</div>` : ''}`
}
function title() {
  const status =
    page === 'backtests'
      ? `<button class="date" data-action="method">${ic('calendar-days')}<span>Jan 2, 2025 – Dec 11, 2026</span>${ic('info')}</button>`
      : `<div class="daily-health" role="status">${feedStatus()}</div>`
  return `<div class="heading"><h1>${views[page]}</h1>${status}</div>`
}
function updateClock() {
  const el = $('.daily-health')
  if (el) el.innerHTML = feedStatus()
}

function datedPrice(s) {
  return (
    dollars(last(s)) +
    (s.asof === marketDate()
      ? ''
      : `<small class="prior-date">${dateLabel(s.asof, false)} close</small>`)
  )
}

function marketSource() {
  if (!marketFeed || marketFeed.asof < data.asof) return 'Yahoo Finance · V6 coverage'
  return marketFeed.provider === 'yahoo' ? 'Yahoo Finance' : 'Nasdaq'
}
function capNote() {
  const stamp = marketFeed?.metadataAsOf || marketFeed?.asof
  return stamp && stamp < marketDate() ? `Market caps as of ${dateLabel(stamp, false)}. ` : ''
}

function ranges(s) {
  const days = availablePeriods(s)
  return ['1D', ...(days.length ? days : ['Close'])]
}
function chartRange(s, requested) {
  const list = ranges(s)
  return list.includes(requested) ? requested : list.at(-1)
}
function comparison(s, other, period) {
  const n = periods[period]
  if (!n || !other || s === other || other.prices.length < n + 1) return null
  const pair = compareSeries(s, other, n)
  // The benchmark and market feeds can publish one session apart. Never
  // describe a shorter slice of history as a full month or year.
  return pair && pair.dates.length >= n ? pair : null
}
function relativeQuote(s, other, pair) {
  const { dates, stock, benchmark } = pair
  const from = dates[0],
    to = dates.at(-1)
  return `<div class="relative">
    <div class="returns">${legend(s.ticker, 'purple')}<b>${signedPercent(stock.at(-1) / 100)}</b>
    ${legend(other.ticker, 'blue')}<b>${signedPercent(benchmark.at(-1) / 100)}</b>
    ${action('unpair', 'End comparison', 'x')}</div>
    <span class="compare-dates">${dateLabel(from, from.slice(0, 4) !== to.slice(0, 4))} – ${dateLabel(to)}</span>
  </div>${chartBox(s.ticker + ' and ' + other.ticker + ' percentage returns since ' + dateLabel(from))}`
}
function priceView(s, period, isDetail = false, other = null, pair = null) {
  const name = isDetail
    ? `<h2 id="title">${s.ticker}</h2>`
    : `<h2><button class="symbol" data-action="symbol" aria-label="Change chart symbol, currently ${s.ticker}" aria-haspopup="dialog">${s.ticker}${ic('chevron-down')}</button></h2>`
  const tools = isDetail
    ? ''
    : (s.ticker === 'SPY'
        ? ''
        : '<button class="back-spy" data-chart="SPY" title="Return to SPY">SPY</button>') +
      action('details', 'View ' + s.ticker + ' details', 'maximize-2')
  const head = `<div class="quote-head"><div class="quote-name">${logo(s.ticker)}
    ${name}<span class="company" title="${escape(s.name)}">${escape(s.name)}</span>${star(s.ticker)}${tools}
    </div>
    <div class="switch" role="group" aria-label="Chart range">${ranges(s)
      .map(
        (k) =>
          `<button data-period="${k}" aria-pressed="${period === k}"${k === '1D' ? ' title="One day · Delayed TradingView quotes"' : ''}>${k}</button>`,
      )
      .join('')}</div></div>`
  let body
  if (period === '1D') {
    body = dayChart()
  } else if (period === 'Close') {
    body = displaySnapshot(s)
  } else if (pair) {
    body = relativeQuote(s, other, pair)
  } else {
    const move = change(s, periods[period])
    const diff = last(s) - s.prices.at(-1 - periods[period])
    body = `<div class="quote-value"><strong>${dollars(last(s))}</strong><span class="change ${tone(move)}">${move > 0 ? '+' : ''}${diff.toFixed(last(s) < 1 ? 4 : 2)} (${signedPercent(move)})</span><span class="period${!isDetail && s.asof !== marketDate() ? ' dated' : ''}">${period}${!isDetail && s.asof !== marketDate() ? ' · ' + dateLabel(s.asof, false) : ''}</span>
      ${isDetail ? '' : `<button class="reload compare" title="Compare performance" data-action="compare" aria-haspopup="dialog">${ic('layers-3')}<span>Compare</span></button>`}
      </div>${chartBox(s.ticker + ' close in USD')}`
  }
  return {
    html: `<div class="quote${period === '1D' ? ' day-view' : ''}${period === 'Close' ? ' short-view' : ''}">${head}${body}</div>`,
    plot(root) {
      clearCharts()
      if (period === '1D')
        return mountIntraday(root, {
          ticker: s.ticker,
          fallback: `${s.ticker} · ${dateLabel(s.asof)} close · ${dollars(last(s))}`,
        })
      if (period === 'Close') return
      const el = root.querySelector('.chart')
      if (pair) {
        chart(
          el,
          pair.dates,
          [
            { name: s.ticker, values: pair.stock, color: 'var(--purple)' },
            { name: other.ticker, values: pair.benchmark, color: 'var(--blue)' },
          ],
          { percent: true },
        )
        return
      }
      const n = -1 - periods[period]
      chart(el, s.dates.slice(n), [
        {
          name: s.ticker,
          values: s.prices.slice(n),
          color: change(s, periods[period]) < 0 ? 'var(--red)' : 'var(--green)',
        },
      ])
    },
  }
}

function overviewChart() {
  const s = byTicker[symbol] ?? byTicker.SPY
  symbol = s.ticker
  range = chartRange(s, range)
  const other = byTicker[compareTo]
  const pair = comparison(s, other, range)
  if (compareTo && !pair) {
    compareTo = ''
    if (Object.hasOwn(periods, range))
      notify('Comparison ended. Matching closes unavailable for this range.')
  }
  return priceView(s, range, false, other, pair)
}
function refreshChart() {
  stopHero?.()
  const root = $('.benchmark')
  const view = overviewChart()
  root.innerHTML = view.html
  stopHero = view.plot(root)
  document
    .querySelectorAll('.watch-row')
    .forEach((row) => row.setAttribute('aria-pressed', String(row.dataset.chart === symbol)))
}
function selectChart(t, period = range, other = '') {
  if (dlg.open) dlg.close()
  symbol = t
  range = period
  compareTo = other
  if (page !== 'overview') {
    location.hash = 'overview'
    return
  }
  refreshChart()
  if ($('.benchmark').getBoundingClientRect().top < 0)
    $('.benchmark').scrollIntoView({ block: 'start' })
}

function watchlist() {
  const asof = marketDate()
  return `<div class="card-head"><h2>Watchlist</h2><span class="watch-note" title="One-month trend and daily change at the close">${dateLabel(asof, false)} close · 1D %</span>${action('manage', 'Edit watchlist', 'plus')}</div><div class="watch-rows">${
    watch
      .map((t) => {
        const s = byTicker[t]
        return `<button class="watch-row" data-chart="${t}" aria-pressed="${t === symbol}" title="Chart ${t} · ${dateLabel(s.asof)} close">${identity(s, s.asof === asof ? s.name : dateLabel(s.asof, false) + ' close')}${s.prices.length >= 22 ? spark(s.prices) : '<span class="short-trail">—</span>'}<span class="price"><strong>${dollars(last(s))}</strong>${delta(change(s))}</span></button>`
      })
      .join('') ||
    '<button class="empty" data-action="manage">Choose stocks for your watchlist</button>'
  }</div>`
}
function sectorMap() {
  const groups = sectors
    .map((sector, i) => {
      const moves = stocks
        .filter((s) => s.sector === sector && s.asof === marketDate())
        .map((s) => change(s))
        .filter(Number.isFinite)
      return { sector, i, n: moves.reduce((sum, v) => sum + v, 0) / moves.length }
    })
    .filter((g) => Number.isFinite(g.n))
    .sort((a, b) => b.n - a.n)
  const names = {
    'Information Technology': 'Technology',
    'Consumer Discretionary': 'Discretionary',
    'Consumer Staples': 'Staples',
    'Communication Services': 'Communication',
    'Health Care': 'Health care',
  }
  const max = Math.max(...groups.map((g) => Math.abs(g.n)), 0.0001)
  return `<section class="card sectors"><div class="card-head"><h2>Sector performance</h2><span class="meta">1 day</span></div>
    <div class="bars">${groups.map((g) => `<button title="${escape(g.sector)} in screener" data-sector="${g.i}"><span>${escape(names[g.sector] || g.sector)}</span><i class="${tone(g.n)}" style="width:${(100 * Math.abs(g.n)) / max}%"></i>${delta(g.n)}</button>`).join('')}</div></section>`
}
function overview() {
  const view = overviewChart()
  main.innerHTML =
    title() +
    `<div class="overview">
    <section class="card benchmark">${view.html}</section>
    <section class="card watch">${watchlist()}</section>
    <section class="card daily" aria-label="Market movers"></section>
    <section class="card picks"><div class="card-head"><h2>${ic('sparkles')}V6 paper picks</h2><button class="meta" data-action="method">${dateLabel(data.asof, false)} · 40 sessions ${ic('info')}</button></div>
      <div class="pick-row labels"><span>Company</span><span>At signal</span><span>1 day</span><span>1 month</span><span>Win estimate</span></div>
      ${
        data.picks
          .map((p) => {
            const s = data.stocks.find((s) => s.ticker === p.ticker)
            return `<button class="pick-row" data-stock="${s.ticker}">${identity(s)}<span>${dollars(last(s))}</span>${delta(change(s))}${spark(s.prices)}${probability(p.probability)}</button>`
          })
          .join('') || '<p class="empty">No stocks passed the selection rules at this close.</p>'
      }
      <div class="signal-foot">${ic('info')}<span>${data.paper.recorded ? 'V6 estimates the chance of a profitable trade after costs.' : 'Preview only. No signal was recorded for this date.'}</span></div>
    </section>
    ${sectorMap()}
    <section class="card health"><div class="card-head"><h2>Market conditions · ${dateLabel(data.asof, false)}</h2>${action('method', 'About market conditions', 'info')}</div><div class="stats">
    ${metric('Regime', escape(data.market.regime))}${metric('Breadth', pct(data.market.breadth, 1))}${metric('SPY volatility', pct(data.market.volatility, 1))}${metric('SPY vs. 200D', data.market.above200 ? 'Above' : 'Below')}</div></section>
  </div>`
  stopHero = view.plot($('.benchmark'))
  renderSignals()
}
function choices(list, value, kind) {
  return `<div class="switch">${list.map((k) => `<button aria-pressed="${k === value}" data-${kind}="${k}">${k}</button>`).join('')}</div>`
}
function screener() {
  main.innerHTML =
    title() +
    `<section class="card">
    <div class="filters">${choices(['All stocks', 'Gainers', 'Losers', 'V6 picks', 'Watchlist'], screen.mode, 'mode')}
    <label class="input">${ic('search')}<input id="query" type="search" aria-label="Filter by stock" placeholder="Ticker or company"></label>
    <label class="select"><select id="sector" aria-label="Filter by sector"><option value="">All sectors</option>${sectors.map((v) => `<option ${v === screen.sector ? 'selected' : ''}>${escape(v)}</option>`).join('')}</select>${ic('chevron-down')}</label></div>
    <div id="table"></div></section><p class="caption">${marketSource()} · ${capNote()}Older prices show their own dates. V6 estimates are dated ${dateLabel(data.asof)} and cover 40 sessions. A dash means data or a forecast is unavailable.</p>`
  $('#query').value = screen.term
  $('#query').oninput = (e) => {
    screen.term = e.target.value
    screen.page = 1
    table()
  }
  $('#sector').onchange = (e) => {
    screen.sector = e.target.value
    screen.page = 1
    table()
  }
  table()
}
function table() {
  const fields = {
    ticker: 'Company',
    price: 'Price',
    day: '1 day',
    month: '1 month',
    cap: 'Market cap',
    volume: 'Volume',
    score: 'V6 rank score',
    win: 'Win est.',
    net: 'Net est.',
    volatility: 'Volatility',
  }
  const rows = (screen.mode === 'Watchlist' ? allQuotes : stocks).filter(
    (s) =>
      matches(s, screen.term) &&
      (!screen.sector || screen.sector === s.sector) &&
      (screen.mode === 'All stocks' ||
        (screen.mode === 'Gainers' && s.asof === marketDate() && s.day > 0) ||
        (screen.mode === 'Losers' && s.asof === marketDate() && s.day < 0) ||
        (screen.mode === 'Watchlist' && watch.includes(s.ticker)) ||
        (screen.mode === 'V6 picks' && pick(s.ticker))),
  )
  const val = (s) => {
    if (screen.sort === 'price') return last(s)
    if (screen.sort === 'day') return change(s)
    if (screen.sort === 'month') return change(s, 21)
    return s[screen.sort]
  }
  rows.sort((a, b) => {
    if (screen.term.trim()) {
      const rank = relevance(a, screen.term) - relevance(b, screen.term)
      if (rank) return rank
    }
    const x = val(a),
      y = val(b)
    if (x == null || y == null) return (x == null) - (y == null)
    if (x === y) return a.ticker.localeCompare(b.ticker)
    return (screen.desc ? -1 : 1) * (typeof x === 'string' ? x.localeCompare(y) : x - y)
  })
  const limit = 25,
    pages = Math.max(1, Math.ceil(rows.length / limit))
  screen.page = Math.min(screen.page, pages)
  const i = (screen.page - 1) * limit
  $('#table').innerHTML =
    `<div class="scroll"><table><thead><tr><th><span class="sr">Follow</span></th>${Object.entries(
      fields,
    )
      .map(
        ([key, name]) =>
          `<th ${screen.sort === key ? 'aria-sort="' + (screen.desc ? 'descending' : 'ascending') + '"' : ''}><button data-sort="${key}">${name}${screen.sort === key ? ic(screen.desc ? 'chevron-down' : 'chevron-up') : ''}</button></th>`,
      )
      .join('')}</tr></thead><tbody>
    ${rows
      .slice(i, i + limit)
      .map(
        (s) =>
          `<tr data-stock="${s.ticker}"><td>${star(s.ticker)}</td><td><button data-stock="${s.ticker}">${identity(s)}</button></td><td>${datedPrice(s)}</td><td>${delta(change(s))}</td><td>${delta(change(s, 21))}</td><td>${concise(s.cap, true)}</td><td>${concise(s.volume)}</td><td>${s.score?.toFixed(3) ?? '—'}</td><td>${pct(s.win, 1)}</td><td>${delta(s.net)}</td><td>${pct(s.volatility, 1)}</td></tr>`,
      )
      .join('')}</tbody></table></div>
    ${rows.length ? '' : '<div class="empty">No matching stocks. <button data-action="reset">Clear filters</button></div>'}
    <div class="pager"><span>${rows.length ? i + 1 : 0}–${Math.min(rows.length, i + limit)} of ${rows.length} stocks</span><button data-page="${screen.page - 1}" ${screen.page === 1 ? 'disabled' : ''}>Previous</button><button data-page="${screen.page + 1}" ${screen.page === pages ? 'disabled' : ''}>Next</button></div>`
}

const legend = (name, color) =>
  `<span class="legend"><i style="background:var(--${color})"></i>${name}</span>`
function portfolio() {
  const p = data.paper
  const rows = p.signals.filter(
    (s) => portfolioFilter === 'All' || s.status === portfolioFilter.toLowerCase(),
  )
  main.innerHTML =
    title() +
    `<section class="card performance">
    <div class="card-head"><h2>Forward performance</h2><span class="badge">Simulated</span></div>
    <div class="stats">${metric('Value if closed now', dollars(p.nav))}${metric('Net return', delta(p.net))}${metric('SPY return', delta(p.spy))}${metric('Completed wins', pct(p.winRate, 1))}</div>
    ${
      p.curve.length > 1
        ? chartBox('Paper portfolio versus SPY') +
          '<div class="legend-row">' +
          legend('Paper V6', 'purple') +
          legend('SPY', 'green') +
          '</div>'
        : `<div class="waiting">${ic('clock-3')}<div><strong>Waiting for the first market open</strong><p>Signals recorded on ${dateLabel(p.start)} enter at the next available open. The first full 40-session results are due ${dateLabel(p.signals[0].exitDate)}.</p></div></div>`
    }
    <p class="caption">Started ${dateLabel(p.start)} with ${dollars(p.capital)}. ${p.loggedDays} sessions logged · ${p.missingSessions} missed · ${p.closed} completed trades · ${p.open} open · ${p.pending} pending. ${p.halted ? 'New entries halted on ' + dateLabel(p.haltDate) + '.' : ''}</p>
  </section>
  <section class="card"><div class="card-head"><h2>Signal journal</h2>${action('download', 'Download the journal as CSV', 'download')}</div>
    <div class="statuses">${choices(['All', 'Pending', 'Open', 'Closed', 'Unfilled', 'Halted'], portfolioFilter, 'filter')}</div>
    <div class="scroll"><table class="journal"><thead><tr><th>Company</th><th>Status</th><th>Signal</th><th>Entry date</th><th>Planned exit</th><th>Win est.</th><th>Net P&amp;L</th></tr></thead><tbody>
    ${rows.map((s) => `<tr data-stock="${s.ticker}"><td><button data-stock="${s.ticker}">${identity(byTicker[s.ticker])}</button></td><td><span class="badge">${escape(s.status)}</span></td><td>${dateLabel(s.date)}</td><td>${dateLabel(s.entryDate)}</td><td>${dateLabel(s.exitDate)}</td><td>${pct(s.probability, 1)}</td><td class="${tone(s.pnl)}">${dollars(s.pnl)}</td></tr>`).join('')}</tbody></table></div>
    ${rows.length ? '' : '<p class="empty">No signals with this status yet.</p>'}</section>
    <p class="caption">The portfolio divides capital across 40 daily allocations and includes 0.05% costs on each side. Open trades are marked as if sold at the displayed close. Only completed trades count toward win rate. Company details show current estimates.</p>`
  if (p.curve.length > 1)
    chart(
      $('.chart'),
      p.curve.map((c) => c.date),
      [
        { name: 'V6', values: p.curve.map((c) => c.value), color: 'var(--purple)' },
        { name: 'SPY', values: p.curve.map((c) => c.spy), color: 'var(--green)' },
      ],
    )
}
function backtests() {
  const h = historyData[cohort],
    c = h.costs[0]
  main.innerHTML =
    title() +
    `<section class="card performance"><div class="card-head"><h2>Growth of $10,000</h2>${choices(['547 stocks', '502 stocks'], h.equities + ' stocks', 'cohort')}</div>
    <div class="stats">${metric(legend('V6 volatility', 'purple'), pct(c.v6.total_return, 2, true))}${metric(legend('V7 dynamic cash', 'blue'), pct(c.v7.total_return, 2, true))}${metric(legend('SPY', 'green'), pct(c.spy, 2, true))}${metric('V7 max drawdown', delta(c.v7.drawdown))}</div>
    ${chartBox('Growth of ten thousand dollars')}
    <p class="caption">Historical simulation · 0.05% per side · Liquidated at the last close. ${cohort === 'expanded' ? 'Historical membership snapshots may omit delisted names.' : 'Current constituents introduce survivorship bias.'}</p></section>
    <section class="card"><div class="card-head"><h2>Performance after costs</h2><span class="badge">Historical</span></div>
    <div class="scroll"><table class="cases"><thead><tr><th>Cost per side</th><th>V6 net</th><th>V7 net</th><th>SPY</th><th>V7 win rate</th><th>V7 drawdown</th></tr></thead><tbody>
    ${h.costs.map((k) => `<tr><td>${(k.bps / 100).toFixed(2)}%</td><td>${pct(k.v6.total_return)}</td><td>${pct(k.v7.total_return)}</td><td>${pct(k.spy)}</td><td>${pct(k.v7.stock_win_rate)}</td><td class="down">${pct(k.v7.drawdown)}</td></tr>`).join('')}</tbody></table></div>
    <p class="caption">V7 changed how much unused cash went into SPY. At the lowest fee, V7 lagged SPY by ${((c.spy - c.v7.total_return) * 100).toFixed(2)} percentage points. V6 remains the paper reference. Win rates cover ${c.v7.stock_trades.toLocaleString('en-US')} stock trades. These dates have been studied before. <a href="${repo}/tree/main/evaluation/v7" target="_blank" rel="noopener">Read the study</a></p></section>`
  chart(
    $('.chart'),
    h.dates,
    ['v6', 'v7', 'spy'].map((k, i) => ({
      name: k.toUpperCase(),
      values: h[k],
      color: 'var(--' + ['purple', 'blue', 'green'][i] + ')',
    })),
  )
}
function download() {
  const keys = [
    'date',
    'ticker',
    'status',
    'entryDate',
    'exitDate',
    'weight',
    'probability',
    'score',
    'entryPrice',
    'mark',
    'net',
    'pnl',
  ]
  const content = [
    keys.join(','),
    ...data.paper.signals.map((s) =>
      keys
        .map((k) =>
          typeof s[k] === 'number' || /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(s[k] ?? '') ? s[k] : '',
        )
        .join(','),
    ),
  ].join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/csv' }))
  a.download = 'stockpulse-journal-' + data.asof + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
function modal(html, kind) {
  stopQuote?.()
  stopQuote = null
  dlg.className = kind
  dlg.innerHTML = action('close', 'Close dialog', 'x') + html
  if (!dlg.open) dlg.showModal()
  dlg.scrollTop = 0
  clearCharts()
}
const capFilters = { 'All sizes': 0, '$1B+': 1e9, '$10B+': 1e10 }
let signalType = 'Daily move',
  capFilter = 'All sizes',
  depth = 10
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
const concise = (v, usd = false) =>
  Number.isFinite(v) ? (usd ? '$' : '') + compact.format(v) : '—'
function signalPanel() {
  const forecast = signalType === '40-session forecast'
  const stamp = forecast ? data.asof : marketDate()
  // Quote updates between the close and the overnight V6 run must not
  // change the price shown next to yesterday's 40-session estimate.
  const candidates = forecast
    ? data.stocks.map((s) => ({ ...s, asof: data.asof, cap: byTicker[s.ticker].cap }))
    : stocks
  const { highest, lowest } = movers(candidates, forecast, capFilters[capFilter], stamp)
  function side(list, positive) {
    const label = forecast
      ? positive
        ? 'Highest forecasts'
        : 'Lowest forecasts'
      : positive
        ? 'Top gainers'
        : 'Top losers'
    const cls = forecast ? 'forecast' : positive ? 'up' : 'down'
    return `<div class="side">
      <h3 class="${cls}"><svg aria-hidden="true" viewBox="0 0 22 14" width="21" height="14"><path d="${positive ? 'M1 12L8 5L13 9L21 1' : 'M1 2L8 9L13 5L21 13'}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/></svg>${label}${forecast ? '' : `<span>${list.length.toLocaleString('en-US')}</span>`}</h3>
      ${
        list
          .slice(0, depth)
          .map(
            ({ stock: s, value }) => `<button class="leader" data-stock="${s.ticker}">
        ${identity(s)}<span class="size" title="${forecast ? 'V6 win estimate' : 'Market cap'}">${forecast ? pct(s.win, 1) : concise(s.cap, true)}</span>
        <span class="leader-price" title="Closing price · ${dateLabel(s.asof)}">${dollars(last(s))}</span>
        <span class="move ${tone(value)}" title="${forecast ? 'Estimated net return over 40 sessions' : 'Change from previous close'}">${signedPercent(value)}</span>
      </button>`,
          )
          .join('') || '<p class="empty">No matching stocks</p>'
      }
    </div>`
  }
  return `<div class="signal-top"><div><h2>${ic('activity')}Daily signals</h2>
      <span class="meta">${dateLabel(stamp)} · ${forecast ? `${highest.length + lowest.length} V6 estimates` : `${stocks.filter((s) => s.asof === stamp && Number.isFinite(s.day) && (s.cap || 0) >= capFilters[capFilter]).length.toLocaleString('en-US')} stocks`}</span></div>
      <div class="signal-tools">${choices(['Daily move', '40-session forecast'], signalType, 'signal')}
      <label class="select"><select aria-label="Market cap" id="capitalization">${Object.keys(
        capFilters,
      )
        .map((label) => `<option ${label === capFilter ? 'selected' : ''}>${label}</option>`)
        .join('')}</select>${ic('chevron-down')}</label>
      <label class="select"><select aria-label="Rows per side" id="depth">${[5, 10, 20, 50].map((n) => `<option value="${n}" ${n === depth ? 'selected' : ''}>Top ${n}</option>`).join('')}</select>${ic('chevron-down')}</label>
      </div></div>
    <div class="leaderboard">${side(highest, true)}${side(lowest, false)}</div>
    <div class="board-foot"><span>${forecast ? 'V6 win estimate, price at signal and estimated return after costs. Low estimates can still be positive.' : 'Prices and daily change from ' + marketSource() + '. ' + capNote() + 'Thinly traded stocks can have extreme moves.'}</span>
      <span class="rank-links"><a href="#intraday">Intraday movers</a><a href="#screener">Open screener →</a></span>
    </div>`
}
function renderSignals() {
  const el = $('.daily')
  el.innerHTML = signalPanel()
  $('#capitalization').onchange = (e) => {
    if (Object.hasOwn(capFilters, e.target.value)) {
      capFilter = e.target.value
      renderSignals()
      $('#capitalization').focus?.()
    }
  }
  $('#depth').onchange = (e) => {
    if ([5, 10, 20, 50].includes(+e.target.value)) {
      depth = +e.target.value
      renderSignals()
      $('#depth').focus?.()
    }
  }
}
function displaySnapshot(s) {
  const peers = stocks
    .filter(
      (row) =>
        row.sector === s.sector && row.listed && row.asof === s.asof && Number.isFinite(row.day),
    )
    .map((row) => row.day)
  const mean = peers.reduce((sum, v) => sum + v, 0) / peers.length
  const comparison = Number.isFinite(mean)
    ? `<div class="quote-compare"><span>${escape(s.sector)} average</span>${delta(mean)}</div>`
    : ''
  return `<div class="snapshot">
    <div class="quote-value"><strong>${dollars(last(s))}</strong>${delta(s.day)}<span class="period">1 day</span></div>
    <div class="quote-compare"><span>Closing date</span><b>${dateLabel(s.asof)}</b></div>
    ${comparison}
    <p>Longer charts need six consecutive closes. Select 1D to check intraday coverage.</p>
  </div>`
}
function listingFacts(s) {
  if (!s.listed) return ''
  return `<div class="stats stock-facts">
  ${metric('1 day', delta(s.day))}${metric(s.capAsOf && s.capAsOf !== s.asof ? 'Cap · ' + dateLabel(s.capAsOf, false) : 'Market cap', concise(s.cap, true))}
  ${metric('Volume', concise(s.volume))}${metric('Quote date', dateLabel(s.asof, false))}
  </div>`
}
function modelPanel(s, p) {
  if (!s.model)
    return `<div class="inset"><h3>Market data only</h3><p>${escape(s.sector)} · This stock is outside V6’s 502-stock research universe. It has no model forecast or paper allocation.</p><p class="caption">${s.asof === marketFeed?.asof && marketFeed?.provider === 'yahoo' ? 'Yahoo Finance' : 'Market close'} · ${dateLabel(s.asof)} · USD</p></div>`
  return `<div class="inset">
    <div class="card-head"><h3>${ic('sparkles')}Model analysis</h3><span class="meta">${dateLabel(data.asof)}</span></div>
    <p>${escape(s.explanation)}</p>
    ${s.note ? `<p><b>${escape(s.noteProvider)} summary</b> · ${escape(s.note)}</p>` : ''}
    ${p ? `<p class="callout">V6 ${data.paper.recorded ? 'recorded' : 'previewed'} this signal at a ${pct(p.probability, 1)} estimated chance of a net gain.</p>` : ''}
    <div class="stats">${metric('Win estimate', pct(s.win, 1))}${metric('Net estimate', delta(s.net))}${metric('Beat SPY', pct(s.beat, 1))}${metric('Volatility', pct(s.volatility, 1))}</div>
    <p class="caption">Model estimates cover 40 sessions after costs. Annualized volatility uses 63 sessions. ${escape(s.sector)} · ${s.filed ? 'Filed ' + dateLabel(s.filed) + ' · ' : ''}${s.cik ? `<a href="https://www.sec.gov/edgar/browse/?CIK=${s.cik}" target="_blank" rel="noopener">SEC filings</a>` : ''}</p>
    </div>`
}
function board() {
  stopBoard?.()
  main.innerHTML = intradayPage(useWatch)
  stopBoard = mountIntraday(main, { useWatch, watch })
}

function showNow(t) {
  if (!Object.hasOwn(byTicker, t)) return
  detail = t
  modal(intradayQuote(t), 'quick-quote')
  stopQuote = mountIntraday(dlg, { ticker: t })
}

function stock(t) {
  const s = byTicker[t]
  if (!s) {
    dlg.close()
    return
  }
  detail = t
  detailRange = chartRange(s, detailRange)
  const view = priceView(s, detailRange, true)
  modal(
    view.html +
      `<div class="quote-cta"><span>Close · ${dateLabel(s.asof)} · ${dollars(last(s))}</span><button class="reload" data-action="onChart">${ic('chart-line')}Show on overview</button></div>` +
      listingFacts(s) +
      modelPanel(s, pick(t)),
    'detail',
  )
  stopQuote = view.plot(dlg)
}

function search(kind = 'stock') {
  const labels = {
    stock: 'Search stocks',
    star: 'Edit watchlist',
    chart: 'Change chart symbol',
    pair: 'Compare ' + symbol + ' with',
  }
  const comparing = kind === 'pair'
  const selecting = comparing || kind === 'chart'
  modal(
    `<h2 id="title">${labels[kind]}</h2><label class="input">${ic('search')}<input type="search" id="find" placeholder="${comparing ? 'Search stocks with ' + range + ' history' : 'Search ' + stocks.length.toLocaleString('en-US') + ' stocks by name or ticker'}" aria-label="Search ticker or company" autocomplete="off"></label><div class="results"></div>`,
    'finder',
  )
  const input = $('#find'),
    box = $('.results')
  function results() {
    const key = input.value.trim().toUpperCase()
    const list = key
      ? allQuotes
          .filter((s) => matches(s, key))
          .sort((a, b) => relevance(a, key) - relevance(b, key) || (b.cap || 0) - (a.cap || 0))
      : [
          ...new Set([
            ...(selecting ? ['SPY'] : []),
            ...watch,
            ...data.picks.map((p) => p.ticker),
            'MSFT',
            'AMZN',
            'NFLX',
            'AMD',
            'AVGO',
          ]),
        ].map((t) => byTicker[t])
    const visible = []
    for (const s of list) {
      if (!s || (selecting && s.ticker === symbol)) continue
      if (comparing && !comparison(byTicker[symbol], s, range)) continue
      visible.push(s)
      if (visible.length === 40) break
    }
    box.innerHTML =
      visible
        .map(
          (s) =>
            `<div><button data-${kind}="${s.ticker}">${identity(s)}<span>${datedPrice(s)}</span></button>${star(s.ticker)}</div>`,
        )
        .join('') ||
      `<p class="empty">${comparing ? 'No matching stock has enough overlapping closes. Try a shorter range.' : 'No matching stocks in this universe.'}</p>`
  }
  input.oninput = results
  input.onkeydown = (e) => {
    if (e.key === 'Enter') box.querySelector('button')?.click()
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      box.querySelector('button')?.focus()
    }
  }
  input.focus()
  results()
}
function method() {
  modal(
    `<h2 id="title">Data &amp; methodology</h2>
  <h3>Intraday quotes</h3><p>TradingView widgets show delayed US quotes and their own market rankings. StockPulse requests updates every 60 seconds during regular US hours on visible intraday views. The request time is separate from the trade time. These prices never enter the model or the paper journal. Opening a 1D chart or viewing Intraday sends the selected tickers to TradingView. <a href="https://www.tradingview.com/widget-docs/faq/data/" target="_blank" rel="noopener noreferrer">About the delay</a></p>
  <h3>Daily updates</h3><p>${status} · ${dateLabel(data.asof)}. ${marketFeed ? marketFeed.stocks.length.toLocaleString('en-US') + ' US listings through ' + dateLabel(marketFeed.asof) + '. ' : ''}${capNote()}StockPulse checks for published updates every five minutes while this tab is visible and online. ${checked ? 'Last check at ' + checked.toLocaleTimeString('en-US', { timeZone: 'America/New_York' }) + ' ET.' : ''}</p>
  <p>Nasdaq provides the stock directory. When its close is late, StockPulse checks dated Yahoo Finance prices. Backup quotes have no volume field. Stocks with an older date or an unverified daily change are excluded from daily movers. Forecasts stay on their own recorded dates.</p>
  <h3>Market data</h3><p>The benchmark and V6 use adjusted prices from Yahoo Finance through ${dateLabel(data.asof)}. Latest usable SEC filing dated ${dateLabel(data.filingsAsOf)}. Quotes are in USD and may be revised. Daily moves rank the percentage change from the previous close. Market cap filters apply to both columns. Forecast rankings show the highest and lowest estimated net returns. The strategy is long-only. Choose 1D for a delayed TradingView chart. Longer ranges use up to 252 closing sessions. Compare plots percentage changes from the first shared close through the last shared close. The dates above the chart show the matched window. New listings show a closing quote until at least a week is available. Initial histories use Yahoo Finance. Daily quotes use Nasdaq or the dated backup. A gap or inconsistent previous close restarts the chart.</p>
  <h3>Signals and risk</h3><p>V6 ranks stocks by trend (60%), revenue growth (30%) and quality (10%). ${stocks.filter((s) => s.eligible).length} of ${stocks.filter((s) => s.model).length} stocks in the V6 universe have forecasts. The portfolio takes up to three stocks from distinct sectors and adjusts exposure using SPY volatility. A model estimate is uncertain and can be poorly calibrated.</p>
  <p>Signals aim to enter at the next open and exit after 40 sessions. Estimated costs are 0.05% each way. The V7 benchmark model measures the chance of beating SPY over the same period.</p>
  <h3>Market indicators</h3><p>Sector returns are equal-weighted daily averages. Sparklines cover one trading month. Breadth is the share of eligible stocks above their 100-day average. The regime combines breadth with SPY’s 200-day trend. Market volatility uses 21 sessions of SPY returns, annualized.</p>
  <p>Watchlists are saved in this browser. No orders are sent. The paper strategy uses a fixed list of companies and can suffer from survivorship bias.</p>
  <p><a href="${repo}/tree/main/v8" target="_blank" rel="noopener">Source and methodology</a> · <a href="${repo}/tree/v8-data" target="_blank" rel="noopener">Published feed</a> · <a href="licenses.txt" target="_blank" rel="noopener">Licenses</a></p>`,
    'method',
  )
}

function render() {
  if (!data) return
  stopBoard?.()
  stopBoard = null
  stopHero?.()
  stopHero = null
  page = location.hash.slice(1)
  if (!Object.hasOwn(views, page)) page = 'overview'
  document.title = views[page] + ' · StockPulse'
  document
    .querySelectorAll('nav a')
    .forEach((a) =>
      a.hash === '#' + page
        ? a.setAttribute('aria-current', 'page')
        : a.removeAttribute('aria-current'),
    )
  switch (page) {
    case 'intraday':
      board()
      break
    case 'screener':
      screener()
      break
    case 'portfolio':
      portfolio()
      break
    case 'backtests':
      backtests()
      break
    default:
      overview()
  }
  clearCharts()
}
function toggleStar(t) {
  watch = watch.includes(t) ? watch.filter((x) => x !== t) : [t, ...watch]
  save('watch', watch)
  if (page === 'overview') $('.watch').innerHTML = watchlist()
  if (page === 'intraday' && useWatch) board()
  if (page === 'screener' && screen.mode === 'Watchlist') table()
  document
    .querySelectorAll('button.star')
    .forEach((b) => b.setAttribute('aria-pressed', String(watch.includes(b.dataset.star))))
  notify(t + (watch.includes(t) ? ' added to' : ' removed from') + ' watchlist')
}
const actions = {
  sync: () => refreshFeeds(true),
  theme() {
    const value = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'
    theme(value)
    save('theme', value)
    if (page === 'intraday') board()
    if (page === 'overview' && range === '1D') refreshChart()
  },
  search: () => search(),
  manage: () => search('star'),
  symbol: () => search('chart'),
  compare: () => search('pair'),
  unpair() {
    compareTo = ''
    refreshChart()
    $('[data-action="compare"]')?.focus()
  },
  details() {
    detailRange = range
    stock(symbol)
  },
  onChart: () => selectChart(detail, detailRange),
  closePrice() {
    detailRange = '1Y'
    stock(detail)
  },
  method,
  download,
  close: () => dlg.close(),
  reset() {
    screen = { ...screen, term: '', mode: 'All stocks', sector: '', page: 1 }
    screener()
  },
}
document.addEventListener('click', (e) => {
  if (e.target === dlg) {
    const rect = dlg.getBoundingClientRect()
    if (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    )
      dlg.close()
    return
  }
  const b = e.target.closest('button,tr[data-stock]')
  if (!b) return
  const d = b.dataset
  if ((d.action === 'theme' || data) && Object.hasOwn(actions, d.action)) actions[d.action]()
  else if (!data) return
  else if (d.star && Object.hasOwn(byTicker, d.star)) toggleStar(d.star)
  else if (d.stock && Object.hasOwn(byTicker, d.stock)) {
    detailRange = '1Y'
    if (page === 'intraday') showNow(d.stock)
    else stock(d.stock)
  } else if (d.prices && page === 'intraday') {
    useWatch = d.prices === 'watch'
    board()
    if (e.detail === 0) main.querySelector('[data-prices][aria-pressed="true"]')?.focus()
  } else if (d.chart && Object.hasOwn(byTicker, d.chart)) {
    selectChart(d.chart)
  } else if (d.pair && comparison(byTicker[symbol], byTicker[d.pair], range)) {
    selectChart(symbol, range, d.pair)
  } else if (d.period) {
    const root = dlg.open ? dlg : $('.benchmark')
    const s = byTicker[dlg.open ? detail : symbol]
    if (!s || !ranges(s).includes(d.period)) return
    if (dlg.open) {
      detailRange = d.period
      stock(detail)
    } else {
      range = d.period
      refreshChart()
    }
    if (e.detail === 0) root.querySelector('[aria-pressed="true"][data-period]')?.focus()
  } else if (d.signal) {
    if (['Daily move', '40-session forecast'].includes(d.signal)) signalType = d.signal
    renderSignals()
    if (e.detail === 0) $('.daily [data-signal][aria-pressed="true"]')?.focus()
  } else if (d.mode) {
    screen.mode = d.mode
    screen.sort =
      d.mode === 'Gainers' || d.mode === 'Losers' ? 'day' : d.mode === 'V6 picks' ? 'score' : 'cap'
    screen.desc = d.mode !== 'Losers'
    screen.page = 1
    screener()
  } else if (d.sector) {
    screen = { ...screen, term: '', sector: sectors[d.sector], mode: 'All stocks', page: 1 }
    location.hash = 'screener'
  } else if (d.sort) {
    screen.desc = screen.sort === d.sort ? !screen.desc : d.sort !== 'ticker'
    screen.sort = d.sort
    screen.page = 1
    table()
  } else if (d.page) {
    screen.page = +d.page
    table()
    window.scrollTo(0, 0)
  } else if (d.filter) {
    portfolioFilter = d.filter
    portfolio()
    clearCharts()
  } else if (d.cohort) {
    cohort = d.cohort.startsWith('547') ? 'expanded' : 'original'
    backtests()
    clearCharts()
  }
})
document.addEventListener('keydown', (e) => {
  if (
    e.key === '/' &&
    !e.ctrlKey &&
    !e.metaKey &&
    !dlg.open &&
    data &&
    !e.target.matches('input,select,textarea')
  ) {
    e.preventDefault()
    search()
  }
})
dlg.onclose = () => {
  stopQuote?.()
  stopQuote = null
  dlg.replaceChildren()
  clearCharts()
}
window.onhashchange = () => {
  if (dlg.open) dlg.close()
  render()
  window.scrollTo(0, 0)
}
async function json(url, options) {
  const res = await fetch(url, options)
  if (!res.ok) throw Error('Unavailable data')
  return res.json()
}
function valid(d) {
  if (
    !d ||
    !d.paper ||
    d.paper.asof !== d.asof ||
    !d.market ||
    !Array.isArray(d.stocks) ||
    !Array.isArray(d.dates) ||
    d.stocks.some((s) => !s) ||
    d.stocks.length !== 503 ||
    d.dates?.length !== 253 ||
    d.dates.at(-1) !== d.asof
  )
    return false
  const tickers = new Set(d.stocks.map((s) => s.ticker))
  const date = (v) => /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v))
  return (
    ['loggedDays', 'missingSessions', 'closed', 'open', 'pending', 'unfilled'].every(
      (key) => Number.isSafeInteger(d.paper[key]) && d.paper[key] >= 0,
    ) &&
    date(d.paper.start) &&
    (!d.paper.halted || date(d.paper.haltDate)) &&
    tickers.size === 503 &&
    tickers.has('SPY') &&
    d.dates.every((day, i, dates) => date(day) && (!i || day > dates[i - 1])) &&
    date(d.filingsAsOf) &&
    d.stocks.every(
      (s) =>
        typeof s.ticker === 'string' &&
        /^[A-Z][A-Z0-9-]{0,10}$/.test(s.ticker) &&
        (s.score == null || Number.isFinite(s.score)) &&
        (s.filed == null || date(s.filed)) &&
        (!s.cik || /^\d+$/.test(s.cik)) &&
        typeof s.name === 'string' &&
        typeof s.sector === 'string' &&
        Array.isArray(s.prices) &&
        s.prices.length === 253 &&
        s.prices.every((v) => v === null || (Number.isFinite(v) && v > 0)) &&
        last(s) > 0,
    ) &&
    Array.isArray(d.paper.curve) &&
    d.paper.curve.length &&
    d.paper.curve.every((c) => c && date(c.date) && Number.isFinite(c.value)) &&
    Array.isArray(d.picks) &&
    d.picks.every((s) => s && tickers.has(s.ticker) && Number.isFinite(s.probability)) &&
    Array.isArray(d.paper.signals) &&
    d.paper.signals.length > 0 &&
    d.paper.signals.every(
      (s) => s && tickers.has(s.ticker) && date(s.date) && date(s.entryDate) && date(s.exitDate),
    )
  )
}
function mount(feed) {
  data = feed
  allQuotes = mergeQuotes(data, marketFeed)
  byTicker = Object.fromEntries(allQuotes.map((s) => [s.ticker, s]))
  stocks = allQuotes.filter((s) => s.ticker !== 'SPY')
  watch = Array.isArray(watch)
    ? watch.filter((t) => typeof t === 'string' && Object.hasOwn(byTicker, t))
    : []
  sectors = [...new Set(stocks.map((s) => s.sector))].sort()
  render()
}
async function start() {
  try {
    const [initial, h, market] = await Promise.all([
      json('data.json'),
      json('history.json'),
      json('market.json').catch(() => null),
    ])
    if (!valid(initial)) throw Error('Invalid snapshot')
    historyData = h
    if (validMarket(market)) marketFeed = market
    mount(initial)
  } catch {
    main.innerHTML =
      '<p class="empty" role="alert">Market data unavailable. Reload the page to try again.</p>'
    return
  }
  await refreshFeeds()
  watchFeeds(refreshFeeds)
}

async function refreshFeeds(manual = false) {
  if (checking) return
  checking = true
  if (manual) updateClock()
  try {
    const live = (url) =>
      json(url, {
        cache: 'no-cache',
        credentials: 'omit',
        signal: AbortSignal.timeout(15000),
      }).catch(() => null)
    const [remote, market] = await Promise.all([
      live(source),
      live(source.replace('/data.json', '/market.json')),
    ])
    const target = expectedClose()
    const accept =
      valid(remote) &&
      remote.asof >= data.asof &&
      remote.paper.recorded &&
      (!target || remote.asof <= target)
    // A late CDN response must never downgrade a corrected primary close to
    // the same day's backup or roll either feed back to an older date.
    const acceptMarket =
      validMarket(market) &&
      (!target || market.asof <= target) &&
      (!marketFeed ||
        market.asof > marketFeed.asof ||
        (market.asof === marketFeed.asof && (!market.provider || marketFeed.provider === 'yahoo')))
    failed = !accept || !acceptMarket
    checked = new Date()
    if (accept) status = 'Published V6 close'
    const refreshModel = accept && JSON.stringify(remote) !== JSON.stringify(data)
    const refreshMarket = acceptMarket && JSON.stringify(market) !== JSON.stringify(marketFeed)
    if (refreshModel || refreshMarket) {
      const input = $('#query')
      const focused = input && document.activeElement === input
      const scroll = $('.watch-rows')?.scrollTop
      if (refreshMarket) marketFeed = market
      mount(refreshModel ? remote : data)
      if (focused && $('#query')) {
        $('#query').focus({ preventScroll: true })
        $('#query').setSelectionRange(input.selectionStart, input.selectionEnd)
      }
      if (scroll && $('.watch-rows')) $('.watch-rows').scrollTop = scroll
      if (dlg.open && dlg.classList.contains('detail')) stock(detail)
      if (dlg.open && dlg.classList.contains('finder')) $('#find').oninput()
    }
    if (dlg.open && dlg.classList.contains('method') && (refreshModel || refreshMarket)) method()
    if (manual) {
      if (failed) notify('Some feeds were unavailable. Kept the latest verified closes.')
      else
        notify(refreshModel || refreshMarket ? 'Daily data updated' : 'No newer published closes')
    }
  } finally {
    checking = false
    updateClock()
  }
}
start()
