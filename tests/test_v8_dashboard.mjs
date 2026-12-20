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
      classList: { toggle() {} },
      replaceChildren(node) {
        this.child = node
      },
      querySelector: element,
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
  createElement: () => ({}),
  visibilityState: 'visible',
  removeEventListener(type, fn) {
    if (handlers.get(type) === fn) handlers.delete(type)
  },
  addEventListener(type, fn) {
    handlers.set(type, fn)
  },
}
const timers = new Set()
globalThis.window = {
  scrollTo() {},
  addEventListener() {},
  removeEventListener() {},
  navigator: { onLine: true },
  setTimeout(fn, delay) {
    if (delay === 300000) {
      this.pollFeeds = fn
      return fn
    }
    timers.add(fn)
    return fn
  },
  clearTimeout(fn) {
    timers.delete(fn)
  },
}
globalThis.location = { hash: '#overview' }

async function run(id, edit = () => {}, { remoteMarket, noMarket = false } = {}) {
  timers.clear()
  nodes.clear()
  handlers.clear()
  location.hash = '#overview'
  const revision = read('data.json')
  revision.stocks.find((s) => s.ticker === 'SPY').prices[252] = 999.93
  edit(revision)
  globalThis.fetch = async (url) => {
    const published = url.startsWith('https:')
    if (url.endsWith('market.json')) {
      if (noMarket || (published && !remoteMarket)) return { ok: false }
      return { ok: true, json: () => (published ? remoteMarket : read(url)) }
    }
    return { ok: true, json: () => (published ? revision : read(url)) }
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

test('An unverified short-history listing retains its close and a 1D fallback in details', async () => {
  await run('unverified')
  const dlg = element('dialog')
  click({ stock: 'IDXG' })
  assert.match(dlg.innerHTML, /data-period="Close" aria-pressed="true"/)
  assert.doesNotMatch(dlg.innerHTML, /data-period="1W"/)
  click({ period: '1D' })
  await new Promise(setImmediate)
  assert.match(dlg.innerHTML, /data-board="single"/)
  assert.equal(timers.size, 1)
  const message = element('[data-board="single"]').child.textContent
  assert.match(message, /No verified intraday listing/)
  assert.match(message, /IDXG .* close · \$/)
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
    assert.match(element('[data-board="single"]').child.textContent, /offline.*NVDA .* close/s)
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
