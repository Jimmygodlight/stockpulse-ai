// Exercise the static entry point without a browser, credentials or a network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { mergeQuotes, movers, validMarket } from '../v8/public/market.js'

const files = new URL('../v8/public/', import.meta.url)
const read = (name) => JSON.parse(readFileSync(new URL(name, files)))
// A retained price from an older session stays searchable but cannot rank.
const usable = (s) => !s.asof && Number.isFinite(s.day)
const nodes = new Map()
const handlers = new Map()
function click(dataset) {
  handlers.get('click')({ target: { closest: () => ({ dataset }) }, detail: 1 })
}
function element(key) {
  if (!nodes.has(key))
    nodes.set(key, {
      innerHTML: '',
      dataset: {},
      style: { setProperty() {} },
      value: '',
      focus() {},
      showModal() {
        this.open = true
      },
      close() {
        this.open = false
        this.onclose?.()
      },
      getBoundingClientRect: () => ({ top: 0 }),
      classList: { toggle() {}, contains: (name) => element(key).className === name },
      setAttribute(name, value) {
        this[name] = value
      },
      removeAttribute(name) {
        delete this[name]
      },
      append(node) {
        this.frame = node
      },
      replaceChildren(node, chart) {
        this.child = node
        this.plot = chart
      },
      querySelector: (s) => (s === '.close-caption span' ? null : element(s)),
      querySelectorAll: () => [],
      clientWidth: 0,
      clientHeight: 0,
      isConnected: true,
    })
  return nodes.get(key)
}
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
}
globalThis.document = {
  querySelector: element,
  querySelectorAll: () => [],
  documentElement: element('html'),
  createElement: () => ({
    setAttribute(k, v) {
      this[k] = v
    },
    remove() {},
    append(...nodes) {
      this.children = nodes
    },
  }),
  visibilityState: 'visible',
  removeEventListener(type, fn) {
    if (handlers.get(type) === fn) handlers.delete(type)
  },
  addEventListener(type, fn) {
    handlers.set(type, fn)
  },
}
const timers = new Set()
const widgetTimers = new Set()
let browserEvents = new EventTarget()
globalThis.window = {
  location: new URL('https://stockpulse.test/'),
  scrollTo() {},
  addEventListener: (...args) => browserEvents.addEventListener(...args),
  removeEventListener: (...args) => browserEvents.removeEventListener(...args),
  navigator: { onLine: true },
  setTimeout(fn, delay) {
    if (delay === 300000) {
      this.pollFeeds = fn
      return fn
    }
    if (delay === 12000) widgetTimers.add(fn)
    else timers.add(fn)
    return fn
  },
  clearTimeout(fn) {
    widgetTimers.delete(fn)
    timers.delete(fn)
  },
}
globalThis.location = { hash: '#overview' }

async function run(
  id,
  edit = () => {},
  {
    remoteMarket,
    noMarket = false,
    noHistory = false,
    noInitial = false,
    noPublished = false,
  } = {},
) {
  browserEvents.dispatchEvent(new Event('pagehide'))
  browserEvents = new EventTarget()
  widgetTimers.clear()
  timers.clear()
  nodes.clear()
  handlers.clear()
  location.hash = '#overview'
  const revision = read('data.json')
  revision.stocks.find((s) => s.ticker === 'SPY').prices[252] = 999.93
  edit(revision)
  globalThis.fetch = async (url) => {
    if (noInitial && url === 'data.json') return { ok: false }
    if (noHistory && url === 'history.json') return { ok: false }
    const published = url.startsWith('https:')
    if (noPublished && published) return { ok: false }
    if (url.endsWith('market.json')) {
      if (noMarket || (published && !remoteMarket)) return { ok: false }
      return Response.json(published ? remoteMarket : read(url))
    }
    return Response.json(published ? revision : read(url))
  }
  await import(new URL('app.js?case=' + id, files))
  await new Promise(setImmediate)
  return element('main')
}

test('A validated same-date price revision supersedes the bundled close', async () => {
  const main = await run('corrected', () => {})
  assert.match(main.innerHTML, /\$999\.93/)
})

const leaders = () =>
  Array.from(element('.daily').innerHTML.matchAll(/data-stock="([^"]+)"/g), (m) => m[1])
const tableRows = () =>
  Array.from(element('#table').innerHTML.matchAll(/<tr data-stock="([^"]+)"/g), (m) => m[1])
const screener = () => {
  location.hash = '#screener'
  window.onhashchange()
}

test('Daily signals show both extremes, with separate depth and size controls', async () => {
  const stocks = read('market.json').stocks.filter(usable)
  const quotes = new Map(stocks.map((s) => [s.ticker, s]))
  await run('daily')
  const check = (depth, minCap = 0) => {
    const shown = leaders()
    assert.equal(new Set(shown).size, 2 * depth)
    assert.equal(shown.length, 2 * depth)
    const expected = [1, -1].flatMap((sign) =>
      stocks
        .filter((s) => (!minCap || s.cap >= minCap) && s.day * sign > 0)
        .sort((a, b) => sign * (b.day - a.day))
        .slice(0, depth)
        .map((s) => s.day),
    )
    if (minCap) assert(shown.every((t) => quotes.get(t).cap >= minCap))
    assert.deepEqual(
      shown.map((t) => quotes.get(t).day),
      expected,
    )
  }
  assert.match(element('.daily').innerHTML, /Top gainers/)
  assert.match(element('.daily').innerHTML, /Top losers/)
  check(10)
  element('#depth').onchange({ target: { value: '50' } })
  check(50)
  element('#capitalization').onchange({ target: { value: '$10B+' } })
  check(50, 1e10)
})

test('Market data can neither inject forecasts nor overwrite model fields', () => {
  const data = read('data.json')
  const market = read('market.json')
  const extra = {
    model: true,
    eligible: true,
    net: 9,
    score: 8,
    win: 7,
    cik: 'invalid',
    explanation: 'wrong',
  }
  for (const ticker of ['AAPL', 'SOFI']) {
    Object.assign(
      market.stocks.find((s) => s.ticker === ticker),
      extra,
    )
  }
  const quotes = new Map(mergeQuotes(data, market).map((s) => [s.ticker, s]))
  const apple = data.stocks.find((s) => s.ticker === 'AAPL')
  const sofi = quotes.get('SOFI')
  for (const key of Object.keys(extra)) {
    assert.equal(quotes.get('AAPL')[key], key === 'model' ? true : apple[key])
    assert.equal(sofi[key], undefined)
  }
  assert.equal(sofi.price, market.stocks.find((s) => s.ticker === 'SOFI').price)
})

test('The forecast view shows both ranked tails even when all estimates are positive', async () => {
  const estimates = []
  await run('positive-forecasts', (revision) => {
    for (const s of revision.stocks) {
      if (!Number.isFinite(s.net) || s.ticker === 'SPY') continue
      estimates.push(s.ticker)
      s.net = estimates.length / 10000
    }
  })
  click({ signal: '40-session forecast' })
  const panel = element('.daily').innerHTML
  assert.match(panel, /Highest forecasts/)
  assert.match(panel, /Lowest forecasts/)
  assert.doesNotMatch(panel, /Top losers|class="move down"/)
  assert.deepEqual(leaders(), [...estimates.slice(-10).reverse(), ...estimates.slice(0, 10)])
})

test('Screener sorts gainers and losers by percentage from the most extreme first', async () => {
  await run('sides')
  screener()
  const stocks = read('market.json').stocks.filter(usable)
  const changes = new Map(stocks.map((s) => [s.ticker, s.day]))
  for (const [mode, sign] of [
    ['Gainers', 1],
    ['Losers', -1],
  ]) {
    click({ mode })
    const expected = stocks
      .map((s) => s.day)
      .filter((n) => n * sign > 0)
      .sort((a, b) => sign * (b - a))
    const actual = tableRows().map((t) => changes.get(t))
    assert(actual.length >= 10)
    assert.deepEqual(actual, expected.slice(0, actual.length))
  }
})

test('Skipping the header preserves the active view and focuses its content', async () => {
  const main = await run('skip')
  screener()
  const events = []
  main.focus = () => events.push('focus')
  main.scrollIntoView = () => events.push('scroll')
  element('.skip').onclick({ preventDefault: () => events.push('prevent') })
  assert.deepEqual(events, ['prevent', 'focus', 'scroll'])
  assert.equal(location.hash, '#screener')
})

