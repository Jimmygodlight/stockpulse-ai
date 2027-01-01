import { requestDownload } from './download.js?v=42'
import { compareCloses } from './comparison.js'
import { comparisonView } from './compare-view.js'
import {
  compareLimit,
  comparePeriods,
  comparisonHash,
  comparisonRoute,
  comparisonLink,
  comparisonCSV,
} from './compare-tools.js'
import { readJson, validHistory, validModel } from './feed-validation.js'
import { accepted, filingNotice, savedSnapshots, saveSnapshot } from './snapshots.js'
import { session } from './session.js'
import { startClock } from './refresh-clock.js'
import { minuteChart } from './minutes.js'
import { createFeed } from './practice-feed.js'
import { createMonitor, leaders } from './monitor.js'
import { createPractice, practiceStorageKey } from './practice-view.js?v=42'
import { createAlerts } from './alerts.js'
import { mountScreens, passesLimits } from './screens.js'
import { studyControls, studySeries, toggleStudy } from './studies.js'
import { mountHeatmap } from './heatmap.js'
import { forecastWindow, scenarioRange, historicalRange, signalDrivers } from './forecast.js'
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
  overview: 'Stock forecasts',
  intraday: 'Intraday market',
  screener: 'Stock screener',
  compare: 'Compare stocks',
  portfolio: 'Paper portfolio',
  practice: 'Practice account',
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
  let raw
  try {
    raw = localStorage.getItem('sp8.' + key)
  } catch {
    return other
  }
  if (raw == null) return other
  // A damaged ledger is different from a new account. Keep the stored
  // history untouched until the user explicitly restores or resets it.
  try {
    const value = JSON.parse(raw)
    return key === practiceStorageKey ? value : (value ?? other)
  } catch {
    return key === practiceStorageKey ? null : other
  }
}
const save = (key, val) => {
  try {
    localStorage.setItem('sp8.' + key, JSON.stringify(val))
    return true
  } catch {
    notify('Storage blocked. Changes last for this session.')
    return false
  }
}

let stopBoard,
  stopHero,
  stopQuote,
  useWatch = false
let data, byTicker, stocks, sectors, historyData, page, toastTimeout
// A new listing can be missing from the bundled or temporarily stale directory.
// Keep valid saved symbols independent of the quotes available for display.
function readWatch() {
  const items = get('watch', ['AAPL', 'NVDA', 'TSLA', 'META', 'GOOGL'])
  return Array.isArray(items)
    ? [...new Set(items.filter((t) => typeof t === 'string' && /^[A-Z][A-Z0-9-]{0,10}$/.test(t)))]
    : []
}
let savedWatch = readWatch()
let sessionWatch = false
let watch = []
const visibleWatch = () => savedWatch.filter((t) => Object.hasOwn(byTicker, t))
let cohort = 'expanded',
  symbol = 'SPY',
  compareTo = '',
  range = '1Y',
  detail = '',
  detailRange = '1Y',
  portfolioFilter = 'All'
let studies = [],
  detailStudies = [],
  mapActive = false
let watchRange = '1D'
let stockSymbol,
  stockRange,
  stockStudies = [],
  returnToWatch
let screen = { term: '', sector: '', mode: 'All stocks', sort: 'cap', desc: true, page: 1 }
function theme(value) {
  document.documentElement.dataset.theme = value
  $('#theme').innerHTML = ic(value === 'light' ? 'moon' : 'sun')
}
theme(get('theme', 'dark') === 'light' ? 'light' : 'dark')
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
    bg = '#c91c36'
    fg = '#fff'
    content = '<b class="shield">66</b>'
  } else if (t === 'WELL') {
    bg = '#0e7972'
    fg = 'white'
    content = '<b class="well">W</b>'
  } else {
    bg = `hsl(${[...t].reduce((n, l) => 31 * n + l.charCodeAt(0), 0) % 360} 48% 32%)`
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
let checking = false
let reportCheck = false
let checked = null
let failed = false
let marketVerified = false
let modelVerified = false
let benchmarkVerified = false
let forecastDates
let modelByTicker

function feedStatus() {
  const target = expectedClose()
  const directory = marketFeed?.asof
  const latest = marketDate()
  const older = stocks.filter((s) => s.asof < latest).length
  const priceLag = target && (!directory || directory < target)
  const modelLag = data.asof < latest || (target && data.asof < target)
  const stamp = checked?.toLocaleTimeString('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: '2-digit',
  })
  const notes = []
  if (failed) {
    const which =
      !marketVerified && !modelVerified
        ? 'either feed'
        : !marketVerified
          ? 'the price feed'
          : 'the forecast feed'
    notes.push(`Could not verify ${which}. Showing saved data where needed.`)
  }
  if (!directory) notes.push('US directory unavailable. Showing research stocks only.')
  else if (priceLag) notes.push(`Waiting for the ${dateLabel(target, false)} price file.`)
  if (older)
    notes.push(
      `${older.toLocaleString('en-US')} older ${older === 1 ? 'quote is' : 'quotes are'} excluded from daily movers.`,
    )
  const filings = filingNotice(data.filingsAsOf, target)
  if (filings) notes.push(filings)
  const waiting = failed || !checked || !target || modelLag || priceLag || filings
  const status = !checked
    ? 'Saved data'
    : failed
      ? 'Last available'
      : !target
        ? 'Dated snapshot'
        : modelLag
          ? 'Forecast pending'
          : priceLag
            ? 'Prices pending'
            : filings
              ? 'Filings due'
              : 'Up to date'
  const title = checking
    ? 'Checking feeds'
    : 'Check daily updates' + (stamp ? ' · Last checked ' + stamp + ' ET' : '')
  return `<div class="status-strip">
    <button class="data-state ${waiting ? 'waiting-data' : ''}" data-action="method" aria-label="${status}. Data status and methodology" title="Data sources and update schedule">${ic(waiting ? 'clock-3' : 'circle-check')}${status}</button>
    <div class="feed-line"><b>Prices</b> <time datetime="${directory || data.asof}">${dateLabel(directory || data.asof)}</time><span>${directory ? directorySource() : 'Yahoo Finance'}</span></div>
    <div class="feed-line"><b>Forecasts</b> <time datetime="${data.asof}">${dateLabel(data.asof)}</time><span>Yahoo Finance + SEC</span></div>
    <div class="poll-line"><span>Daily<span class="poll-extra"> updates</span> · Checks every 5 min</span><button class="iconbtn check-feeds" data-action="sync" aria-label="Check daily updates" title="${title}" ${checking ? 'disabled' : ''}>${ic('repeat')}</button></div>
    </div>${notes.length ? `<p class="sync-note">${notes.join(' ')}</p>` : ''}`
}
function title(extra = '') {
  return `<div class="heading"><h1>${views[page]}</h1>${extra || `<button class="date" data-action="method">${ic('info')}Data & methodology</button>`}</div>`
}
function updateClock() {
  const el = $('.daily-health')
  if (el) el.innerHTML = feedStatus()
}
// Feed warnings can wrap to several lines. Keep focus and scroll targets below the sticky band.
new ResizeObserver(([entry]) => {
  document.documentElement.style.setProperty('--status-height', entry.target.offsetHeight + 'px')
}).observe($('.data-band'))