test('Search arrows move between results and return to the input without picking a stock', async () => {
  await run('search-keys')
  click({ action: 'search' })
  const input = element('#find')
  const box = element('.results')
  const events = []
  input.focus = () => events.push('input')
  const first = { focus: () => events.push('first'), click: () => events.push('open') }
  const second = { focus: () => events.push('second') }
  box.querySelector = () => first
  const a = { querySelector: () => first }
  const b = { querySelector: () => second, previousElementSibling: a }
  a.nextElementSibling = b
  function arrow(key, row) {
    const event = { key, target: { closest: () => row }, preventDefault() {} }
    if (row) box.onkeydown(event)
    else input.onkeydown(event)
  }
  arrow('ArrowDown')
  arrow('ArrowDown', a)
  arrow('ArrowDown', b)
  arrow('ArrowUp', b)
  arrow('ArrowUp', a)
  input.onkeydown({ key: 'Enter', isComposing: true })
  assert.deepEqual(events, ['first', 'second', 'first', 'input'])
  // Without preventDefault Chromium also activates the newly focused
  // button, undoing the selection when it is a comparison chip.
  input.onkeydown({ key: 'Enter', preventDefault: () => events.push('prevent') })
  assert.deepEqual(events.slice(-2), ['prevent', 'open'])
})

test('New companies are searchable by name, ticker and alias in both search views', async () => {
  await run('aliases')
  screener()
  click({ action: 'search' })
  for (const [value, ticker] of [
    ['TSMC', 'TSM'],
    ['SpaceX', 'SPCX'],
    ['sofi', 'SOFI'],
    ['Rocket Lab', 'RKLB'],
    ['BRK.B', 'BRK-B'],
  ]) {
    element('#query').oninput({ target: { value } })
    assert.equal(tableRows()[0], ticker)
    element('#find').value = value
    element('#find').oninput()
    assert.equal(element('.results').innerHTML.match(/data-stock="([^"]+)"/)?.[1], ticker)
  }
})

test('The research roster can still supply daily movers if both market files fail', async () => {
  const main = await run('no-market', undefined, { noMarket: true })
  assert.match(main.innerHTML, /Market overview/)
  const symbols = new Set(read('data.json').stocks.map((s) => s.ticker))
  assert.equal(leaders().length, 20)
  assert(leaders().every((t) => symbols.has(t) && t !== 'SPY'))
  screener()
  assert.match(element('#table').innerHTML, /of 502 stocks/)
})

test('A market correction is independent of a rejected model update and labels stay text', async () => {
  const remoteMarket = read('market.json')
  const stock = remoteMarket.stocks.find((s) => s.ticker === 'SOFI')
  stock.day = 10
  stock.name = '<b>Corrected</b>'
  stock.sector = '<u>Sector</u>'
  const main = await run(
    'market-revision',
    (r) => {
      r.paper.recorded = false
    },
    { remoteMarket },
  )
  assert.doesNotMatch(main.innerHTML, /\$999\.93/)
  assert.equal(leaders()[0], 'SOFI')
  assert.match(element('.daily').innerHTML, /&lt;b&gt;Corrected&lt;\/b&gt;/)
  assert.doesNotMatch(element('.daily').innerHTML, /<b>Corrected/)
  screener()
  assert.match(main.innerHTML, /&lt;u&gt;Sector/)
  assert.doesNotMatch(main.innerHTML, /<u>Sector/)
})

test('A duplicate in the published directory cannot replace the bundled market', async () => {
  const remoteMarket = read('market.json')
  const stock = remoteMarket.stocks.find((s) => s.ticker === 'SOFI')
  stock.day = 10
  remoteMarket.stocks.push(stock)
  await run('duplicate', undefined, { remoteMarket })
  const sorted = read('market.json')
    .stocks.filter(usable)
    .sort((a, b) => b.day - a.day)
  assert.equal(leaders()[0], sorted[0].ticker)
})
test('The fallback survives an incomplete remote response', async () => {
  const main = await run('incomplete', (r) => r.stocks.pop())
  assert.match(main.innerHTML, /Market overview/)
  assert.doesNotMatch(main.innerHTML, /\$999\.93/)
})
test('A draft cannot replace the published close', async () => {
  const main = await run('draft', (r) => {
    r.paper.recorded = false
  })
  assert.doesNotMatch(main.innerHTML, /\$999\.93/)
})
test('Navigation stays on known views and search text stays in the input', async () => {
  const main = await run('navigation', () => {})
  for (const [hash, title] of [
    ['#portfolio', 'Paper portfolio'],
    ['#backtests', 'Backtests'],
    ['#constructor', 'Market overview'],
    ['#unknown', 'Market overview'],
    ['#screener', 'Stock screener'],
  ]) {
    location.hash = hash
    window.onhashchange()
    assert(main.innerHTML.includes(title))
  }
  const text = 'AAPL & "special" <b>sample</b>'
  element('#query').oninput({ target: { value: text } })
  window.onhashchange()
  assert.equal(element('#query').value, text)
  assert(!main.innerHTML.includes('special'))
  assert(element('#table').innerHTML.includes('No matching stocks'))
  element('#query').oninput({ target: { value: 'Apple Inc.' } })
  assert(element('#table').innerHTML.includes('AAPL'))
})

test('Both daily totals include tiny moves but exclude unchanged stocks', async () => {
  const remoteMarket = read('market.json')
  for (const [ticker, day] of [
    ['SOFI', -0.00001],
    ['ARM', 0.00001],
    ['TSM', 0],
  ]) {
    remoteMarket.stocks.find((s) => s.ticker === ticker).day = day
  }
  await run('tiny-changes', undefined, { remoteMarket })
  const daily = element('.daily').innerHTML
  screener()
  for (const [mode, sign, ticker, value] of [
    ['Losers', -1, 'SOFI', '-0.0010%'],
    ['Gainers', 1, 'ARM', '+0.0010%'],
  ]) {
    const count = remoteMarket.stocks.filter((s) => usable(s) && sign * s.day > 0).length
    assert(daily.includes(`Top ${mode.toLowerCase()}<span>${count.toLocaleString('en-US')}</span>`))
    click({ mode })
    assert(element('#table').innerHTML.includes(`of ${count} stocks`))
    element('#query').oninput({ target: { value: ticker } })
    assert(element('#table').innerHTML.includes(value))
    element('#query').oninput({ target: { value: 'TSM' } })
    assert(!tableRows().includes('TSM'))
    element('#query').oninput({ target: { value: '' } })
  }
})

test('1D on the overview follows watchlist changes, stops on navigation and leaves daily signals intact', async () => {
  const main = await run('one-day')
  const signals = leaders()
  assert.match(main.innerHTML, /data-period="1D".*?1D<\/button><button data-period="1W"/)
  assert.match(main.innerHTML, /data-chart="AAPL"/)
  const root = element('.benchmark')
  click({ period: '1D' })
  assert.match(root.innerHTML, /data-period="1D" aria-pressed="true"/)
  assert.match(root.innerHTML, /Delayed quotes/)
  assert.doesNotMatch(root.innerHTML, /class="chart"|data-action="compare"/)
  assert.equal(timers.size, 1)
  click({ chart: 'AAPL' })
  assert.match(root.innerHTML, /currently AAPL/)
  assert.match(root.innerHTML, /data-board="single"/)
  assert.match(element('[data-board="single"]').dataset.fallback, /AAPL .* close/)
  assert.equal(timers.size, 1)
  click({ period: '1W' })
  assert.match(root.innerHTML, /AAPL close in USD/)
  assert.equal(timers.size, 0)
  assert.equal(element('[data-reload]').onclick, null)
  assert.deepEqual(leaders(), signals)
  click({ period: '1D' })
  screener()
  assert.equal(timers.size, 0)
  assert(!handlers.has('visibilitychange'))
})

test('The MSI quick quote retains a correctly labeled daily chart on timeout, retries and cleans up', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-25T10:44:42Z'))
  await run('msi')
  location.hash = '#intraday'
  window.onhashchange()
  click({ stock: 'MSI' })
  const host = element('[data-board="single"]')
  assert.match(host.plot['aria-label'], /MSI daily closes/)
  assert.equal(element('.delayed').textContent, 'Daily close')
  await new Promise(setImmediate)
  assert.equal(host.frame, undefined)
  assert.equal(widgetTimers.size, 0)
  element('[data-tradingview]').onclick()
  await new Promise(setImmediate)
  const initial = host.frame
  assert.match(decodeURIComponent(initial.src), /NYSE:MSI/)
  assert.doesNotMatch(decodeURIComponent(initial.src), /prices|fallback|close ·/)
  assert.equal(widgetTimers.size, 1)
  const [expire] = widgetTimers
  expire()
  assert.match(host.child.children[1].textContent, /1D unavailable/)
  assert.match(host.plot['aria-label'], /MSI daily closes/)
  assert.match(element('[data-chart-external]').href, /NYSE%3AMSI/)
  assert.match(element('dialog').innerHTML, /data-practice="MSI"/)
  element('[data-reload]').onclick()
  await new Promise(setImmediate)
  assert.notEqual(host.frame, initial)
  assert.equal(widgetTimers.size, 1)
  element('[data-tradingview]').onclick()
  assert.equal(widgetTimers.size, 0)
  assert.match(host.plot['aria-label'], /MSI daily closes/)
  element('[data-tradingview]').onclick()
  await new Promise(setImmediate)
  assert.equal(widgetTimers.size, 1)
  click({ action: 'close' })
  assert.equal(widgetTimers.size, 0)
})

test('An unverified short-history listing retains its close and a 1D fallback in details', async () => {
  await run('unverified')
  const dlg = element('dialog')
  click({ stock: 'IDXG' })
  assert.match(dlg.innerHTML, /data-period="Close" aria-pressed="true"/)
  assert.doesNotMatch(dlg.innerHTML, /data-period="1W"/)
  click({ period: '1D' })
  element('[data-tradingview]').onclick()
  await new Promise(setImmediate)
  assert.match(dlg.innerHTML, /data-board="single"/)
  assert.equal(timers.size, 1)
  const message = element('[data-board="single"]').child.textContent
  assert.match(message, /No verified intraday listing/)
  assert.match(message, /IDXG .* close · \$/)
  element('[data-tradingview]').onclick()
  click({ period: 'Close' })
  assert.match(dlg.innerHTML, /Closing date/)
  assert.equal(timers.size, 0)
  click({ action: 'onChart' })
  assert(!dlg.open)
  assert.match(element('.benchmark').innerHTML, /currently IDXG/)
  click({ chart: 'SPY' })
  assert.match(element('.benchmark').innerHTML, /SPY close in USD/)
})

test('Offline day charts show a dated fallback and closing a detail stops its refresh', async () => {
  await run('offline')
  window.navigator.onLine = false
  try {
    click({ stock: 'NVDA' })
    click({ period: '1D' })
    const host = element('[data-board="single"]')
    assert.equal(host.child.children[0].textContent, 'Recent daily closes')
    assert.match(host.child.children[1].textContent, /offline/)
    assert.match(host.plot['aria-label'], /NVDA daily closes/)
    assert.match(host.dataset.fallback, /NVDA .* close/)
    assert(element('[data-reload]').disabled)
    click({ action: 'close' })
    assert(!handlers.has('visibilitychange'))
  } finally {
    window.navigator.onLine = true
  }
})

test('Chart search, comparisons and the SPY shortcut preserve the selected range', async () => {
  await run('compare')
  const main = element('.benchmark')
  click({ period: '1M' })
  click({ action: 'symbol' })
  assert.match(element('.results').innerHTML, /data-chart="AAPL"/)
  click({ chart: 'AAPL' })
  click({ action: 'compare' })
  assert.match(element('.results').innerHTML, /data-pair="SPY"/)
  assert.doesNotMatch(element('.results').innerHTML, /data-pair="AAPL"/)
  element('#find').value = 'IDXG'
  element('#find').oninput()
  assert.match(element('.results').innerHTML, /shorter range/)
  element('#find').value = 'spy'
  element('#find').oninput()
  click({ pair: 'SPY' })
  assert.match(main.innerHTML, /AAPL and SPY percentage returns/)
  assert.match(main.innerHTML, /data-period="1M" aria-pressed="true"/)
  assert.doesNotMatch(main.innerHTML, /quote-value/)
  click({ period: '3M' })
  assert.match(main.innerHTML, /AAPL and SPY percentage returns/)
  click({ action: 'unpair' })
  assert.match(main.innerHTML, /AAPL close in USD/)
  click({ action: 'details' })
  assert.match(element('dialog').innerHTML, /data-period="3M" aria-pressed="true"/)
  click({ period: '1W' })
  click({ action: 'onChart' })
  assert.match(main.innerHTML, /data-period="1W" aria-pressed="true"/)
  click({ chart: 'SPY' })
  assert.match(main.innerHTML, /SPY close in USD/)
  assert.match(main.innerHTML, /data-period="1W" aria-pressed="true"/)
})

test('A delayed market directory never overwrites a newer model price or supplies stale movers', () => {
  const model = {
    asof: '2026-12-18',
    dates: ['2026-12-17', '2026-12-18'],
    stocks: [{ ticker: 'AAPL', prices: [100, 110], net: 0.03 }],
  }
  const directory = {
    asof: '2026-12-17',
    dates: ['2026-12-16', '2026-12-17'],
    stocks: ['AAPL', 'SOFI'].map((ticker) => ({
      ticker,
      prices: [1, 100],
      price: 100,
      day: 99,
      cap: 900,
      volume: 200,
    })),
  }
  const rows = mergeQuotes(model, directory)
  assert.equal(rows[0].price, 110)
  assert.equal(rows[0].asof, model.asof)
  assert.equal(rows[0].volume, null)
  assert.equal(rows[0].capAsOf, directory.asof)
  assert(Math.abs(rows[0].day - 0.1) < 1e-8)
  assert.equal(rows[1].asof, directory.asof)
  assert.equal(rows[1].price, 100)
  assert.deepEqual(
    movers(rows, false, 0, model.asof).highest.map((r) => r.stock.ticker),
    ['AAPL'],
  )
  assert.equal(movers(rows, true, 0, model.asof).highest[0].value, 0.03)
})

test('Backup feeds identify retained prices and suppress unverified changes in both rankings', async () => {
  const m = read('market.json')
  m.provider = 'yahoo'
  m.metadataAsOf = m.dates.at(-2)
  const first = m.stocks.find((s) => s.ticker === 'SOFI')
  const second = m.stocks.find((s) => s.ticker === 'TSM')
  Object.assign(first, { asof: m.dates.at(-2), prices: [first.price], day: 100 })
  Object.assign(second, { prices: [second.price], day: null })
  assert(validMarket(m))
  await run('held-close', undefined, { remoteMarket: m })
  assert(!leaders().includes('SOFI'))
  assert.match(element('.daily-health').innerHTML, /older quotes?/)
  screener()
  element('#query').oninput({ target: { value: 'SOFI' } })
  assert.match(element('#table').innerHTML, /prior-date/)
  click({ mode: 'Gainers' })
  assert(!tableRows().includes('SOFI'))
  first.asof = m.asof
  assert(!validMarket(m))
  first.asof = m.dates.at(-2)
  m.metadataAsOf = '2099-01-05'
  assert(!validMarket(m))
})

test('An open dashboard picks up a correction without reloading and survives an outage', async () => {
  const remoteMarket = read('market.json')
  await run('automatic', undefined, { remoteMarket })
  const ticker = remoteMarket.stocks.find((s) => s.ticker === 'SOFI')
  ticker.day = 9
  await window.pollFeeds()
  assert.equal(leaders()[0], 'SOFI')
  const lastGood = leaders()
  globalThis.fetch = async () => ({ ok: false })
  await window.pollFeeds()
  assert.deepEqual(leaders(), lastGood)
  assert.match(element('.daily-health').innerHTML, /Could not verify/)
  assert.match(element('.daily-health').innerHTML, /Check daily updates/)
})

const versionLabel = /\bv[678]\b/i
const visibleText = (html) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

// Two subsequent trading sessions. Quotes have advanced one session past the
// forecast, just as they can between the two separate nightly publications.
function nextDirectory() {
  const seed = read('market.json')
  const quotes = {
    asof: '2026-12-22',
    dates: [...seed.dates.slice(2), '2026-12-21', '2026-12-22'],
    stocks: seed.stocks.filter(usable),
  }
  const apple = quotes.stocks.find((s) => s.ticker === 'AAPL')
  Object.assign(apple, { prices: [350, 357], price: 357, day: 0.02 })
  assert(validMarket(quotes))
  return quotes
}

function advanceModel(feed, asof, price) {
  feed.dates = [...feed.dates.slice(1), asof]
  feed.asof = feed.paper.asof = asof
  feed.stocks.find((s) => s.ticker === 'AAPL').prices[252] = price
}