function directorySource() {
  return marketFeed?.provider === 'yahoo' ? 'Yahoo Finance' : 'Nasdaq'
}
function quoteSource(s) {
  if (!s.listed || s.asof > marketFeed?.asof) return 'Yahoo Finance'
  if (s.asof < marketFeed?.asof) return 'Saved close'
  return directorySource()
}
function quoteCaption(s, other, pair) {
  const when = pair ? pair.dates.at(-1) : s.asof
  const sources = [...new Set((pair ? [s, other] : [s]).map(quoteSource))]
  return `<div class="chart-source">Close · ${dateLabel(when)} · ${sources.join(' + ')} · Daily</div>`
}
function windowLabel() {
  if (!forecastDates) return '40 trading sessions'
  const { entryDate, exitDate } = forecastDates
  return `${dateLabel(entryDate, entryDate.slice(0, 4) !== exitDate.slice(0, 4))} – ${dateLabel(exitDate)} · 40 trading sessions`
}
function forecastSource() {
  return `Cutoff ${dateLabel(data.asof)} · Yahoo Finance + SEC · Scheduled nightly`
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
  if (!marketFeed || marketFeed.asof < data.asof) return 'Yahoo Finance · research stocks'
  return directorySource()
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
function priceView(s, period, isDetail = false, other = null, pair = null, standalone = false) {
  const selectedStudies = standalone ? stockStudies : isDetail ? detailStudies : studies
  const name = standalone
    ? `<h1>${s.ticker}</h1>`
    : isDetail
      ? `<h2 id="title">${s.ticker}</h2>`
      : `<h2><button class="symbol" data-action="symbol" aria-label="Change chart symbol, currently ${s.ticker}" aria-haspopup="dialog">${s.ticker}${ic('chevron-down')}</button></h2>`
  const tools = isDetail
    ? ''
    : (s.ticker === 'SPY'
        ? ''
        : '<button class="back-spy" data-chart="SPY" title="Return to SPY">SPY</button>') +
      action('chartAlert', 'Set a closing price alert for ' + s.ticker, 'bell') +
      action('details', 'View ' + s.ticker + ' details', 'maximize-2')
  const head = `<div class="quote-head"><div class="quote-name">${logo(s.ticker)}
    ${name}<span class="company" title="${escape(s.name)}">${escape(s.name)}</span>${star(s.ticker)}${tools}
    </div>
    <div class="switch" role="group" aria-label="Chart range">${ranges(s)
      .map(
        (k) =>
          `<button data-period="${k}" aria-pressed="${period === k}"${k === '1D' ? ' title="One day · Delayed TradingView quotes"' : ''}>${k}</button>`,
      )
      .join(
        '',
      )}</div></div>${period !== '1D' ? `<div class="price-caption" data-spot="${s.ticker}" data-format="screen"></div>` : ''}`
  let body
  if (period === '1D') {
    body =
      `<div class="tracked-price"><div data-spot="${s.ticker}" data-format="detail">${monitor.content(s.ticker, 'detail')}</div><button class="reload" data-chart-feed data-minutes="${s.ticker}" ${feed.connected() ? '' : 'hidden'}>My 1D chart</button><button class="practice-button" data-practice="${s.ticker}">Practice trade</button></div>` +
      dayChart()
  } else if (period === 'Close') {
    body = displaySnapshot(s)
  } else if (pair) {
    body = relativeQuote(s, other, pair)
  } else {
    const move = change(s, periods[period])
    const diff = last(s) - s.prices.at(-1 - periods[period])
    body = `<div class="quote-value"><strong>${dollars(last(s))}</strong><span class="change ${tone(move)}">${move > 0 ? '+' : ''}${diff.toFixed(last(s) < 1 ? 4 : 2)} (${signedPercent(move)})</span><span class="period${!isDetail && s.asof !== marketDate() ? ' dated' : ''}">${period}${!isDetail && s.asof !== marketDate() ? ' · ' + dateLabel(s.asof, false) : ''}</span>
      ${isDetail ? '' : `<button class="reload compare" title="Compare performance" data-action="compare" aria-haspopup="dialog">${ic('layers-3')}<span>Compare</span></button>`}
      </div>${studyControls(s, selectedStudies, periods[period])}${chartBox(s.ticker + ' close in USD')}`
  }
  return {
    html: `<div class="quote${period === '1D' ? ' day-view' : ''}${period === 'Close' ? ' short-view' : ''}">${head}${body}${period === '1D' || period === 'Close' ? '' : quoteCaption(s, other, pair)}</div>`,
    plot(root) {
      clearCharts()
      if (period === '1D')
        return mountIntraday(root, {
          ticker: s.ticker,
          history: s,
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
        ...studySeries(s, periods[period], selectedStudies),
      ])
    },
  }
}

function overviewChart() {
  if (mapActive)
    return {
      html: '',
      plot(root) {
        clearCharts()
        return mountHeatmap(root, stocks, marketDate())
      },
    }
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
  document
    .querySelectorAll('[data-market-view]')
    .forEach((b) =>
      b.setAttribute(
        'aria-pressed',
        String(b.dataset.marketView === (mapActive ? 'map' : 'chart')),
      ),
    )
  stopHero = view.plot(root)
  monitor.route()
  document
    .querySelectorAll('.watch-row')
    .forEach((row) =>
      row.setAttribute('data-selected', String(!mapActive && row.dataset.chart === symbol)),
    )
}
function selectChart(t, period = range, other = '') {
  returnToWatch = null
  if (dlg.open) dlg.close()
  mapActive = false
  symbol = t
  range = period
  compareTo = other
  if (page !== 'overview') {
    location.hash = 'overview'
    return
  }
  refreshChart()
  const top = $('.benchmark').getBoundingClientRect().top
  if (top < $('.data-band').clientHeight || top > window.innerHeight - 180)
    $('.benchmark').scrollIntoView({ block: 'start' })
}

function breadthBar() {
  const date = marketDate()
  let rising = 0,
    falling = 0,
    flat = 0
  for (const stock of stocks) {
    if (stock.asof !== date || !Number.isFinite(stock.day)) continue
    if (stock.day > 0) rising++
    else if (stock.day < 0) falling++
    else flat++
  }
  const total = rising + falling + flat
  if (!total) return ''
  return `<div class="breadth-meter" role="group" aria-label="Changes at the ${dateLabel(date)} close">
  <button data-breadth="up" class="up">${rising.toLocaleString('en-US')} up</button>
  <span class="distribution" title="${flat} unchanged · ${dateLabel(date)}"><i style="width:${(100 * rising) / total}%"></i><i style="width:${(100 * falling) / total}%"></i></span>
  <button data-breadth="down" class="down">${falling.toLocaleString('en-US')} down</button><span class="breadth-date">${dateLabel(date, false)} close</span></div>`
}

function insight(s) {
  const raw = modelByTicker[s.ticker]
  const history = s.prices.slice(-253)
  const full = history.length === 253 && history.every((p) => Number.isFinite(p) && p > 0)
  const low = full ? Math.min(...history) : 0,
    high = full ? Math.max(...history) : 0
  const point = high > low ? (100 * (last(s) - low)) / (high - low) : 50
  const facts = raw?.filed && (Number.isFinite(raw.roa) || Number.isFinite(raw.growth))
  const hasHistory = history.length >= 6
  if (!hasHistory && !facts) return ''
  return `<section class="insight">
    ${
      hasHistory
        ? `<h3>Price performance <span>Through ${dateLabel(s.asof)}</span></h3>
      <div class="horizons">${Object.entries(periods)
        .map(([label, n]) => `<div>${label}${delta(change(s, n))}</div>`)
        .join('')}</div>`
        : ''
    }
    ${full ? `<div class="year-band"><span>1Y closing range</span><b>${dollars(low)}</b><span class="year-track"><i style="left:${point}%"></i></span><b>${dollars(high)}</b></div>` : ''}
    ${facts ? `<div class="filing"><span>SEC filing · ${dateLabel(raw.filed)}</span><span>Revenue growth <b>${pct(raw.growth, 1, true)}</b></span><span>Return on assets <b>${pct(raw.roa, 1)}</b></span></div>` : ''}
  </section>`
}

function watchlist() {
  const asof = marketDate()
  // A daily snapshot cannot supply intraday points. Keep the one-month
  // reference neutral on 1D, then line up both horizons on longer ranges.
  const trend = watchRange === '1D' ? '1M' : watchRange
  const sessions = periods[trend]
  return `<div class="card-head"><h2>Watchlist</h2><span class="watch-note">${trend} trend · ${dateLabel(asof, false)} close</span>${action('manage', 'Edit watchlist', 'plus')}</div>
  <div class="watch-options"><button class="compare-watch" data-action="compareWatch" aria-label="Compare watchlist" title="Compare up to five stocks with SPY · ${watchRange === '1D' ? '1W' : watchRange} closes">${ic('chart-line')}Compare</button><div class="switch" role="group" aria-label="Watchlist price change">${['1D', '1W', '1M', '3M', '1Y'].map((k) => `<button data-watch-range="${k}" aria-pressed="${watchRange === k}">${k}</button>`).join('')}</div></div>
  <div class="watch-rows">${
    watch
      .map((t) => {
        const s = byTicker[t]
        const trace = spark(s.prices, sessions, watchRange === '1D')
        return `<a class="watch-row" href="#stock/${t}" data-chart="${t}" data-selected="${!mapActive && t === symbol}" title="View ${t} stock page · ${dateLabel(s.asof)} close · ${trend} trend and ${watchRange} change">${identity(s, s.asof === asof ? s.name : dateLabel(s.asof, false) + ' close')}${trace || '<span class="short-trail">—</span>'}<span class="price" ${watchRange === '1D' ? `data-spot="${t}" data-format="watch"` : ''}>${watchRange === '1D' ? monitor.content(t, 'watch') : `<strong>${dollars(last(s))}</strong>${delta(change(s, periods[watchRange] || 1))}`}</span></a>`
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
function estimate(value) {
  return `<span class="${tone(value)}">${pct(value, 1, true)}</span>`
}
function intervalText(range) {
  return range ? `${pct(range.low, 1, true)} to ${pct(range.high, 1, true)}` : 'Unavailable'
}
function forecastDeck() {
  const selected = data.picks.map((p) => modelByTicker[p.ticker]).filter((s) => s?.eligible)
  const total = data.stocks.filter((s) => s.eligible).length
  return `<section class="forecast-deck" aria-label="Current stock forecasts">
    <div class="heading">
      <div><h1>Stock forecasts</h1><p class="window">${ic('calendar-days')}${windowLabel()}</p></div>
      <button class="explore" data-action="forecasts">All ${total} forecasts</button>
    </div>
    <div class="card focus-list">${
      selected
        .map(
          (s) => `<button class="focus-stock" data-stock="${s.ticker}" aria-haspopup="dialog">
        <span class="focus-name">${identity(s)}<span class="sector-name">${escape(s.sector)}</span></span>
        <span class="focus-values"><span>Est. net return<strong>${estimate(s.net)}</strong></span>
          <span>Chance of gain<strong>${pct(s.win, 1)}</strong></span>
          <span class="reason">Why this signal? ${ic('info')}</span>
        </span>
        <span class="range-note">Illustrative range <b>${intervalText(scenarioRange(s))}</b></span>
      </button>`,
        )
        .join('') ||
      '<p class="empty">No stocks passed the selection rules at this close. Browse all forecasts to review the estimates.</p>'
    }
    </div>
    <div class="forecast-meta"><span>${data.paper.recorded ? 'Paper picks' : 'Preview'} · ${forecastSource()}</span><button data-action="method">${ic('info')} How to read these estimates</button></div>
  </section>`
}
function overview() {
  const view = overviewChart()
  main.innerHTML =
    forecastDeck() +
    `<div class="market-heading"><h2 class="section-title">Market overview</h2>
      ${breadthBar()}
      <div class="switch" role="group" aria-label="Market view"><button data-market-view="chart" aria-pressed="${!mapActive}">${ic('chart-line')}Chart</button><button data-market-view="map" aria-pressed="${mapActive}">${ic('layout-dashboard')}Heatmap</button></div></div>
    <div class="overview">
    <section class="card benchmark">${view.html}</section>
    <section class="card watch">${watchlist()}</section>
    <section class="card daily" aria-label="Market movers"></section>
    <section class="card health"><div class="card-head"><h2>Market conditions · ${dateLabel(data.asof, false)}</h2>${action('method', 'About market conditions', 'info')}</div><div class="stats">
    ${metric('Regime', escape(data.market.regime))}${metric('Breadth', pct(data.market.breadth, 1))}${metric('SPY volatility', pct(data.market.volatility, 1))}${metric('SPY vs. 200D', data.market.above200 ? 'Above' : 'Below')}</div>
    <p class="caption">Breadth measures how many eligible stocks are above their 100-day average. SPY volatility measures how much the market has moved over 21 sessions, scaled to a year.</p></section>
    ${sectorMap()}
  </div>`
  stopHero = view.plot($('.benchmark'))
  renderSignals()
}

function choices(list, value, kind) {
  return `<div class="switch">${list.map((k) => `<button aria-pressed="${k === value}" data-${kind}="${k}">${k}</button>`).join('')}</div>`
}
const rowsPerPage = 25
function pageControls(total, current, journal = false) {
  const pages = Math.max(1, Math.ceil(total / rowsPerPage))
  const first = total ? (current - 1) * rowsPerPage + 1 : 0
  const last = Math.min(total, current * rowsPerPage)
  const kind = journal ? 'journal' : 'stock'
  const noun = journal ? 'signal' : 'stock'
  const count = total === 1 ? `1 ${noun}` : `${first}–${last} of ${total} ${noun}s`
  const attr = journal ? 'data-journal-page' : 'data-page'
  const choices =
    pages > 1
      ? `<label class="page-select">Page <select id="${kind}-page-number" aria-label="${journal ? 'Journal' : 'Screener'} page">${Array.from({ length: pages }, (_, i) => `<option value="${i + 1}" ${i + 1 === current ? 'selected' : ''}>${i + 1}</option>`).join('')}</select> of ${pages}</label>`
      : ''
  return `<div class="pager">
    <span role="status">${count}</span>
    ${choices}
    <button ${attr}="${current - 1}" ${current === 1 ? 'disabled' : ''}>Previous</button>
    <button ${attr}="${current + 1}" ${current === pages ? 'disabled' : ''}>Next</button>
  </div>`
}
function bindPageSelect(selector, count, move) {
  const picker = $(selector)
  if (!picker) return
  picker.onchange = () => {
    const target = Number(picker.value)
    if (Number.isSafeInteger(target) && target >= 1 && target <= Math.ceil(count / rowsPerPage))
      move(target, true)
  }
}
function movePage(number, focus, journal = false) {
  const id = journal ? '#journal-table' : '#table'
  const left = $(id + ' .scroll').scrollLeft
  if (journal) {
    journalPage = number
    renderJournal(left)
  } else {
    screen.page = number
    table(left)
  }
  $(id).scrollIntoView({ block: 'start' })
  if (focus) $(id + ' tbody button[data-stock]')?.focus({ preventScroll: true })
}

let selectingStocks = false
let selectedStocks = []
let compared, comparedData

function compareTray() {
  $('#compare-tray').innerHTML = selectingStocks
    ? `<div class="compare-selection">
      <span role="status">${selectedStocks.length ? selectedStocks.length + ' of ' + compareLimit + ' selected' : 'Choose up to five stocks across pages'}</span>
      ${selectedStocks.map((t) => `<button class="compare-chip" data-compare-toggle="${t}" aria-label="Remove ${t} from selection">${t}${ic('x')}</button>`).join('')}
      ${
        selectedStocks.length
          ? `<button data-action="clearComparison">Clear</button>
      <a class="practice-button" href="${comparisonHash(selectedStocks)}">Compare with SPY</a>`
          : ''
      }
    </div>`
    : ''
}
function toggleComparison(t) {
  if (!selectingStocks || page !== 'screener' || t === 'SPY') return
  if (selectedStocks.includes(t)) selectedStocks = selectedStocks.filter((item) => item !== t)
  else if (!Object.hasOwn(byTicker, t)) return
  else if (selectedStocks.length >= compareLimit) {
    notify('Remove a stock to compare another.')
    return
  } else selectedStocks.push(t)
  paintSelection()
}
function paintSelection() {
  compareTray()
  document.querySelectorAll('#table [data-compare-toggle]').forEach((button) => {
    button.setAttribute(
      'aria-pressed',
      String(selectedStocks.includes(button.dataset.compareToggle)),
    )
  })
}
const compareToggle = (t) =>
  selectingStocks && t !== 'SPY'
    ? `<button data-compare-toggle="${t}" aria-label="Compare ${t}" aria-pressed="${selectedStocks.includes(t)}">${ic('check')}</button>`
    : ''
const watchComparison = () => watch.filter((t) => t !== 'SPY').slice(0, compareLimit)

function comparePage() {
  const { tickers, period } = compared
  const selection = tickers.filter((t) => Object.hasOwn(byTicker, t)).map((t) => byTicker[t])
  const missing = tickers.filter((t) => !Object.hasOwn(byTicker, t))
  comparedData = compareCloses(selection, byTicker.SPY, comparePeriods[period])
  const view = selection.length ? comparisonView(comparedData, selection, period) : null
  const available = comparedData.rows.some((r) => r.values.length)
  main.innerHTML = `<article class="comparison">
    <div class="stock-path"><a href="#overview">Market overview</a><span aria-hidden="true">/</span><a href="#screener">Screener</a></div>
    <div class="heading"><h1>Compare stocks</h1>
      <div class="compare-actions">
        <button class="reload" data-action="exportComparison" ${available ? '' : 'disabled'} title="Download daily percentage returns">${ic('download')}Export CSV</button>
        <button class="reload" data-action="copyComparison" ${selection.length ? '' : 'disabled'} title="Copy a link with the selected tickers and period">${ic('external-link')}Copy link</button>
      </div>
    </div>
    <div class="compare-pickers">
      <div class="compare-selection" role="group" aria-label="Stocks to compare">
      ${tickers.map((t) => `<button class="compare-chip" data-compare-remove="${t}" aria-label="Remove ${t} from comparison">${logo(t)}${t}${ic('x')}</button>`).join('')}
      <button class="compare-add" data-action="addComparison" ${tickers.length >= compareLimit ? 'disabled' : ''}>${ic('plus')}Add stock</button>
      </div>
      <div class="switch" role="group" aria-label="Comparison period">${Object.keys(comparePeriods)
        .map(
          (p) => `<button aria-pressed="${period === p}" data-compare-period="${p}">${p}</button>`,
        )
        .join('')}</div>
    </div>
    ${missing.length ? `<p class="caption" role="status">${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} unavailable in the current directory.</p>` : ''}
    ${
      view?.html ||
      `<section class="card compare-empty"><h2>How did your stocks perform against SPY?</h2><p>Add up to five stocks to compare returns and drawdowns over the same trading days.</p>
      ${watchComparison().length ? '<button class="practice-button" data-action="compareWatch">Use watchlist</button>' : ''}</section>`
    }
    ${view ? `<p class="caption">Daily closes from ${[...new Set([byTicker.SPY, ...selection].map(quoteSource))].join(' and ')}. Price returns exclude trading costs. Links include the tickers and period and use the latest available closes.</p>` : ''}
  </article>`
  view?.plot(main)
}
function editComparison(tickers, period, focus) {
  // Range and ticker edits form one visit so Back returns to the screener.
  const hash = comparisonHash(tickers, period)
  window.history.replaceState(null, '', hash)
  compared = comparisonRoute(hash.slice(1))
  comparePage()
  clearCharts()
  $(focus)?.focus({ preventScroll: true })
}
async function copyComparison() {
  const selection = compared
  const link = comparisonLink(
    window.location.href,
    comparisonHash(compared.tickers, compared.period),
  )
  if (!link) return
  try {
    await window.navigator.clipboard.writeText(link)
    notify('Comparison link copied')
  } catch {
    if (dlg.open || compared !== selection) return
    modal(
      `<h2 id="title">Share comparison</h2><p>Copy the link below. It includes the tickers and period.</p>
      <input readonly aria-label="Comparison link" class="input" id="comparison-url">`,
      'compare-share',
    )
    const field = $('#comparison-url')
    field.value = link
    field.select()
  }
}

function screener() {
  main.innerHTML =
    title(
      `<button class="reload select-comparison" data-action="selectComparison" aria-pressed="${selectingStocks}" aria-controls="compare-tray">${ic('chart-line')}${selectingStocks ? 'Cancel selection' : 'Compare stocks'}</button>`,
    ) +
    `<section class="card">
    <div class="filters">${choices(['All stocks', 'Gainers', 'Losers', 'Forecasts', 'Paper picks', 'Watchlist'], screen.mode, 'mode')}
    <label class="input">${ic('search')}<input id="query" type="search" aria-label="Filter by stock" placeholder="Ticker or company"></label>
    <label class="select"><select id="sector" aria-label="Filter by sector"><option value="">All sectors</option>${screen.sector && !sectors.includes(screen.sector) ? `<option selected disabled>${escape(screen.sector)} (unavailable)</option>` : ''}${sectors.map((v) => `<option ${v === screen.sector ? 'selected' : ''}>${escape(v)}</option>`).join('')}</select>${ic('chevron-down')}</label></div>
    <div id="screen-tools"></div><div id="compare-tray"></div>
    <div class="table-key">Forecasts · ${windowLabel()} · Cutoff ${dateLabel(data.asof)}${['Forecasts', 'Paper picks'].includes(screen.mode) ? '<br>Ranges illustrate risk and have no assigned probability.' : ''}
      <details><summary>How to read the columns</summary>
        Search shows the closest matches first. Select a column to sort all matches.
        Rank reflects trend, revenue growth and financial quality. Gain chance and net return are estimates after costs. Volatility measures recent daily swings scaled to a year.
      </details>
    </div>
    <div id="table"></div></section><p class="caption">${marketSource()} · ${capNote()}Older prices show their own dates. Yahoo Finance + SEC forecasts update overnight. A dash means data or a forecast is unavailable.</p>`
  $('#query').value = screen.term
  $('#query').oninput = (e) => {
    screen.term = e.target.value
    screen.columnSort = false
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
function table(scrollLeft = 0) {
  const showForecast = ['Forecasts', 'Paper picks'].includes(screen.mode)
  const company = { ticker: 'Company' }
  const estimates = {
    net: 'Est. net return',
    win: 'Gain chance',
    volatility: 'Volatility',
    score: 'Rank score',
  }
  const marketFields = {
    price: 'Close',
    day: '1 day',
    month: '1 month',
    cap: 'Market cap',
    volume: 'Volume',
  }
  const fields = showForecast
    ? {
        ...company,
        net: estimates.net,
        win: estimates.win,
        range: 'Illustrative range',
        volatility: estimates.volatility,
        score: estimates.score,
        price: 'Latest close',
      }
    : { ...company, ...marketFields, ...estimates }
  const cell = (s, key) => {
    switch (key) {
      case 'ticker':
        return `<button data-stock="${s.ticker}">${identity(s)}</button>`
      case 'price':
        return (
          datedPrice(s) +
          `<span data-spot="${s.ticker}" data-format="screen">${monitor.content(s.ticker, 'screen')}</span>`
        )
      case 'day':
        return delta(change(s))
      case 'month':
        return delta(change(s, 21))
      case 'cap':
        return concise(s.cap, true)
      case 'volume':
        return concise(s.volume)
      case 'score':
        return s.score?.toFixed(3) ?? '—'
      case 'win':
        return pct(s.win, 1)
      case 'net':
        return estimate(s.net)
      case 'range':
        return intervalText(scenarioRange(modelByTicker[s.ticker]))
      case 'volatility':
        return pct(s.volatility, 1)
    }
  }
  const rows = (screen.mode === 'Watchlist' ? allQuotes : stocks).filter(
    (s) =>
      matches(s, screen.term) &&
      passesLimits(s, screen.limits, marketDate()) &&
      (!screen.sector || screen.sector === s.sector) &&
      (screen.mode === 'All stocks' ||
        (screen.mode === 'Gainers' && s.asof === marketDate() && s.day > 0) ||
        (screen.mode === 'Losers' && s.asof === marketDate() && s.day < 0) ||
        (screen.mode === 'Watchlist' && watch.includes(s.ticker)) ||
        (screen.mode === 'Forecasts' && s.eligible) ||
        (screen.mode === 'Paper picks' && pick(s.ticker))),
  )
  const val = (s) => {
    if (screen.sort === 'price') return last(s)
    if (screen.sort === 'day') return change(s)
    if (screen.sort === 'month') return change(s, 21)
    return s[screen.sort]
  }
  // Rank a fresh search by relevance until a column is explicitly selected.
  const byMatch = screen.term.trim() && !screen.columnSort
  const activeSort = byMatch ? null : screen.sort
  rows.sort((a, b) => {
    if (byMatch) {
      const rank = relevance(a, screen.term) - relevance(b, screen.term)
      if (rank) return rank
    }
    const x = val(a),
      y = val(b)
    if (x == null || y == null) return (x == null) - (y == null)
    if (x === y) return a.ticker.localeCompare(b.ticker)
    return (screen.desc ? -1 : 1) * (typeof x === 'string' ? x.localeCompare(y) : x - y)
  })
  mountScreens($('#screen-tools'), {
    screen,
    rows,
    marketDate: marketDate(),
    cutoff: data.asof,
    get,
    save,
    notify,
    onChange(next) {
      screen = next
      screener()
    },
  })
  compareTray()
  const limit = rowsPerPage,
    pages = Math.max(1, Math.ceil(rows.length / limit))
  screen.page = Math.max(1, Math.min(screen.page, pages))
  const i = (screen.page - 1) * limit
  $('#table').innerHTML =
    `<div class="scroll"><table><thead><tr><th><span class="sr">${selectingStocks ? 'Compare and follow' : 'Follow'}</span></th>${Object.entries(
      fields,
    )
      .map(([key, name]) =>
        key === 'range'
          ? `<th>${name}</th>`
          : `<th ${activeSort === key ? 'aria-sort="' + (screen.desc ? 'descending' : 'ascending') + '"' : ''}><button data-sort="${key}">${name}${activeSort === key ? ic(screen.desc ? 'chevron-down' : 'chevron-up') : ''}</button></th>`,
      )
      .join('')}</tr></thead><tbody>
    ${rows
      .slice(i, i + limit)
      .map(
        (s) =>
          `<tr data-stock="${s.ticker}"><td>${compareToggle(s.ticker)}${star(s.ticker)}</td>${Object.keys(
            fields,
          )
            .map((key) => `<td>${cell(s, key)}</td>`)
            .join('')}</tr>`,
      )
      .join('')}</tbody></table></div>
    ${rows.length ? '' : '<div class="empty">No matching stocks. <button data-action="reset">Clear filters</button></div>'}
    ${pageControls(rows.length, screen.page)}`
  bindPageSelect('#stock-page-number', rows.length, movePage)
  if (scrollLeft) $('#table .scroll').scrollLeft = scrollLeft
}

const legend = (name, color) =>
  `<span class="legend"><i style="background:var(--${color})"></i>${name}</span>`
let journalTerm = '',
  journalPage = 1
function renderJournal(scrollLeft = 0) {
  const rows = data.paper.signals.filter(
    (s) =>
      (portfolioFilter === 'All' || s.status === portfolioFilter.toLowerCase()) &&
      (!journalTerm || matches(byTicker[s.ticker], journalTerm)),
  )
  journalPage = Math.max(1, Math.min(journalPage, Math.ceil(rows.length / rowsPerPage)))
  const first = (journalPage - 1) * rowsPerPage
  const visible = rows.slice(first, first + rowsPerPage)
  const row = (s) => {
    const mark = s.status === 'closed' ? 'Exit' : 'Mark'
    return `<tr data-stock="${s.ticker}">
      <td><button data-stock="${s.ticker}">${identity(byTicker[s.ticker])}</button><span data-spot="${s.ticker}" data-format="screen">${monitor.content(s.ticker, 'screen')}</span></td>
      <td><span class="badge">${escape(s.status)}</span></td>
      <td>${dateLabel(s.date)}</td>
      <td>${dateLabel(s.entryDate)}${s.entryPrice == null ? '' : `<small>${dollars(s.entryPrice)}</small>`}</td>
      <td>${dateLabel(s.exitDate)}</td>
      <td>${pct(s.probability, 1)}</td>
      <td>${s.mark == null ? '—' : `${dollars(s.mark)}<small>${mark}</small>`}</td>
      <td class="${tone(s.pnl)}">${dollars(s.pnl)}${s.net == null ? '' : `<small>${delta(s.net)}</small>`}</td>
    </tr>`
  }
  $('#journal-table').innerHTML =
    `<div class="scroll" role="region" tabindex="0" aria-label="Signal journal results"><table class="journal"><thead><tr><th>Company</th><th>Status</th><th>Signal</th><th>Entry date</th><th>Planned exit</th><th>Win est.</th><th>Mark or exit</th><th>Net P&amp;L</th></tr></thead>
    <tbody>${visible.map(row).join('')}</tbody></table></div>
    ${rows.length ? '' : `<p class="empty">${journalTerm ? 'No matching signals. Try another stock or status.' : 'No signals with this status yet.'}</p>`}
    ${pageControls(rows.length, journalPage, true)}`
  bindPageSelect('#journal-page-number', rows.length, (number, focus) =>
    movePage(number, focus, true),
  )
  if (scrollLeft) $('#journal-table .scroll').scrollLeft = scrollLeft
}
function portfolio() {
  const p = data.paper
  main.innerHTML =
    title('<a class="reload" href="#practice">' + ic('wallet') + 'My practice account</a>') +
    `<div class="model-practice"><span>This portfolio follows the model automatically. Trade in your own practice account.</span><button class="practice-button" data-action="newTrade">${ic('plus')}Practice trade</button></div>` +
    `<section class="card performance">
    <div class="card-head"><h2>Forward performance</h2><span class="badge">Simulated</span></div>
    <div class="stats">${metric('Value at model close', dollars(p.nav))}${metric('Net return', delta(p.net))}${metric('SPY return', delta(p.spy))}${metric('Completed wins', pct(p.winRate, 1))}</div>
    ${
      p.curve.length > 1
        ? chartBox('Paper portfolio versus SPY') +
          '<div class="legend-row">' +
          legend('StockPulse', 'purple') +
          legend('SPY', 'green') +
          '</div>'
        : `<div class="waiting">${ic('clock-3')}<div><strong>Waiting for the first market open</strong><p>Signals recorded on ${dateLabel(p.start)} enter at the next available open. The first full 40-session results are due ${dateLabel(p.signals[0].exitDate)}.</p></div></div>`
    }
    <div class="study-source"><span>Paper results · ${dateLabel(p.start)} – ${dateLabel(data.asof)}</span><span>Yahoo Finance + SEC · Updated overnight</span></div>
    <p class="caption">Started ${dateLabel(p.start)} with ${dollars(p.capital)}. ${p.loggedDays} sessions logged · ${p.missingSessions} missed · ${p.closed} completed trades · ${p.open} open · ${p.pending} pending. ${p.halted ? 'New entries halted on ' + dateLabel(p.haltDate) + '.' : ''}</p>
  </section>
  <section class="card"><div class="card-head"><h2>Signal journal</h2>${action('download', 'Download all signals as CSV', 'download')}</div>
    <div class="journal-tools">
      <div class="statuses">${choices(['All', 'Pending', 'Open', 'Closed', 'Unfilled', 'Halted'], portfolioFilter, 'filter')}</div>
      <label class="input">${ic('search')}<input id="journal-search" type="search" maxlength="128" autocomplete="off" aria-label="Search signal journal" placeholder="Ticker or company"></label>
    </div>
    <div id="journal-table"></div></section>
    <p class="caption">Open trades use the model close on ${dateLabel(data.asof)}, including estimated selling costs. Closed trades show the exit price. The portfolio divides capital across 40 daily allocations and includes 0.05% costs on each side. Only closed trades count toward win rate. The CSV contains all signals.</p>`
  const search = $('#journal-search')
  search.value = journalTerm
  search.oninput = () => {
    journalTerm = search.value
    journalPage = 1
    renderJournal()
  }
  renderJournal()
  if (p.curve.length > 1)
    chart(
      $('.chart'),
      p.curve.map((c) => c.date),
      [
        { name: 'StockPulse', values: p.curve.map((c) => c.value), color: 'var(--purple)' },
        { name: 'SPY', values: p.curve.map((c) => c.spy), color: 'var(--green)' },
      ],
    )
}
let feeView = 'all'
const points = (n) => (n > 0 ? '+' : '') + (n * 100).toFixed(2) + ' pp'
const money = (n) => dollars(n).replace(/\.00$/, '')
function backtests() {
  if (!historyData) {
    main.innerHTML =
      title() +
      '<p class="empty" role="alert">Historical results unavailable. The backtest file could not be verified. <button class="reload" id="retry-history">Try again</button></p>'
    const retry = $('#retry-history')
    retry.onclick = async () => {
      retry.disabled = true
      retry.textContent = 'Checking results…'
      const h = await json('history.json', { cache: 'no-cache' }).catch(() => null)
      if (validHistory(h)) historyData = h
      if (page === 'backtests' && retry.isConnected) {
        backtests()
        if (!historyData) $('#retry-history').focus()
      }
    }
    return
  }
  const h = historyData[cohort]
  const c = h.costs[0],
    strategy = c.v6
  const spread = strategy.total_return - c.spy
  const start = dateLabel(h.dates[0]),
    end = dateLabel(h.dates.at(-1))
  const period = `${start} – ${end}`
  const fee = (n) => pct(n / 10000)
  const kpi = (label, value, note) =>
    `<div><dt>${label}</dt><dd>${value}</dd><dd>${note}</dd></div>`
  const benchmark = 'Buy and hold SPY'
  const diff = Math.abs(spread * 100).toFixed(2)
  const result =
    spread === 0
      ? 'StockPulse matched SPY.'
      : `StockPulse ${spread < 0 ? 'trailed' : 'beat'} SPY by ${diff} percentage points.`
  main.innerHTML = `<div class="heading proof-heading"><div>
    <h1>Backtests</h1>
    <p class="window">${ic('calendar-days')}${period} · Historical simulation</p></div>
    <div class="switch" role="group" aria-label="Stocks included in the simulation">
      <button data-cohort="expanded" aria-pressed="${cohort === 'expanded'}">Dated membership</button>
      <button data-cohort="original" aria-pressed="${cohort === 'original'}">Fixed list</button>
    </div>
  </div>
  <section class="card study" aria-label="Historical performance against SPY">
    <dl class="summary-kpis">
      ${kpi('StockPulse return', pct(strategy.total_return, 2, true), 'Total gain after trading costs')}
      ${kpi('S&amp;P 500 return', pct(c.spy, 2, true), 'Buy and hold the SPY fund')}
      ${kpi('Max drawdown', pct(strategy.drawdown), 'Largest fall from a prior peak')}
      ${kpi('Profitable trades', pct(strategy.stock_win_rate, 1), `Share of ${strategy.stock_trades.toLocaleString('en-US')} trades with a net gain`)}
    </dl>
    <div class="growth-head">
      <div><h2>Growth of $10,000</h2><p>${result}</p></div>
      <div class="legend-row">${legend('StockPulse', 'purple')}<b>${money(h.v6.at(-1))}</b>${legend(benchmark, 'blue')}<b>${money(h.spy.at(-1))}</b></div>
    </div>
    ${chartBox('StockPulse and buy-and-hold SPY in USD, ' + period)}
    <div class="study-source"><span>${ic('calendar-days')} Fixed study · ${period}</span><span>Yahoo Finance adjusted prices + SEC filings · ${fee(c.bps)} per side</span></div>
  </section>
  <section class="card assumptions">
    <h2>How to read this test</h2>
    <div class="assumption-grid">
      <div><h3>Walk-forward replay</h3><p>The model refit daily using completed outcomes. Rules were validated in 2022–24. Researchers have already studied this test period, so it is no longer an untouched holdout.</p></div>
      <div><h3>${h.equities} stocks</h3><p>${cohort === 'expanded' ? 'Stocks enter and leave the index on historical dates. Gaps in former members’ histories can still bias the result.' : 'The same current stock list applies throughout the test. Excluding former members creates survivorship bias.'}</p></div>
      <div><h3>Daily decisions</h3><p>After each close, the strategy can select up to three stocks. Trades enter at the next open and exit after 40 sessions or at the end of the test. SPY is held from the first tradable open.</p></div>
    </div>
    <details><summary>Trading assumptions and limitations</summary>
    <p>The simulation rotates 40 cash allocations. Market volatility sets the size of new trades. A 20% fall from peak stops new purchases. Existing positions can lose more. Both portfolios allow fractional shares and close at the last price in the study.</p>
    <p>Both portfolios pay ${fee(c.bps)} on each purchase and sale in the chart. Cash earns no interest. Taxes, market impact and slippage between the quoted and executed price are not modeled separately. The trade win rate includes positions closed at the end of the test.</p>
    </details>
  </section>
  <section class="card cost-study">
    <div class="card-head"><h2>Trading costs</h2>
      <label class="select"><select id="cost-filter" aria-label="Cost per purchase or sale">
        <option value="all">All costs</option>${h.costs.map((row) => `<option value="${row.bps}" ${feeView === String(row.bps) ? 'selected' : ''}>${fee(row.bps)} per side</option>`).join('')}
      </select>${ic('chevron-down')}</label>
    </div>
    <div id="fee-outcome" role="status" hidden></div>
    <div class="scroll" tabindex="0" role="region" aria-label="Trading cost comparison"><table class="cases"><thead><tr><th>Cost per side</th><th>StockPulse return</th><th>SPY return</th><th>Gap vs. SPY</th><th>StockPulse drawdown</th><th>SPY drawdown</th></tr></thead>
    <tbody>${h.costs.map((k) => `<tr data-fee="${k.bps}" ${feeView !== 'all' && feeView !== String(k.bps) ? 'hidden' : ''}><td>${fee(k.bps)}</td><td>${pct(k.v6.total_return)}</td><td>${pct(k.spy)}</td><td>${points(k.v6.total_return - k.spy)}</td><td>${pct(k.v6.drawdown)}</td><td>${pct(k.spy_drawdown)}</td></tr>`).join('')}</tbody></table></div>
    <p class="caption">Gap is the StockPulse return minus SPY in percentage points (pp). Select a cost to see both ending balances on $10,000. The chart always uses ${fee(c.bps)} per purchase or sale.</p>
  </section>
  <div class="study-links"><button data-action="method">${ic('info')} Methodology &amp; model changelog</button><a href="#overview">View stock forecasts</a></div>`
  const showCost = () => {
    const selected = h.costs.find((k) => String(k.bps) === feeView)
    const out = $('#fee-outcome')
    out.hidden = !selected
    if (!selected) {
      out.innerHTML = ''
      return
    }
    // Subtract the displayed balances in cents so the dollar gap reconciles.
    const endingCents = (net) => Math.round(1_000_000 * (1 + net))
    const strategyCents = endingCents(selected.v6.total_return)
    const spyCents = endingCents(selected.spy)
    const gap = (strategyCents - spyCents) / 100
    out.innerHTML = `<p>Ending value of $10,000 at ${fee(selected.bps)} per side</p>
      <div>${metric('StockPulse', dollars(strategyCents / 100))}${metric('SPY', dollars(spyCents / 100))}${metric('Gap vs. SPY', `<span class="${tone(gap)}">${gap > 0 ? '+' : ''}${dollars(gap)}</span>`)}</div>`
  }
  showCost()
  $('#cost-filter').onchange = (e) => {
    feeView = e.target.value
    showCost()
    document.querySelectorAll('[data-fee]').forEach((row) => {
      row.hidden = feeView !== 'all' && row.dataset.fee !== feeView
    })
  }
  chart($('.chart'), h.dates, [
    { name: 'StockPulse', values: h.v6, color: 'var(--purple)' },
    { name: 'SPY', values: h.spy, color: 'var(--blue)' },
  ])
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
  if (!requestDownload('stockpulse-journal-' + data.asof + '.csv', content, 'text/csv'))
    notify('Could not export the journal. Check your browser’s download settings.')
}
function modal(html, kind) {
  practice.cancelConnection()
  stopQuote?.()
  stopQuote = null
  dlg.className = kind
  dlg.innerHTML = action('close', 'Close dialog', 'x') + html
  if (!dlg.open) dlg.showModal()
  else dlg.querySelector('[data-action="close"]')?.focus({ preventScroll: true })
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
  const forecast = page !== 'intraday' && signalType === '40-session forecast'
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
        ${identity(s)}<span class="size" title="${forecast ? 'Estimated chance of a gain' : 'Market cap'}">${forecast ? pct(s.win, 1) : concise(s.cap, true)}</span>
        <span class="leader-price" title="Closing price · ${dateLabel(s.asof)}">${dollars(last(s))}</span>
        <span class="move ${tone(value)}" title="${forecast ? 'Estimated net return over 40 sessions' : 'Change from previous close'}">${signedPercent(value)}</span>
      </button>`,
          )
          .join('') || '<p class="empty">No matching stocks</p>'
      }
    </div>`
  }
  return `<div class="signal-top"><div><h2>${ic('activity')}${page === 'intraday' ? 'Last session movers' : 'Daily signals'}</h2>
      <span class="meta">${dateLabel(stamp)} · ${forecast ? `${highest.length + lowest.length} forecasts · Yahoo Finance + SEC · Nightly` : `${stocks.filter((s) => s.asof === stamp && Number.isFinite(s.day) && (s.cap || 0) >= capFilters[capFilter]).length.toLocaleString('en-US')} stocks`}</span></div>
      <div class="signal-tools">${page === 'intraday' ? '' : choices(['Daily move', '40-session forecast'], signalType, 'signal')}
      <label class="select"><select aria-label="Market cap" id="capitalization">${Object.keys(
        capFilters,
      )
        .map((label) => `<option ${label === capFilter ? 'selected' : ''}>${label}</option>`)
        .join('')}</select>${ic('chevron-down')}</label>
      <label class="select"><select aria-label="Rows per side" id="depth">${[5, 10, 20, 50].map((n) => `<option value="${n}" ${n === depth ? 'selected' : ''}>Top ${n}</option>`).join('')}</select>${ic('chevron-down')}</label>
      </div></div>
    <div class="leaderboard">${side(highest, true)}${side(lowest, false)}</div>
    <div class="board-foot"><span>${forecast ? 'Chance of gain, signal price and estimated return after costs. Low estimates can still be positive.' : 'Prices and daily change from ' + marketSource() + '. ' + capNote() + 'Thinly traded stocks can have extreme moves.'}</span>
      <span class="rank-links">${page === 'intraday' ? '' : '<a href="#intraday">Intraday movers</a>'}<a href="#screener">Open screener</a></span>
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
  const raw = modelByTicker[s.ticker]
  if (!raw?.eligible) {
    const reason =
      s.ticker === 'SPY'
        ? 'SPY tracks the S&P 500 and serves as the buy-and-hold benchmark.'
        : !raw
          ? 'This stock is outside the 502-stock research list. It has no model forecast or paper allocation.'
          : 'No forecast at the latest cutoff. The screen requires sufficient trading history, positive volume and recent filings with revenue growth and return on assets.'
    return `<section class="inset"><h3>${s.ticker === 'SPY' ? 'Market benchmark' : 'Market data only'}</h3><p>${reason}</p><p class="caption">${quoteSource(s)} · ${dateLabel(s.asof)} · USD</p></section>`
  }
  const range = scenarioRange(raw)
  const history = historicalRange(raw)
  const reasons = signalDrivers(raw)
  const note = raw.note && !/\bv[678]\b/i.test(raw.note + ' ' + raw.noteProvider)
  return `<section class="forecast-panel">
    <div class="forecast-kicker"><h3>${ic('activity')}${s.ticker} forecast</h3>${p ? `<span class="badge">${data.paper.recorded ? 'Paper pick' : 'Preview'}</span>` : ''}</div>
    <p class="window">${windowLabel()}</p>
    <div class="stats">
      ${metric('Est. net return', estimate(raw.net))}
      ${metric('Chance of gain', pct(raw.win, 1))}
      ${metric('Chance to beat SPY', pct(raw.beat, 1))}
      ${metric('Annual volatility', pct(raw.volatility, 1))}
    </div>
    ${
      range
        ? `<div class="scenario"><div><b>Illustrative range</b><strong>${intervalText(range)}</strong></div>
        <p>Recent volatility scaled to 40 sessions around the estimate. Actual returns can fall outside this range. It has no assigned probability.</p></div>`
        : ''
    }
    <p class="chart-source">${forecastSource()} · Signal close ${dollars(last(raw))}</p>
    <h3>Why this signal?</h3>
    <ul>${reasons.map((r) => `<li>${escape(r)}</li>`).join('') || '<li>Individual ranking factors are unavailable for this stock.</li>'}
    ${p ? '<li>The paper strategy selects up to three stocks from different sectors.</li>' : ''}</ul>
    <details><summary>Risk, costs &amp; evidence</summary>
      <p>Chance of gain estimates how often a trade like this could finish above zero after 0.05% costs on each side. Beating SPY is a separate estimate. Both can be poorly calibrated.</p>
      <p>Annual volatility measures the size of daily moves over the last 63 sessions, scaled to a year. The ranking factors help select stocks. They do not explain an exact future return.</p>
      ${history ? `<p>In the year ending ${dateLabel(data.asof)}, the middle 80% of ${history.count} overlapping 40-session price changes ran from ${intervalText(history)}. These historical moves use closing prices before costs.</p>` : ''}
      ${note ? `<p>${escape(raw.noteProvider)} summary · ${escape(raw.note)}</p>` : ''}
      <p>${escape(s.sector)} · ${s.filed ? 'Filed ' + dateLabel(s.filed) + ' · ' : ''}${s.cik ? `<a href="https://www.sec.gov/edgar/browse/?CIK=${s.cik}" target="_blank" rel="noopener noreferrer">SEC filings</a>` : ''}</p>
    </details>
  </section>`
}