test('Header separates verified prices from an older forecast and tracks independent outages and recovery', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-22T23:00:00Z'))
  const directory = nextDirectory()
  let model
  const main = await run(
    'separate-cutoffs',
    (r) => {
      model = r
      advanceModel(r, '2026-12-21', 350)
    },
    { remoteMarket: directory },
  )
  const status = () => visibleText(element('.daily-health').innerHTML)
  assert.match(status(), /Forecast pending/)
  assert.match(
    element('.daily-health').innerHTML,
    /aria-label="Forecast pending\. Data status and methodology"/,
  )
  assert.match(status(), /Prices Dec 22, 2026 Nasdaq/)
  assert.match(status(), /Forecasts Dec 21, 2026 Yahoo Finance \+ SEC/)
  assert.match(status(), /Checks every 5 min/)
  assert.match(visibleText(main.innerHTML), /Close · Dec 21, 2026 · Yahoo Finance · Daily/)
  click({ action: 'method' })
  const dialog = element('dialog')
  const details = () => visibleText(dialog.innerHTML)
  assert.match(details(), /Published · [\d,]+ US listings from Nasdaq through Dec 22, 2026/)
  assert.match(details(), /Published · Forecasts and SPY through Dec 21, 2026/)
  assert.match(details(), /22:40 UTC/)
  assert.match(details(), /05:35 UTC/)

  // Leave the methodology open. Even an unchanged close needs a new status.
  const poll = async (market, forecast) => {
    globalThis.fetch = async (url) => {
      const file = url.endsWith('market.json') ? market : forecast
      return file ? Response.json(file) : { ok: false }
    }
    await window.pollFeeds()
  }
  await poll(directory, null)
  assert.match(status(), /Could not verify the forecast feed/)
  assert.match(details(), /Saved copy · Forecasts and SPY through Dec 21, 2026/)
  const updated = structuredClone(model)
  advanceModel(updated, '2026-12-22', 357)
  await poll(null, updated)
  assert.match(status(), /Could not verify the price feed/)
  assert.match(details(), /Saved copy · [\d,]+ US listings from Nasdaq through Dec 22, 2026/)
  assert.match(details(), /Published · Forecasts and SPY through Dec 22, 2026/)
  await poll(directory, updated)
  assert.match(status(), /Up to date/)
  assert.doesNotMatch(status(), /Could not verify|pending/)
  assert.doesNotMatch(details(), /Saved copy/)
})

test('Forecast details keep the signal close, evidence and risk separate from a newer market quote', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-22T23:00:00Z'))
  const main = await run(
    'signal-cutoff',
    (feed) => {
      advanceModel(feed, '2026-12-21', 350)
      Object.assign(
        feed.stocks.find((s) => s.ticker === 'AAPL'),
        {
          net: 0.035,
          win: 0.592,
          volatility: 0.252,
          explanation:
            'Price trend adds 0.37 to the V6 score. Revenue growth adds 0.11. V7 estimates a positive return.',
          note: 'Old V6 label',
          noteProvider: 'Research',
        },
      )
    },
    { remoteMarket: nextDirectory() },
  )
  assert.match(visibleText(main.innerHTML), /Dec 22, 2026 – Feb 19, 2027 · 40 trading sessions/)
  click({ stock: 'AAPL' })
  const text = visibleText(element('dialog').innerHTML)
  assert.match(text, /AAPL forecast/)
  assert.match(text, /Cutoff Dec 21, 2026/)
  assert.match(text, /Signal close \$350\.00/)
  assert.match(text, /Close · Dec 22, 2026 · \$357\.00/)
  assert.match(text, /Est. net return \+3\.5%/)
  assert.match(text, /Chance of gain 59\.2%/)
  assert.match(text, /Annual volatility 25\.2%/)
  assert.match(text, /Illustrative range -6\.5% to \+13\.5%/)
  assert.match(text, /no assigned probability/)
  assert.match(text, /Why this signal\? Price trend raised the ranking score\. Revenue growth/)
  assert.match(text, /213 overlapping 40-session price changes/)
  assert.doesNotMatch(text, versionLabel)
  for (const ticker of ['SPY', 'SOFI', 'AEP']) {
    click({ stock: ticker })
    const other = visibleText(element('dialog').innerHTML)
    assert.match(other, ticker === 'SPY' ? /Market benchmark/ : /Market data only/)
    assert.doesNotMatch(other, /Why this signal|Chance of gain|Illustrative range/)
    assert.doesNotMatch(other, versionLabel)
  }
})

test('All forecasts opens the eligible list ordered by selection score, distinct from paper picks', async () => {
  const main = await run('forecast-action')
  const { stocks, picks } = read('data.json')
  const expected = stocks
    .filter((s) => s.eligible)
    .sort((a, b) => b.score - a.score || a.ticker.localeCompare(b.ticker))
  const overview = visibleText(main.innerHTML)
  assert.match(overview, /Stock forecasts .*Why this signal\?.*Market overview/)
  assert(overview.includes('All ' + expected.length + ' forecasts'))
  assert.match(main.innerHTML, /data-action="forecasts"/)
  assert.doesNotMatch(main.innerHTML, versionLabel)
  click({ action: 'forecasts' })
  assert.equal(location.hash.replace(/^#/, ''), 'screener')
  screener()
  assert.match(main.innerHTML, /aria-pressed="true" data-mode="Forecasts"/)
  assert.deepEqual(
    tableRows(),
    expected.slice(0, 25).map((s) => s.ticker),
  )
  assert(element('#table').innerHTML.includes('of ' + expected.length + ' stocks'))
  assert.doesNotMatch(main.innerHTML + element('#table').innerHTML, versionLabel)
  element('#query').oninput({ target: { value: 'SOFI' } })
  assert.deepEqual(tableRows(), [])
  element('#query').oninput({ target: { value: '' } })
  click({ mode: 'Paper picks' })
  assert.deepEqual(tableRows().sort(), picks.map((p) => p.ticker).sort())
})

test('Both backtest cohorts show flagship KPIs and SPY gaps at each cost, independently of the chart', async (t) => {
  const main = await run('cost-comparison')
  location.hash = '#backtests'
  window.onhashchange()
  const history = read('history.json')
  const percent = (n) => (n * 100).toFixed(2) + '%'
  for (const cohort of ['expanded', 'original']) {
    if (cohort === 'original') click({ cohort })
    const h = history[cohort]
    const baseline = h.costs[0]
    const html = main.innerHTML
    const text = visibleText(html)
    assert.doesNotMatch(html, versionLabel)
    assert(html.includes('data-cohort="' + cohort + '" aria-pressed="true"'))
    assert(text.includes(h.equities + ' stocks'))
    assert.match(text, /Jan 2, 2025 – Dec 11, 2026 · Historical simulation/)
    assert.match(text, /Buy and hold SPY/)
    assert.match(text, /Walk-forward replay/)
    assert.match(text, /slippage/)
    assert(text.includes('StockPulse return +' + percent(baseline.v6.total_return)))
    assert(text.includes('S&amp;P 500 return +' + percent(baseline.spy)))
    assert(text.includes('Max drawdown ' + percent(baseline.v6.drawdown)))
    assert(
      text.includes('Profitable trades ' + (baseline.v6.stock_win_rate * 100).toFixed(1) + '%'),
    )
    const rows = Array.from(
      html.matchAll(/<tr data-fee="(\d+)"([^>]*)>(.*?)<\/tr>/gs),
      ([, fee, attrs, cells]) => ({
        dataset: { fee },
        hidden: attrs.includes('hidden'),
        cells: visibleText(cells),
      }),
    )
    assert.equal(rows.length, h.costs.length)
    for (const [i, row] of rows.entries()) {
      const { bps, v6, spy, spy_drawdown } = h.costs[i]
      assert.equal(row.dataset.fee, String(bps))
      assert.equal(
        row.cells,
        [
          percent(bps / 10000),
          percent(v6.total_return),
          percent(spy),
          ((v6.total_return - spy) * 100).toFixed(2) + ' pp',
          percent(v6.drawdown),
          percent(spy_drawdown),
        ].join(' '),
      )
    }
    const query = t.mock.method(document, 'querySelectorAll', (selector) =>
      selector === '[data-fee]' ? rows : [],
    )
    element('#cost-filter').onchange({ target: { value: '20' } })
    assert.deepEqual(
      rows.filter((r) => !r.hidden).map((r) => r.dataset.fee),
      ['20'],
    )
    assert.equal(main.innerHTML, html)
    element('#cost-filter').onchange({ target: { value: 'all' } })
    assert(rows.every((r) => !r.hidden))
    query.mock.restore()
  }
})

test('Version labels are confined to a collapsed changelog and the footer explains the limits', async () => {
  const shell = readFileSync(new URL('index.html', files), 'utf8')
  assert.match(shell, /Historical backtests do not guarantee future performance/)
  assert.match(shell, /financial advice/)
  assert.doesNotMatch(shell.replace(/<meta[^>]*>/g, ''), versionLabel)
  const main = await run('secondary-history')
  click({ signal: '40-session forecast' })
  assert.doesNotMatch(element('.daily').innerHTML, versionLabel)
  location.hash = '#portfolio'
  window.onhashchange()
  assert.doesNotMatch(main.innerHTML + element('.daily-health').innerHTML, versionLabel)
  click({ action: 'method' })
  const html = element('dialog').innerHTML
  const match = html.match(
    /<details([^>]*)>\s*<summary>Model changelog<\/summary>[\s\S]*?<\/details>/,
  )
  assert(match)
  assert.doesNotMatch(match[1], /\bopen\b/)
  for (const name of ['V6', 'V7', 'V8']) assert(visibleText(match[0]).includes(name))
  assert.doesNotMatch(visibleText(html.replace(match[0], '')), versionLabel)
})

test('Market map, chart overlays, watchlist period and breadth filters work together', async () => {
  const main = await run('market-tools')
  assert.match(main.innerHTML, /data-market-view="map"/)
  assert.match(main.innerHTML, /1M trend and 1D change/)
  assert.match(main.innerHTML, /class="spark reference"/)
  assert.match(main.innerHTML, /data-study="sma50"/)
  const chart = element('.benchmark')
  click({ study: 'sma50' })
  assert.match(chart.innerHTML, /data-study="sma50" aria-pressed="true"/)
  click({ marketView: 'map' })
  assert.match(chart.innerHTML, /Market capitalization heatmap/)
  click({ watchRange: '1W' })
  assert.match(element('.watch').innerHTML, /1W trend and 1W change/)
  assert.doesNotMatch(element('.watch').innerHTML, /1M trend/)
  click({ watchRange: '1M' })
  assert.match(element('.watch').innerHTML, /data-watch-range="1M" aria-pressed="true"/)
  click({ chart: 'AAPL' })
  assert.match(chart.innerHTML, /AAPL close in USD/)
  assert.match(chart.innerHTML, /data-study="sma50" aria-pressed="true"/)
  click({ action: 'details' })
  const dlg = element('dialog')
  assert.match(dlg.innerHTML, /data-action="setAlert"/)
  assert.match(dlg.innerHTML, /data-practice="AAPL"/)
  assert.match(dlg.innerHTML, /Price performance/)
  assert.match(dlg.innerHTML, /data-study="sma50" aria-pressed="true"/)
  click({ action: 'close' })
  click({ breadth: 'down' })
  assert.equal(location.hash, 'screener')
  screener()
  assert.match(main.innerHTML, /data-mode="Losers"/)
  assert.match(element('#screen-tools').innerHTML, /Save screen/)
  const quotes = read('market.json').stocks
  const eligible = new Set(quotes.filter((s) => !s.asof && s.day < 0).map((s) => s.ticker))
  assert.equal(tableRows().length, 25)
  assert(tableRows().every((symbol) => eligible.has(symbol)))
})

test('The practice account and closing alerts are reachable and leave published research unchanged', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-18T23:00:00Z'))
  const main = await run('account', () => {}, { remoteMarket: read('market.json') })
  location.hash = '#portfolio'
  window.onhashchange()
  const paper = main.innerHTML
  location.hash = '#practice'
  window.onhashchange()
  assert.match(main.innerHTML, /Practice account/)
  assert.match(main.innerHTML, /Try a virtual trade/)
  click({ action: 'newTrade' })
  assert.match(element('.results').innerHTML, /data-practice="AAPL"/)
  click({ practice: 'AAPL' })
  const dlg = element('dialog')
  assert.match(dlg.innerHTML, /Review practice buy/)
  element('#shares').value = '2'
  element('#order').onsubmit({ preventDefault() {} })
  assert.match(dlg.innerHTML, /Confirm practice buy/)
  element('#fill-practice').onclick({ currentTarget: {} })
  assert.match(main.innerHTML, /Trade history/)
  assert.match(main.innerHTML, /data-side="sell"/)
  click({ stock: 'AAPL' })
  click({ action: 'setAlert' })
  assert.match(dlg.innerHTML, /Create alert/)
  click({ action: 'close' })
  click({ action: 'alerts' })
  assert.match(dlg.innerHTML, /Closing price alerts/)
  location.hash = '#portfolio'
  window.onhashchange()
  assert.equal(main.innerHTML, paper)
})

test('Watchlist mini charts use only the selected closes and never substitute a shorter window', async () => {
  const { spark } = await import('../v8/public/charts.js')
  const prices = [100, ...Array(16).fill(82), 70, 72, 74, 76, 78, 80]
  assert.match(spark(prices, 21, true), /spark reference/)
  assert.match(spark(prices, 21), /spark down/)
  const week = spark(prices, 5)
  assert.match(week, /spark up/)
  assert.equal(week.match(/L/g).length, 5)
  assert.equal(spark(prices, 63), '')
  assert.equal(spark([null, ...prices.slice(-5)], 5), '')
  assert.equal(spark([10, 11, 12, 13, 14, null], 5), '')
})

test('A delayed close never strands an intraday practice buy. The same holding can be repriced and sold.', async (t) => {
  const now = Date.parse('2026-12-23T16:30:00Z')
  t.mock.method(Date, 'now', () => now)
  const main = await run('late-practice', () => {}, { remoteMarket: read('market.json') })
  location.hash = '#intraday'
  window.onhashchange()
  const dlg = element('dialog')
  assert.match(main.innerHTML, /data-action="newTrade"/)
  click({ stock: 'AAPL' })
  assert.match(dlg.innerHTML, /data-practice="AAPL" data-side="buy"/)
  click({ practice: 'AAPL', side: 'buy' })
  assert.match(dlg.innerHTML, /id="use-snapshot"/)
  assert.doesNotMatch(dlg.innerHTML, /id="order"/)
  element('#use-snapshot').onclick()
  element('#shares').value = '2'
  element('#order').onsubmit({ preventDefault() {} })
  assert.match(dlg.innerHTML, /Saved close/)
  element('#fill-practice').onclick({ currentTarget: {} })
  assert.equal(location.hash, 'practice')
  location.hash = '#practice'
  window.onhashchange()
  assert.match(main.innerHTML, /Intraday prices for holdings/)
  assert.match(main.innerHTML, /data-intraday="AAPL"/)
  assert.match(main.innerHTML, /data-mark="AAPL"/)
  click({ intraday: 'AAPL' })
  assert.match(dlg.innerHTML, /data-board="single"/)
  click({ mark: 'AAPL' })
  element('#mark-price').value = '-2'
  element('#mark-form').onsubmit({ preventDefault() {} })
  assert.match(element('#mark-error').textContent, /positive USD/)
  element('#mark-price').value = '500'
  element('#mark-form').onsubmit({ preventDefault() {} })
  assert.match(main.innerHTML, /Manual · Dec 23/)
  assert.match(main.innerHTML, /\$1,000\.00/)
  click({ practice: 'AAPL', side: 'sell' })
  element('#shares').value = '2'
  element('#order').onsubmit({ preventDefault() {} })
  assert.match(dlg.innerHTML, /Confirm practice sell/)
  assert.match(dlg.innerHTML, /Manual · Dec 23/)
  element('#fill-practice').onclick({ currentTarget: {} })
  assert.match(main.innerHTML, /No open positions/)
  assert.doesNotMatch(main.innerHTML, /Intraday prices for holdings/)
  assert.match(main.innerHTML, /Saved close/)
  assert.match(main.innerHTML, /Manual · Dec 23/)
  location.hash = '#portfolio'
  window.onhashchange()
  assert.doesNotMatch(main.innerHTML, /Manual · Dec 23/)
  assert.match(main.innerHTML, /Practice trade/)
})

test('A personal feed reprices holdings on the minute and blocks stale order confirmation', async (t) => {
  let now = Date.parse('2026-12-23T16:30:00Z')
  t.mock.method(Date, 'now', () => now)
  const main = await run('personal-feed', () => {}, { remoteMarket: read('market.json') })
  const prior = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, opts) => {
    if (new URL(url, 'https://stockpulse.invalid').origin !== 'https://api.twelvedata.com')
      return prior(url, opts)
    requests.push(url)
    return Response.json({
      symbol: 'AAPL',
      currency: 'USD',
      exchange: 'NASDAQ',
      mic_code: 'XNGS',
      datetime: '2026-12-23',
      last_quote_at: Math.floor(now / 1000),
      close: requests.length === 1 ? '100' : '110',
      previous_close: '95',
    })
  }
  t.after(() => {
    globalThis.fetch = prior
  })
  location.hash = '#practice'
  window.onhashchange()
  click({ action: 'connectQuotes' })
  const form = element('#feed-form')
  element('#feed-key').value = 'tab-only-fixture-quote'
  await form.onsubmit({ preventDefault() {} })
  assert.equal(element('#feed-key').value, '')
  assert.equal(requests.length, 1)
  const dlg = element('dialog')
  click({ practice: 'AAPL' })
  await new Promise(setImmediate)
  assert.match(dlg.innerHTML, /Twelve Data · Dec 23/)
  element('#shares').value = '2'
  element('#order').onsubmit({ preventDefault() {} })
  element('#fill-practice').onclick({ currentTarget: {} })
  assert.match(main.innerHTML, /\$9,999.90/)
  assert.doesNotMatch(main.innerHTML, /tab-only-fixture/)
  click({ practice: 'AAPL', side: 'sell' })
  await new Promise(setImmediate)
  element('#shares').value = '1'
  element('#order').onsubmit({ preventDefault() {} })
  assert.match(dlg.innerHTML, /Confirm practice sell/)
  now += 60000
  for (const cb of [...timers]) cb()
  await new Promise(setImmediate)
  assert.equal(requests.length, 2)
  assert.match(element('#practice-values').innerHTML, /\$10,019\.90/)
  assert.match(element('#practice-values').innerHTML, /\+\$19\.90/)
  element('#fill-practice').onclick({ currentTarget: {} })
  assert.match(dlg.innerHTML, /Price or source changed/)
  click({ action: 'close' })
  click({ action: 'disconnectQuotes' })
  assert.match(element('#practice-values').innerHTML, /Last fill/)
  location.hash = '#overview'
  window.onhashchange()
  assert.equal(timers.size, 0)
})