let tables
function board() {
  stopBoard?.()
  const open = !!session()?.open
  const delayed = tables ? tables === 'provider' : open
  main.innerHTML = intradayPage(useWatch, delayed, byTicker, watch)
  const onSession = (active) => {
    if (!!active !== open) monitor.paint()
    if (tables || !!active === open) return
    queueMicrotask(() => {
      if (page === 'intraday' && !tables && !!session()?.open !== open) board()
    })
  }
  if (delayed)
    stopBoard = mountIntraday(main, {
      useWatch,
      watch,
      closes: byTicker,
      onReady: monitor.paint,
      onSession,
    })
  else {
    renderSignals()
    const clock = startClock({ refresh: () => {}, status: (s) => onSession(s.market?.open) })
    stopBoard = clock.stop
    monitor.paint()
  }
}
function minutes(t) {
  detail = t
  stopQuote = minuteChart(t, { feed, modal, dlg, monitor })
}
function showNow(t) {
  if (!Object.hasOwn(byTicker, t)) return
  detail = t
  modal(intradayQuote(t, byTicker[t], feed.connected()), 'quick-quote')
  stopQuote = mountIntraday(dlg, {
    ticker: t,
    history: byTicker[t],
    fallback: t + ' · ' + dateLabel(byTicker[t].asof) + ' close · ' + dollars(byTicker[t].price),
    onReady: monitor.paint,
  })
  monitor.route()
}