test('Unusable backtest data cannot disable prices or the methodology dialog', async () => {
  const main = await run('missing-history', undefined, { noHistory: true })
  assert.match(main.innerHTML, /\$999\.93/)
  location.hash = '#backtests'
  window.onhashchange()
  assert.match(main.innerHTML, /Historical results unavailable/)
  click({ action: 'method' })
  assert.match(element('dialog').innerHTML, /comparison data is unavailable/)
})

test('Only valid unique saved tickers render and malformed local theme preferences fall back safely', async (t) => {
  const settings = new Map([
    ['sp8.watch', JSON.stringify(['AAPL', 'AAPL', ['NVDA'], null, 'not-listed'])],
    ['sp8.theme', JSON.stringify({ toString: null })],
  ])
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key) => settings.get(key) ?? null },
  })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
  const main = await run('saved-preferences', (feed) => {
    feed.paper.recorded = 'false'
  })
  assert.equal(document.documentElement.dataset.theme, 'dark')
  assert.equal(main.innerHTML.match(/data-chart="AAPL"/g)?.length, 1)
  assert.doesNotMatch(main.innerHTML, /data-chart="NVDA"|not-listed|\$999\.93/)
})

test('Every watchlist row is a stock permalink with quote, analysis, and practice actions', async () => {
  const main = await run('stock-page')
  for (const t of ['AAPL', 'NVDA', 'TSLA', 'META', 'GOOGL']) {
    assert.match(
      main.innerHTML,
      new RegExp(`<a class="watch-row" href="#stock/${t}"[^>]*>.*?data-format="watch".*?</a>`),
    )
  }
  click({ watchRange: '1W' })
  const rows = element('.watch-rows')
  rows.scrollTop = 94
  location.hash = '#stock/NVDA'
  window.onhashchange()
  assert.match(document.title, /NVDA/)
  assert.match(main.innerHTML, /<h1>NVDA<\/h1>/)
  assert.match(main.innerHTML, /data-period="1W" aria-pressed="true"/)
  assert.match(main.innerHTML, /NVDA close in USD/)
  assert.match(main.innerHTML, /data-spot="NVDA" data-format="detail"/)
  assert.match(main.innerHTML, /data-practice="NVDA"/)
  assert.match(main.innerHTML, /data-action="stockAlert"/)
  assert.match(main.innerHTML, /Price performance/)
  assert.match(main.innerHTML, /href="#overview"/)
  click({ period: '3M' })
  assert.match(main.innerHTML, /data-period="3M" aria-pressed="true"/)
  click({ study: 'sma50' })
  assert.match(main.innerHTML, /data-study="sma50" aria-pressed="true"/)
  click({ period: '1D' })
  assert.match(main.innerHTML, /Delayed quotes/)
  assert.equal(timers.size, 1)
  rows.scrollTop = 0
  location.hash = '#overview'
  window.onhashchange()
  assert.equal(timers.size, 0)
  assert.match(main.innerHTML, /data-watch-range="1W" aria-pressed="true"/)
  assert.equal(rows.scrollTop, 94)
  assert.match(main.innerHTML, /currently SPY/)
})

test('Stock links resolve only known listings and retain their own ticker after another dialog', async () => {
  const main = await run('stock-link')
  location.hash = '#stock/aapl'
  window.onhashchange()
  assert.match(main.innerHTML, /<h1>AAPL<\/h1>/)
  assert.equal(main.innerHTML.includes('data-practice="aapl"'), false)
  assert.match(main.innerHTML, /data-practice="AAPL"/)
  assert.match(main.innerHTML, /data-period="1M" aria-pressed="true"/)
  click({ stock: 'NVDA' })
  element('dialog').close()
  click({ period: '1W' })
  assert.match(main.innerHTML, /AAPL close in USD/)
  click({ action: 'stockChart' })
  assert.equal(location.hash, 'overview')
  location.hash = '#overview'
  window.onhashchange()
  assert.match(main.innerHTML, /currently AAPL/)
  for (const fragment of [
    '#admin',
    '#practice/another-user',
    '#stock/no-such-symbol',
    '#stock/constructor',
    '#stock/AAPL/extra',
    '#stock/%',
  ]) {
    location.hash = fragment
    window.onhashchange()
    assert.match(main.innerHTML, /Market overview/)
    assert.doesNotMatch(main.innerHTML, /class="stock-page"/)
  }
})

test('Explicit sorting works across ticker matches until a new search', async () => {
  await run('ticker-sort')
  screener()
  const search = (value) => element('#query').oninput({ target: { value } })
  search('GOOG')
  const ordered = () => tableRows().filter((t) => ['GOOG', 'GOOGL'].includes(t))
  assert.deepEqual(ordered(), ['GOOG', 'GOOGL'])
  assert.doesNotMatch(element('#table').innerHTML, /aria-sort=/)
  click({ sort: 'price' })
  assert.deepEqual(ordered(), ['GOOGL', 'GOOG'])
  assert.match(element('#table').innerHTML, /aria-sort="descending"/)
  click({ sort: 'price' })
  assert.deepEqual(ordered(), ['GOOG', 'GOOGL'])
  click({ sort: 'price' })
  search('GOOGL')
  search('GOOG')
  assert.deepEqual(ordered(), ['GOOG', 'GOOGL'])
})

test('Chart alert and 1D stock theme follow the displayed ticker', async () => {
  const main = await run('stock-theme')
  assert.match(main.innerHTML, /data-action="chartAlert"/)
  click({ action: 'chartAlert' })
  assert.match(element('dialog').innerHTML, /SPY/)
  click({ action: 'close' })
  location.hash = '#stock/MSI'
  window.onhashchange()
  click({ period: '1D' })
  element('[data-tradingview]').onclick()
  await new Promise(setImmediate)
  const host = element('[data-board="single"]')
  const first = host.frame
  click({ action: 'theme' })
  await new Promise(setImmediate)
  assert.notEqual(host.frame, first)
  assert.match(decodeURIComponent(host.frame.src), /NYSE:MSI/)
  assert.equal(
    JSON.parse(decodeURIComponent(host.frame.src.split('#')[1])).theme,
    document.documentElement.dataset.theme,
  )
  assert.equal(widgetTimers.size, 1)
  element('[data-tradingview]').onclick()
  click({ period: '1W' })
})

test('Unreadable saved history blocks trading until explicit recovery', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const ledgerName = 'sp8.practice-v1'
  let stored
  const writes = []
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => (key === ledgerName ? stored : null),
      setItem: (key) => writes.push(key),
    },
  })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
  for (const value of ['{broken', 'null']) {
    stored = value
    const main = await run('bad-account-' + value.length)
    location.hash = '#practice'
    window.onhashchange()
    assert.match(main.innerHTML, /Saved practice trades could not be read/)
    assert.match(main.innerHTML, /id="practice-backup"/)
    click({ practice: 'AAPL' })
    assert.match(element('dialog').innerHTML, /account could not be read/)
    assert.doesNotMatch(element('dialog').innerHTML, /id="order"/)
    click({ action: 'toPractice' })
    assert(!element('dialog').open)
    assert.match(main.innerHTML, /id="practice-backup"/)
  }
  assert(!writes.includes(ledgerName))
})

test('Corrections update an open quick quote, and manual check reports inside Quote status', async () => {
  const remoteMarket = read('market.json')
  await run('quick-revision', undefined, { remoteMarket })
  click({ intraday: 'MSI' })
  element('[data-tradingview]').onclick()
  await new Promise(setImmediate)
  const quote = remoteMarket.stocks.find((s) => s.ticker === 'MSI')
  quote.price = quote.prices[quote.prices.length - 1] = 123.45
  await window.pollFeeds()
  const host = element('[data-board="single"]')
  assert.match(host.dataset.fallback, /123\.45/)
  assert.equal(widgetTimers.size, 1)
  element('dialog').onclose()
  assert.equal(widgetTimers.size, 1)
  click({ action: 'close' })
  assert.equal(widgetTimers.size, 0)
  click({ action: 'quoteStatus' })
  click({ action: 'sync' })
  assert.match(element('#quote-result').textContent, /Checking closing prices/)
  await new Promise(setImmediate)
  assert.match(element('#quote-result').textContent, /No newer published closes/)
})

test('Downloads report a blocked browser action without changing account state', async (t) => {
  t.mock.method(URL, 'createObjectURL', () => {
    throw Error('blocked')
  })
  await run('blocked-files')
  click({ action: 'download' })
  assert.match(element('#toast').textContent, /journal.*download/i)
  click({ action: 'receipts' })
  assert.match(element('#toast').textContent, /practice.*download/i)
})

test('Failed startup and backtests support an in-page retry on the requested route', async () => {
  const main = await run('load-retry', undefined, {
    noInitial: true,
    noHistory: true,
    noPublished: true,
  })
  assert.match(main.innerHTML, /Market data unavailable/)
  location.hash = '#backtests'
  window.onhashchange()
  globalThis.fetch = async (url) =>
    url.startsWith('https:') || url === 'history.json' ? { ok: false } : Response.json(read(url))
  await element('#retry-data').onclick()
  assert.match(main.innerHTML, /Historical results unavailable/)
  globalThis.fetch = async (url) => Response.json(read(url))
  await element('#retry-history').onclick()
  assert.match(main.innerHTML, /data-cohort=/)
})

test('Watch edits preserve listings across feed gaps, tab updates and unavailable storage', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  let saved = ['NEWCO', 'AAPL', 'AAPL', 'ABSENT', ['MSI'], 'not-valid']
  let blocked = false
  let onStorage
  t.mock.method(window, 'addEventListener', (type, fn) => {
    if (type === 'storage') onStorage = fn
  })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => (key === 'sp8.watch' ? JSON.stringify(saved) : null),
      setItem(key, raw) {
        if (blocked) throw Error('quota')
        if (key === 'sp8.watch') saved = JSON.parse(raw)
      },
    },
  })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })

  const remoteMarket = read('market.json')
  remoteMarket.stocks.find((s) => s.ticker === 'SOFI').ticker = 'NEWCO'
  const main = await run('watch-publication', undefined, { remoteMarket })
  const visible = (node = element('.watch')) =>
    [...node.innerHTML.matchAll(/class="watch-row" href="#stock\/([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(visible(main), ['NEWCO', 'AAPL'])
  click({ star: 'MSI' })
  assert.deepEqual(saved, ['MSI', 'NEWCO', 'AAPL', 'ABSENT'])
  assert.deepEqual(visible(), ['MSI', 'NEWCO', 'AAPL'])

  // An edit in a second tab can reach storage before the notification arrives.
  saved.unshift('META')
  click({ star: 'AAPL' })
  assert.deepEqual(saved, ['META', 'MSI', 'NEWCO', 'ABSENT'])
  saved = ['NVDA', 'ABSENT']
  onStorage({ key: 'sp8.watch' })
  assert.deepEqual(visible(), ['NVDA'])

  blocked = true
  click({ star: 'AAPL' })
  click({ star: 'MSI' })
  assert.deepEqual(saved, ['NVDA', 'ABSENT'])
  assert.deepEqual(visible(), ['MSI', 'AAPL', 'NVDA'])
  assert.match(element('#toast').textContent, /session/)
})

test('Show on main chart clears the previous watchlist return position', async (t) => {
  const main = await run('chart-scroll')
  const scroll = t.mock.method(window, 'scrollTo')
  window.scrollY = 1450
  t.after(() => {
    delete window.scrollY
  })
  location.hash = '#stock/AAPL'
  window.onhashchange()
  click({ stock: 'MSI' })
  click({ action: 'onChart' })
  assert.equal(location.hash, 'overview')
  location.hash = '#overview'
  window.onhashchange()
  assert.match(main.innerHTML, /currently MSI/)
  assert.deepEqual(scroll.mock.calls.at(-1).arguments, [0, 0])
})

test('Without a provider key, holdings show the price date and revalue when a new close arrives', async (t) => {
  let now = Date.parse('2026-12-19T13:00:00Z')
  t.mock.method(Date, 'now', () => now)
  const ledgerName = 'sp8.practice-v1'
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const receipt = { ticker: 'SPY', side: 'buy', shares: 10, price: 678.5066, date: '2026-12-17' }
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => (key === ledgerName ? JSON.stringify([receipt]) : null),
    },
  })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
  const main = await run(
    'practice-published-closes',
    (feed) => {
      feed.stocks.find((s) => s.ticker === 'SPY').prices[252] = 740.23
    },
    { remoteMarket: read('market.json') },
  )
  location.hash = '#practice'
  window.onhashchange()
  const panel = element('#practice-values')
  assert.match(main.innerHTML, /\$10,613\.84/)
  assert.match(main.innerHTML, /Daily close · Dec 18/)
  assert.match(main.innerHTML, /Next market close · Dec 21 at 4:00 PM ET/)
  assert.match(main.innerHTML, /Check closes/)
  assert.match(main.innerHTML, /Close · Dec 18 · Yahoo Finance/)
  now = Date.parse('2026-12-21T21:05:00Z')
  await window.pollFeeds()
  assert.match(panel.innerHTML, /Waiting for the Dec 21 close/)
  assert.match(panel.innerHTML, /Saved close · Dec 18/)
  assert.match(panel.innerHTML, /\$10,613\.84/)
  const previous = globalThis.fetch
  let calls = 0
  globalThis.fetch = async (url, options) => {
    calls++
    const res = await previous(url, options)
    if (!url.endsWith('/data.json')) return res
    const d = await res.json()
    d.asof = d.paper.asof = d.dates[252] = '2026-12-21'
    d.stocks.find((s) => s.ticker === 'SPY').prices[252] = 741.23
    return Response.json(d)
  }
  click({ action: 'sync' })
  assert.match(panel.innerHTML, /Checking published closes/)
  click({ action: 'sync' })
  await new Promise(setImmediate)
  assert.equal(calls, 2)
  assert.match(main.innerHTML, /\$10,623\.84/)
  assert.match(main.innerHTML, /\+\$623\.84/)
  assert.match(panel.innerHTML, /Next market close · Dec 22 at 4:00 PM ET/)
  assert.match(panel.innerHTML, /Last check/)
  click({ mark: 'SPY' })
  element('#mark-price').value = '750'
  element('#mark-form').onsubmit({ preventDefault() {} })
  assert.match(main.innerHTML, /Manual price/)
  assert.match(main.innerHTML, /Clear manual price/)
  assert.doesNotMatch(main.innerHTML, /Next market close/)
  assert.match(main.innerHTML, /\$10,711\.54/)
  click({ mark: 'SPY' })
  element('#clear-mark').onclick()
  assert.match(main.innerHTML, /\$10,623\.84/)
  assert.doesNotMatch(main.innerHTML, /Manual prices override/)
})

test('A missing bundled model recovers from the recorded published model without a manual retry', async () => {
  const main = await run('recover-bundle', undefined, { noInitial: true })
  assert.match(main.innerHTML, /\$999\.93/)
  assert.doesNotMatch(main.innerHTML, /Market data unavailable/)
  const preview = await run(
    'reject-preview',
    (d) => {
      d.paper.recorded = false
    },
    { noInitial: true },
  )
  assert.match(preview.innerHTML, /Market data unavailable/)
})

test('Failed startup retries automatically and resumes normal polling', async () => {
  const main = await run('auto-start', undefined, { noInitial: true, noPublished: true })
  assert.match(main.innerHTML, /Market data unavailable/)
  const old = window.pollFeeds
  globalThis.fetch = async (url) => Response.json(read(url.split('/').at(-1)))
  await old()
  assert.doesNotMatch(main.innerHTML, /Market data unavailable/)
  assert.match(main.innerHTML, /SPY/)
  assert.notEqual(window.pollFeeds, old)
})

test('A reload during an outage retains corrected closes with a saved label', async (t) => {
  const saved = new Map()
  window.caches = {
    open: async () => ({
      put: async (k, v) => saved.set(k, await v.text()),
      match: async (k) => (saved.has(k) ? new Response(saved.get(k)) : undefined),
    }),
  }
  t.after(() => delete window.caches)
  await run('save-correction', undefined, { remoteMarket: read('market.json') })
  assert.equal(saved.size, 2)
  const main = await run('outage', undefined, { noPublished: true })
  assert.match(main.innerHTML, /\$999\.93/)
  assert.match(element('.daily-health').innerHTML, /Last available/)
  click({ action: 'method' })
  assert.match(element('dialog').innerHTML, /Saved copy · Forecasts/)
  assert.doesNotMatch(element('dialog').innerHTML, /Published ·/)
  saved.set('https://stockpulse.test/data.json', 'invalid')
  const broken = await run('corrupt-cache', undefined, { noPublished: true })
  assert.doesNotMatch(broken.innerHTML, /\$999\.93|Market data unavailable/)
  assert.match(broken.innerHTML, /SPY/)
})