// Keep a linked stock independent of the dashboard chart and transient dialogs.
function stockPage() {
  stopHero?.()
  const s = byTicker[stockSymbol]
  const t = s.ticker
  stockRange = chartRange(s, stockRange)
  const view = priceView(s, stockRange, true, null, null, true)
  const prior = s.prices.at(-2)
  const row = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`
  const facts = [
    row('Closing price', dollars(last(s))),
    row('Day change', delta(s.day)),
    ...(prior ? [row('Previous close', dollars(prior))] : []),
    ...(s.listed
      ? [
          row('Volume', concise(s.volume)),
          row(
            s.capAsOf && s.capAsOf !== s.asof
              ? 'Market cap · ' + dateLabel(s.capAsOf, false)
              : 'Market cap',
            concise(s.cap, true),
          ),
        ]
      : []),
  ]
  main.innerHTML = `<article class="stock-page">
    <div class="stock-path"><a href="#overview">Market overview</a><span aria-hidden="true">/</span>${escape(s.sector || 'US market')}</div>
    <div class="stock-grid">
      <section class="card stock-chart" aria-label="${t} price chart">${view.html}</section>
      <aside class="card stock-summary" aria-label="${t} market snapshot">
        <h2>Latest quote <span>USD</span></h2>
        <div class="stock-spot" data-spot="${t}" data-format="detail">${monitor.content(t, 'detail')}</div>
        <dl>${facts.join('')}</dl>
        <p>${quoteSource(s)} · ${dateLabel(s.asof)} close</p>
        <div class="stock-actions">
          <button class="reload" data-action="stockAlert">${ic('bell')}Set alert</button>
          <button class="practice-button" data-practice="${t}">${ic('wallet')}Practice trade</button>
        </div>
        ${t === 'SPY' ? '' : `<a class="stock-on-chart" href="${comparisonHash([t], periods[stockRange] ? stockRange : '1W')}">${ic('layers-3')}Compare with SPY</a>`}
        <button class="stock-on-chart" data-action="stockChart">${ic('chart-line')}Show on main chart</button>
      </aside>
    </div>
    <div class="card stock-research">${insight(s)}${modelPanel(s, pick(t))}</div>
  </article>`
  stopHero = view.plot($('.stock-chart'))
  monitor.route()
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
    `<div class="stock-toolbar">${identity(s)}<div><button data-action="setAlert" class="reload">${ic('bell')}Set alert</button>
    <button data-practice="${t}" class="practice-button">${ic('wallet')}Practice trade</button></div></div>` +
      (modelByTicker[t]?.eligible ? modelPanel(s, pick(t)) : '') +
      view.html +
      `<div class="quote-cta"><span>Close · ${dateLabel(s.asof)} · ${dollars(last(s))}</span>${page === 'stock' && stockSymbol === t ? '' : `<a class="stock-link" href="#stock/${t}">Open stock page ${ic('external-link')}</a>`}<button class="reload" data-action="onChart">${ic('chart-line')}Show on main chart</button></div>` +
      listingFacts(s) +
      insight(s) +
      (modelByTicker[t]?.eligible ? '' : modelPanel(s, pick(t))),
    'detail',
  )
  stopQuote = view.plot(dlg)
  monitor.route()
}

function search(kind = 'stock') {
  const labels = {
    stock: 'Search stocks',
    practice: 'Choose a stock to practice',
    star: 'Edit watchlist',
    chart: 'Change chart symbol',
    pair: 'Compare ' + symbol + ' with',
    'add-compare': 'Add a stock to compare',
  }
  const comparing = kind === 'pair'
  const selecting = comparing || kind === 'chart'
  function searchValue(s) {
    if (kind !== 'add-compare')
      return `<span data-spot="${s.ticker}" data-format="search">${monitor.content(s.ticker, 'search')}</span>`
    const { period } = compared
    const row = compareCloses([s], byTicker.SPY, comparePeriods[period]).rows[0]
    return `<span class="compare-match">${row.values.length ? period + ' ' + delta(row.change) : 'Missing ' + period + ' history'}</span>`
  }
  modal(
    `<h2 id="title">${labels[kind]}</h2><label class="input">${ic('search')}<input type="search" id="find" placeholder="Ticker or company" aria-label="Search ticker or company" autocomplete="off" aria-describedby="search-tips"></label>
    <p id="search-tips">${comparing ? 'Stocks with ' + range + ' history' : stocks.length.toLocaleString('en-US') + ' stocks'}<span>↑ ↓ to navigate · Enter to select</span></p>
    <div class="results"></div>`,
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
            ...(selecting || kind === 'practice' ? ['SPY'] : []),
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
      if (kind === 'add-compare' && (s.ticker === 'SPY' || compared.tickers.includes(s.ticker)))
        continue
      if (comparing && !comparison(byTicker[symbol], s, range)) continue
      visible.push(s)
      if (visible.length === 40) break
    }
    box.scrollTop = 0
    box.innerHTML =
      visible
        .map(
          (s) =>
            `<div><button data-${kind}="${s.ticker}">${identity(s)}${searchValue(s)}</button>${star(s.ticker)}</div>`,
        )
        .join('') ||
      `<p class="empty">${comparing ? 'No matching stock has enough overlapping closes. Try a shorter range.' : 'No matching stocks in this universe.'}</p>`
  }
  input.oninput = results
  const plainKey = (e) => !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
  input.onkeydown = (e) => {
    if (!plainKey(e)) return
    const first = box.querySelector('button')
    if (!first) return
    if (e.key === 'Enter') {
      e.preventDefault()
      first.click()
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      first.focus()
    }
  }
  box.onkeydown = (e) => {
    if (!plainKey(e) || !['ArrowUp', 'ArrowDown'].includes(e.key)) return
    const row = e.target.closest('.results > div')
    if (!row) return
    e.preventDefault()
    const up = e.key === 'ArrowUp'
    const next = up ? row.previousElementSibling : row.nextElementSibling
    if (next) next.querySelector('button').focus()
    else if (up) input.focus()
  }
  input.focus()
  results()
}
function method() {
  const h = historyData?.expanded,
    c = h?.costs[0]
  const stamp = checked?.toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/New_York',
  })
  const label = (verified) => (verified ? 'Published' : 'Saved copy')
  modal(
    `<h2 id="title">Methodology &amp; model changelog</h2>
    <h3>Current forecasts</h3>
    <p>${windowLabel()}. We estimate the return from the next open to the close of the 40th trading session, with costs of 0.05% each way. Chance of gain is the estimated probability of finishing above zero after costs. These estimates can be poorly calibrated.</p>
    <p>The illustrative range adds and subtracts one volatility estimate from the expected return. We measure 63 daily returns, annualize their standard deviation and scale it by the square root of 40/252. This is a risk illustration without a guaranteed confidence level. Losses can be larger.</p>
    <p>${data.stocks.filter((s) => s.eligible).length} of ${data.stocks.length - 1} stocks have estimates. The paper strategy ranks candidates by price trend (60%), revenue growth (30%) and financial quality (10%). It can select up to three stocks in different sectors and adjusts exposure using SPY volatility. Its fixed stock list introduces survivorship bias.</p>
    <h3>Research tools</h3>
    <p>Moving averages use the last 20, 50 or 200 closing prices. The two Bollinger bands sit two standard deviations above and below the 20-session average. Lines begin only after enough consecutive closes. These overlays do not change the model.</p>
    <p>Closing price alerts check the latest verified daily close when this page checks for updates. They can miss sessions while the page is closed. Alerts, saved screens and practice trades stay in this browser.</p>
    <p>Practice trades use the reviewed price from a dated close, manual input or your connected feed, with 0.05% costs per side. This separate account cannot send orders or change published paper results. It does not model dividends, share-count changes from splits or slippage.</p>
    <h3>Data status</h3>
    <p>${marketFeed ? `${label(marketVerified)} · ${marketFeed.stocks.length.toLocaleString('en-US')} US listings from ${directorySource()} through ${dateLabel(marketFeed.asof)}. ${capNote()}` : 'US price directory unavailable. Showing the research list.'}
    ${label(modelVerified)} · ${byTicker.SPY?.benchmark ? 'Forecasts and model SPY' : 'Forecasts and SPY'} through ${dateLabel(data.asof)} use adjusted Yahoo Finance prices. Latest SEC filing used · ${dateLabel(data.filingsAsOf)}.</p>
    <p>Price updates are scheduled at 22:40 UTC Monday–Friday. The forecast and a second price check run at 05:35 UTC Tuesday–Saturday. An 08:17 UTC check retries missing feeds before the next open. Jobs can run late. On holidays, the latest trading session remains in view. The exchange calendar uses published dates through 2029 and projected holidays and early closes through 2035.</p>
    <p>While visible and online, StockPulse checks for new files every five minutes and when you return. If storage permits, this browser keeps one public copy of each feed for use during outages. Saved prices cannot trigger alerts without a successful check. ${stamp ? 'Last checked ' + stamp + ' ET.' : 'Checking the saved data against published files.'}</p>
    <details><summary>Prices, market indicators &amp; privacy</summary>
    <p>Nasdaq supplies US listings. If its close is late, we check Yahoo Finance. Backup quotes have no volume. Older quotes and unverified changes stay out of daily movers. Prices are in USD. Charts can combine Yahoo Finance history with newer Nasdaq closes. Gaps restart the series. Comparisons use shared dates.</p>
    <p>Sector returns are equal-weighted averages. Breadth is the share of eligible stocks above their 100-day average. The market regime combines breadth with the S&amp;P 500 fund’s 200-day trend. SPY volatility uses 21 sessions, scaled to a year.</p>
    <p>TradingView supplies <a href="https://www.tradingview.com/widget-docs/faq/data/" target="_blank" rel="noopener noreferrer">delayed intraday quotes</a>. The chart maintains its own connection. Its load time differs from the trade time. Connect a personal Twelve Data key for minute updates and optional streaming. Daily studies and screen rankings use closing prices. These prices do not enter forecasts or paper results.</p>
    <p>StockPulse saves watchlists and practice trades in this browser. TradingView displays are off by default. When enabled, they can share displayed tickers with TradingView. Connected personal feeds separately send symbols to Twelve Data. StockPulse sends no orders. <a href="privacy.html" target="_blank" rel="noopener noreferrer">Privacy policy and data controls</a></p></details>
    <details class="changes"><summary>Model changelog</summary>
      <p><b>V6 · Current strategy.</b> The strategy reduces new exposure when market volatility rises. It remains the rule used for paper picks and the headline backtest.</p>
      <p><b>V7 · Benchmark research.</b> We added estimates of beating SPY and tested investing some idle cash in SPY. ${h ? `In the ${h.equities}-stock test from ${dateLabel(h.dates[0])} to ${dateLabel(h.dates.at(-1))}, return rose from ${pct(c.v6.total_return)} to ${pct(c.v7.total_return)} but the largest drop worsened from ${pct(c.v6.drawdown)} to ${pct(c.v7.drawdown)}. Both trailed SPY. We kept the original cash rules.` : 'The comparison data is unavailable.'}</p>
      <p><b>V8 · Data and tracking.</b> Dated daily forecasts, market prices and a paper journal let you track decisions after publication. The selection rule is unchanged.</p>
      <p><a href="${repo}/tree/main/evaluation/v7" target="_blank" rel="noopener noreferrer">Read the comparison study</a></p>
    </details>
    <p><a href="${repo}/tree/main/v8" target="_blank" rel="noopener noreferrer">Source and methodology</a> · <a href="${repo}/tree/v8-data" target="_blank" rel="noopener noreferrer">Published feed</a> · <a href="licenses.txt" target="_blank" rel="noopener noreferrer">Licenses</a></p>`,
    'method',
  )
}

function render() {
  if (!data) return
  stopBoard?.()
  stopBoard = null
  stopHero?.()
  stopHero = null
  const route = location.hash.slice(1)
  // The URL is only a lookup key. All UI state and dialog arguments use
  // the canonical identifiers from the validated market and model records.
  const requested =
    route.startsWith('stock/') && route.length <= 17 ? route.slice(6).toUpperCase() : ''
  const linked = requested && allQuotes.find((s) => s.ticker === requested)
  const ticker = linked?.ticker
  compared = comparisonRoute(route)
  const previous = page
  page = compared
    ? 'compare'
    : linked
      ? 'stock'
      : (Object.keys(views).find((name) => name === route) ?? 'overview')
  if (linked && (previous !== 'stock' || stockSymbol !== ticker)) {
    if (previous === 'overview') {
      returnToWatch = { ticker, scroll: $('.watch-rows')?.scrollTop || 0, y: window.scrollY || 0 }
    }
    stockSymbol = ticker
    stockRange = previous === 'overview' && watchRange !== '1D' ? watchRange : '1M'
    stockStudies = []
  }
  if (page !== 'stock' && page !== 'overview') returnToWatch = null
  updateClock()
  document.title = (linked ? ticker + ' · ' + linked.name : views[page]) + ' · StockPulse'
  document
    .querySelectorAll('nav a,.go-practice')
    .forEach((a) =>
      a.hash === '#' + page
        ? a.setAttribute('aria-current', 'page')
        : a.removeAttribute('aria-current'),
    )
  switch (page) {
    case 'compare':
      comparePage()
      break
    case 'stock':
      stockPage()
      break
    case 'intraday':
      board()
      break
    case 'screener':
      screener()
      break
    case 'practice':
      main.innerHTML = practice.dashboard()
      stopBoard = practice.start(main)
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
  monitor.route()
}
function toggleStar(t) {
  // Apply the intent shown on this tab to the latest list, even if another
  // tab's storage event is still queued. Keep session-only edits together.
  const remove = watch.includes(t)
  const others = (sessionWatch ? savedWatch : readWatch()).filter((x) => x !== t)
  savedWatch = remove ? others : [t, ...others]
  if (!sessionWatch) sessionWatch = !save('watch', savedWatch)
  updateWatch()
  notify(
    t +
      (remove ? ' removed from' : ' added to') +
      ' watchlist' +
      (sessionWatch ? ' · This session only' : ''),
  )
}
function updateWatch() {
  watch = visibleWatch()
  if (page === 'overview') $('.watch').innerHTML = watchlist()
  if (page === 'intraday' && useWatch) board()
  if (page === 'screener' && screen.mode === 'Watchlist') table()
  document
    .querySelectorAll('button.star')
    .forEach((b) => b.setAttribute('aria-pressed', String(watch.includes(b.dataset.star))))
  monitor.route()
}
function verifiedQuote(s) {
  if (s.benchmark) return benchmarkVerified
  if (s.listed && s.asof === marketFeed?.asof) return marketVerified
  return !!s.model && modelVerified && s.asof === data.asof
}
const alerts = createAlerts({
  get,
  save,
  notify,
  modal,
  dlg,
  identity,
  stock,
  quoteSource,
  quotes: () => byTicker,
  verified: verifiedQuote,
  onCount(n) {
    const badge = $('#alert-count')
    if (badge) {
      badge.textContent = String(n)
      badge.hidden = n === 0
    }
    $('[data-action="alerts"]')?.setAttribute?.(
      'aria-label',
      n ? 'Closing price alerts, ' + n + ' triggered' : 'Closing price alerts',
    )
  },
})
function showPractice() {
  if (dlg.open) dlg.close()
  if (page === 'practice') render()
  else location.hash = 'practice'
}
const feed = createFeed()
const monitor = createMonitor({
  feed,
  getStock: (t) => byTicker?.[t],
  positions: () => practice.symbols(),
  selection() {
    const inspecting = dlg.open && ['quick-quote', 'detail', 'minute-chart'].includes(dlg.className)
    const ticket =
      dlg.open &&
      dlg.classList.contains('ticket') &&
      dlg.querySelector('#order')?.dataset?.orderTicker
    const focus =
      ticket ||
      (inspecting
        ? detail
        : page === 'stock'
          ? stockSymbol
          : page === 'overview' && !mapActive
            ? symbol
            : null)
    const extras =
      page === 'practice'
        ? []
        : page === 'intraday' && !useWatch
          ? [...leaders, ...watch]
          : page === 'portfolio'
            ? [
                ...watch,
                ...data.paper.signals.filter((s) => s.status === 'open').map((s) => s.ticker),
              ]
            : watch
    return { focus, extras }
  },
  redraw: () => practice.repaint(),
  modal,
  dialog: dlg,
  notify,
})
const practice = createPractice({
  feed,
  monitor,
  get,
  save,
  notify,
  modal,
  dlg,
  identity,
  quotes: () => byTicker,
  verified: verifiedQuote,
  closingStatus: () => ({ checking, checked, online: window.navigator.onLine !== false }),
  source: quoteSource,
  icon: ic,
  redraw: showPractice,
})
// Navigation can put a page in the back/forward cache without destroying its
// JS heap. Release provider credentials even when the tab can be restored.
window.addEventListener('pagehide', () => {
  practice.leave()
  if (dlg.open) dlg.close()
})
window.addEventListener('offline', () => {
  if (page === 'practice') practice.repaint()
})
window.addEventListener('storage', (e) => {
  if (!sessionWatch && (e.key === 'sp8.watch' || e.key === null)) {
    savedWatch = readWatch()
    if (data) updateWatch()
  }
  if (e.key === 'sp8.' + practiceStorageKey && page === 'practice') render()
})
const actions = {
  compareWatch() {
    const chosen = watchComparison()
    const period = page === 'compare' ? compared.period : watchRange === '1D' ? '1W' : watchRange
    if (page === 'compare')
      editComparison(chosen, period, '[data-compare-period][aria-pressed=true]')
    else location.hash = comparisonHash(chosen, period)
    if (watch.filter((t) => t !== 'SPY').length > compareLimit)
      notify('Comparing the first five stocks in your watchlist.')
  },
  selectComparison() {
    selectingStocks = !selectingStocks
    if (!selectingStocks) selectedStocks = []
    screener()
    $('[data-action="selectComparison"]').focus({ preventScroll: true })
  },
  clearComparison() {
    selectedStocks = []
    paintSelection()
    $('[data-action="selectComparison"]').focus({ preventScroll: true })
  },
  addComparison: () => search('add-compare'),
  copyComparison,
  exportComparison() {
    const content = comparisonCSV(comparedData)
    if (
      !content ||
      !requestDownload(
        'stockpulse-comparison-' + comparedData.dates.at(-1) + '.csv',
        content,
        'text/csv',
      )
    )
      notify('Could not export the comparison. Check your browser’s download settings.')
  },
  alerts: () => alerts.open(),
  setAlert: () => alerts.open(detail),
  chartAlert: () => alerts.open(symbol),
  stockAlert: () => alerts.open(stockSymbol),
  stockChart() {
    studies = stockStudies
    selectChart(stockSymbol, stockRange)
  },
  newTrade: () => search('practice'),
  connectQuotes: practice.connect,
  quoteStatus: monitor.statusDialog,
  disconnectQuotes: monitor.disconnect,
  refreshPractice: () => monitor.refresh(true, true),
  resetAccount: practice.reset,
  receipts: practice.exportLog,
  toPractice: showPractice,
  sync: () => {
    if (checking) {
      reportCheck = true
      syncFeedback('Checking closing prices…')
      return
    }
    refreshFeeds(true)
    if (feed.connected()) monitor.refresh(true)
  },
  theme() {
    const value = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'
    theme(value)
    save('theme', value)
    if (page === 'intraday' && (tables ? tables === 'provider' : session()?.open)) board()
    if (page === 'practice') render()
    if (page === 'overview' && !mapActive && range === '1D') refreshChart()
    if (page === 'stock' && stockRange === '1D') stockPage()
  },
  forecasts() {
    screen = { term: '', sector: '', mode: 'Forecasts', sort: 'score', desc: true, page: 1 }
    location.hash = 'screener'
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
    detailStudies = studies
    detailRange = range
    stock(symbol)
  },
  onChart() {
    studies = detailStudies
    selectChart(detail, detailRange)
  },
  closePrice() {
    detailRange = '1Y'
    stock(detail)
  },
  method,
  download,
  close: () => dlg.close(),
  reset() {
    screen = { term: '', mode: 'All stocks', sector: '', sort: 'cap', desc: true, page: 1 }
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
  else if (d.compareToggle && page === 'screener') {
    const inTray = b.closest?.('#compare-tray')
    toggleComparison(d.compareToggle)
    if (inTray)
      ($('#compare-tray button') || $('[data-action="selectComparison"]'))?.focus({
        preventScroll: true,
      })
  } else if (
    page === 'compare' &&
    d.comparePeriod &&
    Object.hasOwn(comparePeriods, d.comparePeriod)
  ) {
    editComparison(compared.tickers, d.comparePeriod, '[data-compare-period][aria-pressed=true]')
  } else if (page === 'compare' && compared.tickers.includes(d.compareRemove)) {
    editComparison(
      compared.tickers.filter((t) => t !== d.compareRemove),
      compared.period,
      '[data-action="addComparison"]',
    )
  } else if (
    page === 'compare' &&
    d.addCompare &&
    Object.hasOwn(byTicker, d.addCompare) &&
    d.addCompare !== 'SPY' &&
    compared.tickers.length < compareLimit
  ) {
    dlg.close()
    editComparison(
      [...compared.tickers, d.addCompare],
      compared.period,
      '[data-compare-remove="' + d.addCompare + '"]',
    )
  } else if (d.tables && page === 'intraday' && ['provider', 'daily'].includes(d.tables)) {
    tables = d.tables
    board()
    if (e.detail === 0) main.querySelector('[data-tables][aria-pressed="true"]')?.focus()
  } else if (d.minutes && Object.hasOwn(byTicker, d.minutes)) minutes(d.minutes)
  else if (d.mark && Object.hasOwn(byTicker, d.mark)) practice.mark(d.mark)
  else if (d.intraday && Object.hasOwn(byTicker, d.intraday)) showNow(d.intraday)
  else if (d.practice && Object.hasOwn(byTicker, d.practice))
    practice.ticket(d.practice, d.side === 'sell' ? 'sell' : 'buy')
  else if (d.marketView) {
    mapActive = d.marketView === 'map'
    refreshChart()
  } else if (d.breadth) {
    screen = {
      term: '',
      mode: d.breadth === 'up' ? 'Gainers' : 'Losers',
      sort: 'day',
      desc: d.breadth === 'up',
      sector: '',
      page: 1,
    }
    location.hash = 'screener'
  } else if (d.watchRange) {
    const scroll = $('.watch-rows')?.scrollTop
    watchRange = d.watchRange
    $('.watch').innerHTML = watchlist()
    if (scroll) $('.watch-rows').scrollTop = scroll
    if (e.detail === 0) $('.watch [aria-pressed="true"][data-watch-range]')?.focus()
  } else if (d.star && Object.hasOwn(byTicker, d.star)) toggleStar(d.star)
  else if (d.stock && Object.hasOwn(byTicker, d.stock)) {
    detailRange = '1Y'
    if (page === 'intraday') showNow(d.stock)
    else stock(d.stock)
  } else if (d.prices && page === 'intraday') {
    useWatch = d.prices === 'watch'
    board()
    monitor.route()
    if (e.detail === 0) main.querySelector('[data-prices][aria-pressed="true"]')?.focus()
  } else if (d.chart && Object.hasOwn(byTicker, d.chart)) {
    selectChart(d.chart)
  } else if (d.pair && comparison(byTicker[symbol], byTicker[d.pair], range)) {
    selectChart(symbol, range, d.pair)
  } else if (d.study) {
    const ticker = dlg.open ? detail : page === 'stock' ? stockSymbol : symbol
    const selected = dlg.open ? detailStudies : page === 'stock' ? stockStudies : studies
    const next = toggleStudy(
      byTicker[ticker],
      selected,
      d.study,
      periods[dlg.open ? detailRange : page === 'stock' ? stockRange : range],
    )
    if (next === selected) return
    const root = dlg.open ? dlg : page === 'stock' ? main : $('.benchmark')
    if (dlg.open) {
      const scroll = dlg.scrollTop
      detailStudies = next
      stock(detail)
      dlg.scrollTop = scroll
    } else if (page === 'stock') {
      stockStudies = next
      stockPage()
    } else {
      studies = next
      refreshChart()
    }
    if (e.detail === 0) root.querySelector('[data-study="' + d.study + '"]')?.focus()
  } else if (d.period) {
    const root = dlg.open ? dlg : page === 'stock' ? main : $('.benchmark')
    const s = byTicker[dlg.open ? detail : page === 'stock' ? stockSymbol : symbol]
    if (!s || !ranges(s).includes(d.period)) return
    if (dlg.open) {
      const scroll = dlg.scrollTop
      detailRange = d.period
      stock(detail)
      dlg.scrollTop = scroll
    } else if (page === 'stock') {
      stockRange = d.period
      stockPage()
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
    screen.columnSort = false
    screen.sort =
      d.mode === 'Gainers' || d.mode === 'Losers'
        ? 'day'
        : ['Paper picks', 'Forecasts'].includes(d.mode)
          ? 'score'
          : 'cap'
    screen.desc = d.mode !== 'Losers'
    screen.page = 1
    screener()
    if (e.detail === 0) $('[data-mode][aria-pressed="true"]')?.focus()
  } else if (d.sector) {
    screen = {
      term: '',
      sector: sectors[d.sector],
      mode: 'All stocks',
      sort: 'cap',
      desc: true,
      page: 1,
    }
    location.hash = 'screener'
  } else if (d.sort) {
    const same = screen.sort === d.sort && (!screen.term.trim() || screen.columnSort)
    screen.desc = same ? !screen.desc : d.sort !== 'ticker'
    screen.columnSort = true
    screen.sort = d.sort
    screen.page = 1
    table($('#table .scroll').scrollLeft)
    if (e.detail === 0) $('#table th[aria-sort] button')?.focus()
  } else if (d.page && page === 'screener') {
    movePage(+d.page, e.detail === 0)
  } else if (d.journalPage && page === 'portfolio') {
    movePage(+d.journalPage, e.detail === 0, true)
  } else if (d.filter && page === 'portfolio') {
    portfolioFilter = d.filter
    journalPage = 1
    document
      .querySelectorAll('[data-filter]')
      .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === d.filter)))
    renderJournal()
  } else if (d.cohort) {
    cohort = d.cohort === 'original' ? 'original' : 'expanded'
    backtests()
    clearCharts()
    if (e.detail === 0) $('[data-cohort][aria-pressed="true"]')?.focus()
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
  // A close event is queued. A new quote or ticket may already be open.
  if (dlg.open) return
  practice.cancelConnection()
  stopQuote?.()
  stopQuote = null
  dlg.replaceChildren()
  clearCharts()
  if (data) monitor.route()
}
// The URL fragment identifies the current view, so keep it intact when skipping the header.
$('.skip').onclick = (event) => {
  event.preventDefault()
  main.focus({ preventScroll: true })
  main.scrollIntoView({ block: 'start' })
}
window.onhashchange = () => {
  if (dlg.open) dlg.close()
  render()
  if (page === 'overview' && returnToWatch) {
    const { ticker, scroll, y } = returnToWatch
    returnToWatch = null
    $('.watch-rows').scrollTop = scroll
    $('.watch-row[data-chart="' + ticker + '"]')?.focus({ preventScroll: true })
    window.scrollTo(0, y)
    return
  }
  if (page === 'stock' || page === 'compare') main.focus({ preventScroll: true })
  window.scrollTo(0, 0)
}
async function json(url, options) {
  const res = await fetch(url, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    ...options,
  })
  if (!res.ok) throw Error('Unavailable data')
  return readJson(res)
}
function mount(feed) {
  data = feed
  modelByTicker = Object.fromEntries(data.stocks.map((s) => [s.ticker, s]))
  forecastDates = forecastWindow(data.asof)
  allQuotes = mergeQuotes(data, marketFeed)
  byTicker = Object.fromEntries(allQuotes.map((s) => [s.ticker, s]))
  stocks = allQuotes.filter((s) => s.ticker !== 'SPY')
  watch = visibleWatch()
  sectors = [...new Set(stocks.map((s) => s.sector))].sort()
  render()
}
async function start() {
  const controls = document.querySelectorAll(
    'button[data-action="search"],button[data-action="alerts"],button[data-action="method"]',
  )
  controls.forEach((button) => {
    button.disabled = true
  })
  let published
  try {
    const [bundle, h, market, [savedModel, savedMarket]] = await Promise.all([
      json('data.json').catch(() => null),
      json('history.json').catch(() => null),
      json('market.json').catch(() => null),
      savedSnapshots(),
    ])
    historyData = validHistory(h) ? h : null
    const target = expectedClose()
    const fallback = validMarket(market) ? market : null
    marketFeed = accepted('market', savedMarket, fallback, target) || fallback
    const model = validModel(bundle) ? bundle : null
    let initial = accepted('model', savedModel, model, target) || model
    if (!initial) {
      // A broken local build asset must not hide a healthy published feed.
      published = await loadPublished()
      initial = accepted('model', published[0], null, expectedClose())
      if (!initial) throw Error('Invalid snapshot')
    }
    mount(initial)
    controls.forEach((button) => {
      button.disabled = false
    })
  } catch {
    $('.daily-health').textContent = 'Saved data unavailable'
    main.innerHTML =
      '<p class="empty" role="alert">Market data unavailable. <button class="reload" id="retry-data">Try again</button></p>'
    const retry = $('#retry-data')
    const stopRetry = watchFeeds(() => retry.onclick())
    retry.onclick = () => {
      if (retry.disabled) return
      stopRetry()
      retry.disabled = true
      retry.textContent = 'Checking market data…'
      return start()
    }
    return
  }
  await refreshFeeds(false, published)
  watchFeeds(refreshFeeds)
}

function syncFeedback(message) {
  const output = dlg.open && dlg.querySelector('#quote-result')
  if (output) output.textContent = message
  else notify(message)
}

function loadPublished() {
  const live = (url) =>
    json(url, {
      cache: 'no-cache',
      credentials: 'omit',
      signal: AbortSignal.timeout(15000),
    }).catch(() => null)
  return Promise.all([live(source), live(source.replace('/data.json', '/market.json'))])
}

async function refreshFeeds(manual = false, published) {
  if (checking) return
  checking = true
  reportCheck = manual
  if (manual) syncFeedback('Checking closing prices…')
  updateClock()
  try {
    if (page === 'practice') practice.repaint()
    const [candidateModel, candidateMarket] = published || (await loadPublished())
    const target = expectedClose()
    const remote = accepted('model', candidateModel, data, target)
    const market = accepted('market', candidateMarket, marketFeed, target)
    marketVerified = !!market
    modelVerified = !!remote
    // A carried SPY chart was absent from the response we just checked.
    benchmarkVerified = !!market && market === candidateMarket
    const firstCheck = !checked
    failed = !modelVerified || !marketVerified
    checked = new Date()

    const refreshModel = modelVerified && JSON.stringify(remote) !== JSON.stringify(data)
    const refreshMarket = marketVerified && JSON.stringify(market) !== JSON.stringify(marketFeed)
    if (modelVerified && (firstCheck || refreshModel)) void saveSnapshot('model', remote, target)
    if (marketVerified && (firstCheck || refreshMarket)) void saveSnapshot('market', market, target)
    if (refreshModel || refreshMarket) {
      const inputSelector = page === 'portfolio' ? '#journal-search' : '#query'
      const input = $(inputSelector)
      const focused = input && document.activeElement === input
      const scroll = $('.watch-rows')?.scrollTop
      if (refreshMarket) marketFeed = market
      mount(refreshModel ? remote : data)
      if (focused && $(inputSelector)) {
        $(inputSelector).focus({ preventScroll: true })
        $(inputSelector).setSelectionRange(input.selectionStart, input.selectionEnd)
      }
      if (scroll && $('.watch-rows')) $('.watch-rows').scrollTop = scroll
      if (dlg.open && ['detail', 'quick-quote'].includes(dlg.className)) {
        const top = dlg.scrollTop
        if (!Object.hasOwn(byTicker, detail)) dlg.close()
        else if (dlg.className === 'detail') stock(detail)
        else showNow(detail)
        if (dlg.open) dlg.scrollTop = top
      }
      if (dlg.open && dlg.classList.contains('finder')) $('#find').oninput()
    }
    if (dlg.open && dlg.classList.contains('method')) {
      const open = Array.from(dlg.querySelectorAll('details'), (item) => item.open)
      const scroll = dlg.scrollTop
      method()
      dlg.querySelectorAll('details').forEach((item, i) => {
        item.open = !!open[i]
      })
      dlg.scrollTop = scroll
    }
    if (reportCheck) {
      syncFeedback(
        failed
          ? 'Some feeds were unavailable. Kept the latest verified closes.'
          : refreshModel || refreshMarket
            ? 'Daily data updated'
            : 'No newer published closes',
      )
    }
  } finally {
    checking = false
    updateClock()
    monitor.paint()
    alerts.check()
  }
}
start()