test('Dismissing, replacing or leaving a quote dialog clears even an unsubmitted key', async () => {
  await run('dismiss-key')
  const dialog = element('dialog')
  const key = element('#feed-key')
  for (const dismiss of [
    () => dialog.close(),
    () => click({ action: 'connectQuotes' }),
    () => browserEvents.dispatchEvent(new Event('pagehide')),
  ]) {
    click({ action: 'connectQuotes' })
    assert.match(dialog.innerHTML, /separate, limited key/)
    key.value = 'unsent-local-test-value'
    dismiss()
    assert.equal(key.value, '')
    assert.doesNotMatch(dialog.innerHTML, /unsent-local-test-value/)
  }
})

test('A stock preview offers a direct link to its permanent page, including from search', async () => {
  const main = await run('detail-route')
  click({ action: 'search' })
  click({ stock: 'AAPL' })
  const dialog = element('dialog')
  assert.match(dialog.innerHTML, /href="#stock\/AAPL"[^>]*>Open stock page/)
  location.hash = '#stock/AAPL'
  window.onhashchange()
  assert.equal(dialog.open, false)
  assert.match(main.innerHTML, /AAPL market snapshot/)
  click({ stock: 'AAPL' })
  assert.doesNotMatch(dialog.innerHTML, /href="#stock\/AAPL"/)
})

test('Screener jumps to the last page and resets when filtering without losing the sort', async () => {
  await run('screen-jump')
  screener()
  const box = element('#table')
  box.scrollIntoView = () => {}
  click({ sort: 'ticker' })
  const size = read('market.json').stocks.length
  const end = Math.ceil(size / 25)
  const select = element('#stock-page-number')
  assert.match(box.innerHTML, /aria-label="Screener page"/)
  select.value = String(end)
  select.onchange()
  assert.equal(tableRows().length, size % 25 || 25)
  assert.match(box.innerHTML, new RegExp('of ' + size + ' stocks'))
  assert.match(box.innerHTML, /aria-sort="ascending"/)
  const before = box.innerHTML
  select.value = '-1'
  select.onchange()
  assert.equal(box.innerHTML, before)
  element('#query').oninput({ target: { value: 'AAPL' } })
  assert.equal(tableRows()[0], 'AAPL')
  assert.doesNotMatch(box.innerHTML, /stock-page-number/)
  assert.match(box.innerHTML, /role="status">1 stock<\/span>/)
})

test('Journal filters by issuer and status, pages repeated decisions, and separates marks from exits', async () => {
  const main = await run('journal-search', (feed) => {
    const base = feed.paper.signals[0]
    feed.paper.signals = Array.from({ length: 28 }, (_, i) => ({
      ...base,
      ticker: i < 26 ? 'AAPL' : 'NVDA',
      status: i === 27 ? 'pending' : i === 26 ? 'closed' : 'open',
      entryPrice: i === 27 ? null : 121.25,
      mark: i === 27 ? null : 125.5,
      pnl: i === 27 ? null : 4,
      net: i === 27 ? null : 0.033,
    }))
  })
  location.hash = '#portfolio'
  window.onhashchange()
  assert.match(main.innerHTML, /Search signal journal/)
  const table = element('#journal-table')
  const tickers = () =>
    Array.from(table.innerHTML.matchAll(/<tr data-stock="([^"]+)"/g), (m) => m[1])
  assert.equal(tickers().length, 25)
  assert.match(table.innerHTML, /1–25 of 28 signals/)
  assert.match(table.innerHTML, /\$121\.25/)
  assert.match(table.innerHTML, /\$125\.50/)
  assert.match(table.innerHTML, /\+3\.30%/)
  table.scrollIntoView = () => {}
  click({ journalPage: '2' })
  assert.deepEqual(tickers(), ['AAPL', 'NVDA', 'NVDA'])
  const search = element('#journal-search')
  search.value = 'Nvidia'
  search.oninput()
  assert.deepEqual(tickers(), ['NVDA', 'NVDA'])
  click({ filter: 'Closed' })
  assert.deepEqual(tickers(), ['NVDA'])
  assert.match(table.innerHTML, /role="status">1 signal<\/span>/)
  assert.match(table.innerHTML, /Exit/)
  click({ filter: 'Open' })
  assert.match(table.innerHTML, /No matching signals/)
  search.value = 'Apple'
  search.oninput()
  assert.match(table.innerHTML, /1–25 of 26 signals/)
  assert.match(table.innerHTML, /Mark/)
  assert.equal(tickers().length, 25)
})

test('A fee choice compares dollar outcomes without changing the baseline chart', async () => {
  await run('fees-cash')
  location.hash = '#backtests'
  window.onhashchange()
  const filter = element('#cost-filter')
  const result = element('#fee-outcome')
  const price = (value) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
  for (const cohort of ['expanded', 'original']) {
    click({ cohort })
    filter.onchange({ target: { value: '20' } })
    const h = read('history.json')[cohort]
    const row = h.costs.find((k) => k.bps === 20)
    const visible = visibleText(result.innerHTML)
    assert(visible.includes(price(10000 * (1 + row.v6.total_return))))
    assert(visible.includes(price(10000 * (1 + row.spy))))
    if (cohort === 'expanded') {
      assert.match(visible, /StockPulse \$11,342\.90 SPY \$12,191\.29 Gap vs\. SPY -\$848\.39/)
    }
    assert.equal(result.hidden, false)
    filter.onchange({ target: { value: 'all' } })
    assert.equal(result.hidden, true)
  }
})

test('Watchlist comparison uses a dated window, a fixed SPY and only confirmed ticker links', async () => {
  const main = await run('compare-watch')
  assert.match(main.innerHTML, /data-action="compareWatch"/)
  click({ action: 'compareWatch' })
  assert.equal(location.hash, '#compare/1W/AAPL,NVDA,TSLA,META,GOOGL')
  window.onhashchange()
  assert.match(main.innerHTML, /Compare stocks/)
  assert.match(main.innerHTML, /Worst drawdown/)
  assert.match(main.innerHTML, /#stock\/SPY/)
  assert.match(main.innerHTML, /data-action="addComparison" disabled/)
  location.hash = '#compare/1M/AAPL,UNKNOWN'
  window.onhashchange()
  assert.match(main.innerHTML, /#stock\/AAPL/)
  assert.match(main.innerHTML, /UNKNOWN is unavailable/)
  assert.doesNotMatch(main.innerHTML, /#stock\/UNKNOWN/)
  click({ action: 'addComparison' })
  assert.doesNotMatch(element('.results').innerHTML, /data-add-compare="(?:AAPL|SPY)"/)
  assert.match(element('.results').innerHTML, /data-add-compare="NVDA"/)
  location.hash = '#compare/1M/AAPL,<b>bad'
  window.onhashchange()
  assert.doesNotMatch(main.innerHTML, /<b>bad/)
  assert.match(main.innerHTML, /Market overview/)
})

test('Screener multi-select survives filters, caps at five and excludes SPY', async () => {
  await run('compare-screen')
  screener()
  click({ action: 'selectComparison' })
  const tray = () => element('#compare-tray').innerHTML
  for (const ticker of ['NVDA', 'AAPL', 'AMD', 'TSLA', 'META', 'AMZN', 'SPY']) {
    element('#query').oninput({ target: { value: ticker } })
    click({ compareToggle: ticker })
  }
  assert.match(tray(), /#compare\/1W\/NVDA,AAPL,AMD,TSLA,META"/)
  assert.doesNotMatch(tray(), /AMZN|SPY,/)
  click({ compareToggle: 'NVDA' })
  assert.match(tray(), /#compare\/1W\/AAPL,AMD,TSLA,META"/)
  click({ action: 'clearComparison' })
  assert.doesNotMatch(tray(), /#compare\//)
})

test('Editing a shared chart keeps the window, updates the link and handles empty selections', async () => {
  const main = await run('edit-comparison')
  const previousHistory = window.history
  window.history = {
    replaceState(_state, _title, hash) {
      location.hash = hash
    },
  }
  try {
    location.hash = '#compare/1W/AMD,NVDA'
    window.onhashchange()
    click({ comparePeriod: '1Y' })
    assert.equal(location.hash, '#compare/1Y/AMD,NVDA')
    click({ compareRemove: 'AMD' })
    click({ action: 'addComparison' })
    element('#find').value = 'AAPL'
    element('#find').oninput()
    assert.match(element('.results').innerHTML, /data-add-compare="AAPL".*compare-match">1Y/)
    click({ addCompare: 'AAPL' })
    assert.equal(element('dialog').open, false)
    assert.equal(location.hash, '#compare/1Y/NVDA,AAPL')
    click({ compareRemove: 'AAPL' })
    click({ compareRemove: 'NVDA' })
    assert.equal(location.hash, '#compare/1Y')
    assert.match(main.innerHTML, /Use watchlist/)
    assert.doesNotMatch(main.innerHTML, /cmp-chart/)
    click({ action: 'compareWatch' })
    assert.equal(location.hash, '#compare/1Y/AAPL,NVDA,TSLA,META,GOOGL')
  } finally {
    window.history = previousHistory
  }
})
