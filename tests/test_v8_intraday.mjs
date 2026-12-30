import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { dayWidget } from '../v8/public/widget.js'
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
}
const {
  dayChart,
  holdingsBoard,
  mountIntraday,
  intradayPage,
  intradayQuote,
  resolveVenue,
  stageText,
  watchPage,
} = await import('../v8/public/intraday.js')

test('Both one-day views use the interactive chart with a New York time axis and visible price legend', () => {
  for (const html of [dayChart(), intradayQuote('SPY')]) {
    assert.match(html, /data-board="single"/)
    assert.match(html, /price and time \(ET\)/)
    assert.match(html, /Touch and hold/)
  }
  for (const symbol of ['AMEX:SPY', 'NYSE:BRK.B', 'NASDAQ:AAPL']) {
    const { kind, settings } = dayWidget(symbol)
    assert.equal(kind, 'advanced-chart')
    assert.equal(settings.symbol, symbol)
    assert.equal(settings.range, '1D')
    assert.equal(settings.timezone, 'America/New_York')
    assert.equal(settings.interval, '1')
    assert.equal(settings.hide_legend, undefined)
    assert.equal(settings.allow_symbol_change, false)
  }
})

test('Resolve exchange-qualified symbols and preserve listed share classes', () => {
  const venues = JSON.parse(readFileSync(new URL('../v8/public/venues.json', import.meta.url)))
  assert.equal(resolveVenue('SPY', venues), 'AMEX:SPY')
  assert.equal(resolveVenue('AAPL', venues), 'NASDAQ:AAPL')
  assert.equal(resolveVenue('BRK-B', venues), 'NYSE:BRK.B')
  for (const [ticker, symbol] of Object.entries(venues)) {
    assert.equal(resolveVenue(ticker, venues), symbol, ticker)
  }
})

test('Reject unknown venues, malformed mappings, and substitutions for a different instrument', () => {
  for (const bad of [
    'OTC:AAPL',
    'NYSE:AAPL:NVDA',
    'NASDAQ:TSLA',
    'AAPL',
    'NYSE:AAPL?query',
    null,
    1,
    {},
  ]) {
    assert.equal(resolveVenue('AAPL', { AAPL: bad }), null)
  }
  for (const ticker of ['aapl', 'SPY ', '<svg>', 'BRK.B', 'NYSE:X', '__proto__', null, 32]) {
    assert.equal(resolveVenue(ticker, { [ticker]: 'NYSE:' + ticker }), null)
  }
  assert.equal(resolveVenue('AAPL', {}), null)
  assert.equal(resolveVenue('AAPL', null), null)
})

test('Filter unknown tickers before paging while retaining watchlist order and counting each omission once', () => {
  const known = Array.from({ length: 17 }, (_, i) => 'T' + i)
  const venues = Object.fromEntries(known.map((k) => [k, 'NYSE:' + k]))
  const list = [
    'UNKNOWN',
    ...known.slice(0, 6),
    'T0',
    'UNKNOWN',
    'MISSING',
    ...known.slice(6),
    'T16',
  ]
  const first = watchPage(list, venues)
  const second = watchPage(list, venues, 1)
  const third = watchPage(list, venues, 2)
  assert.deepEqual(
    [first, second, third].map((page) => [
      page.page,
      page.count,
      page.missing,
      page.symbols.length,
    ]),
    [
      [0, 3, 2, 8],
      [1, 3, 2, 8],
      [2, 3, 2, 1],
    ],
  )
  assert.deepEqual(
    [first, second, third].flatMap((p) => p.symbols),
    known.map((t) => venues[t]),
  )
  assert.deepEqual(watchPage(list, venues, -1), first)
  assert.deepEqual(watchPage(list, venues, 4), third)
  assert.deepEqual(watchPage(known.slice(0, 16), venues, 2), { ...second, count: 2, missing: 0 })
})

test('Empty and unsupported watchlists do not acquire default quotes', () => {
  for (const delayed of [false, true])
    assert.match(intradayPage(true, delayed, {}, []), /Star a stock in search/)
  const empty = { symbols: [], page: 0, count: 1, missing: 0 }
  assert.deepEqual(watchPage([], {}, 3), empty)
  assert.deepEqual(watchPage(['AAPL', 'AAPL', 'SPY'], null), { ...empty, missing: 2 })
})

test('Show Eastern request times across DST and expose a distinct status while paused, closed or offline', () => {
  const base = {
    market: { open: true },
    online: true,
    visible: true,
    last: Date.parse('2026-12-18T15:01:02Z'),
  }
  assert.deepEqual(stageText(base), {
    state: 'US market open',
    active: true,
    stamp: 'Requested 10:01:02 AM ET',
  })
  assert.equal(
    stageText({ ...base, last: Date.parse('2027-07-01T14:01:02Z') }).stamp,
    'Requested 10:01:02 AM ET',
  )
  for (const [changes, state] of [
    [{ online: false }, 'Offline'],
    [{ visible: false }, 'Paused'],
    [{ market: null }, 'Calendar unavailable'],
    [{ market: { open: false } }, 'US market closed'],
  ]) {
    const result = stageText({ ...base, ...changes })
    assert.equal(result.state, state)
    assert.equal(result.active, false)
    assert.equal(result.stamp, stageText(base).stamp)
  }
  assert.equal(stageText({ ...base, last: null, online: false }).stamp, 'Waiting for connection')
})

test('Both intraday views identify delayed quotes, include refresh controls and keep the daily close accessible', () => {
  for (const useWatch of [false, true]) {
    const html = intradayPage(useWatch)
    assert(html.includes('data-prices="watch" aria-pressed="' + useWatch + '"'))
    assert(html.includes('data-prices="leaders" aria-pressed="' + !useWatch + '"'))
    assert.match(html, /Top gainers/)
    assert.match(html, /Top losers/)
    assert.match(html, /#overview/)
  }
  const detail = intradayQuote('BRK-B')
  assert.match(detail, /BRK-B/)
  assert.match(detail, /data-action="closePrice"/)
  for (const html of [detail, intradayPage(true)]) {
    assert.match(html, /Delayed quotes/i)
    assert.match(html, /data-reload/)
    assert.match(html, /data-action="search"/)
    assert.match(html, /TradingView/)
  }
})

test('Intraday practice controls stay outside of the third-party chart', () => {
  const detail = intradayQuote('BRK-B')
  for (const side of ['buy', 'sell']) {
    assert.match(detail, new RegExp('data-practice="BRK-B" data-side="' + side + '"'))
  }
  assert.match(detail, /data-mark="BRK-B"/)
  assert.match(detail, /Practice only/)
  assert.throws(() => intradayQuote('A"'), TypeError)
  assert.match(intradayPage(false), /data-action="newTrade"/)
  assert.match(intradayPage(false), /href="#practice"/)
  assert.match(holdingsBoard(), /They do not set your practice prices or P&amp;L/)
  assert.doesNotMatch(holdingsBoard(), /gainers|losers|leaders/)
})

function boardFixture(t) {
  const el = () => ({
    dataset: {},
    classList: { toggle() {} },
    style: { setProperty() {} },
    setAttribute(k, v) {
      this[k] = v
    },
    removeAttribute(k) {
      delete this[k]
    },
    append(frame) {
      this.frame = frame
    },
    querySelector() {
      return null
    },
    remove() {
      this.removed = true
    },
    replaceChildren(frame) {
      this.frame = frame
    },
  })
  const elements = {}
  const querySelector = (s) => (elements[s] ??= el())
  const root = { querySelector, isConnected: true }
  const listeners = { addEventListener() {}, removeEventListener() {} }
  const previous = { document: globalThis.document, window: globalThis.window }
  t.after(() => Object.assign(globalThis, previous))
  globalThis.document = {
    ...listeners,
    createElement: el,
    visibilityState: 'visible',
    documentElement: el(),
  }
  let clockTick,
    now = Date.parse('2026-12-28T15:12:00Z')
  t.mock.method(Date, 'now', () => now)
  const events = new EventTarget()
  t.after(() => events.dispatchEvent(new Event('pagehide')))
  globalThis.window = {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    navigator: { onLine: true },
    location: new URL('https://stockpulse.test/'),
    setTimeout(fn, delay) {
      if (delay !== 12000) clockTick = fn
      return 1
    },
    clearTimeout() {},
  }
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ AAPL: 'NASDAQ:AAPL', 'BRK-B': 'NYSE:BRK.B' }),
  )
  return {
    root,
    querySelector,
    elements,
    tick() {
      now += 60000
      clockTick()
    },
  }
}

test('Only the holding tickers reach the sandboxed board. Trading links follow the original symbol.', async (t) => {
  const { root, querySelector, elements, tick } = boardFixture(t)
  let cleanup = mountIntraday(root, {
    holdings: ['AAPL', 'AAPL', 'BRK-B'],
    watch: ['SPY'],
    useWatch: true,
  })
  querySelector('[data-tradingview]').onclick()
  await new Promise(setImmediate)
  const { frame } = querySelector('[data-board="prices"]')
  tick()
  await new Promise(setImmediate)
  assert.equal(querySelector('[data-board="prices"]').frame, frame)
  querySelector('[data-reload]').onclick()
  await new Promise(setImmediate)
  assert.notEqual(querySelector('[data-board="prices"]').frame, frame)
  assert.match(frame.sandbox, /allow-scripts/)
  assert.doesNotMatch(frame.sandbox, /allow-top-navigation/)
  assert(frame.removed)
  const url = new URL(frame.src)
  assert.equal(url.origin, 'https://www.tradingview-widget.com')
  assert.equal(url.pathname, '/embed-widget/market-quotes/')
  const conf = JSON.parse(decodeURIComponent(url.hash.slice(1)))
  assert.deepEqual(conf.symbolsGroups, [
    { name: 'Stocks', symbols: [{ name: 'NASDAQ:AAPL' }, { name: 'NYSE:BRK.B' }] },
  ])
  assert(!Object.keys(elements).some((k) => k.includes('gainers') || k.includes('losers')))
  cleanup()
  assert.equal(querySelector('[data-reload]').onclick, null)
  cleanup = mountIntraday(root, {
    watch: ['BRK-B'],
    useWatch: true,
    closes: { 'BRK-B': { price: 525.19, day: -0.0123, asof: '2026-12-22' } },
  })
  await new Promise(setImmediate)
  const html = querySelector('.quote-shortcuts').innerHTML
  assert.match(html, /data-stock="BRK-B"/)
  assert.match(html, /data-practice="BRK-B"/)
  assert.doesNotMatch(html, /AAPL/)
  assert.match(html, /Dec 22 close/)
  assert.match(html, /\$525\.19/)
  assert.match(html, /-1\.23%/)
  cleanup()
  cleanup = mountIntraday(root, { ticker: 'BRK-B' })
  querySelector('[data-tradingview]').onclick()
  await new Promise(setImmediate)
  assert.equal(
    querySelector('[data-chart-external]').href,
    'https://www.tradingview.com/chart/?symbol=NYSE%3ABRK.B',
  )
  assert.match(intradayQuote('BRK-B', { price: 525.19, asof: '2026-12-22' }), /Dec 22, 2026 close/)
  cleanup()
  cleanup = mountIntraday(root, { holdings: [] })
  await new Promise(setImmediate)
  assert.match(querySelector('[data-board="prices"]').frame.textContent, /Open a practice position/)
  cleanup()
})

test('Unverified listings retain local chart and buy controls without reaching the delayed table', async (t) => {
  const { root, querySelector } = boardFixture(t)
  const watch = ['AAPL', 'IDXG']
  const closes = Object.fromEntries(watch.map((t) => [t, { price: 25, asof: '2026-12-24' }]))
  assert.match(intradayPage(true, true, closes, watch), /data-practice="IDXG"/)
  const stop = mountIntraday(root, { watch, useWatch: true, closes })
  querySelector('[data-tradingview]').onclick()
  await new Promise(setImmediate)
  const controls = querySelector('.quote-shortcuts').innerHTML
  assert.match(controls, /data-stock="IDXG"/)
  assert.match(controls, /data-practice="IDXG"/)
  assert.match(controls, /data-stock="AAPL"/)
  const request = decodeURIComponent(querySelector('[data-board="prices"]').frame.src)
  assert.match(request, /NASDAQ:AAPL/)
  assert.doesNotMatch(request, /IDXG/)
  assert.match(querySelector('.quote-pages').innerHTML, /1 without verified/)
  stop()
})

test('Refresh retries a failed or malformed venue directory and restores the exact requested chart', async (t) => {
  const { root, querySelector } = boardFixture(t)
  const { mountIntraday } = await import('../v8/public/intraday.js?retry-directory')
  let calls = 0
  globalThis.fetch.mock.mockImplementation(async () => {
    calls++
    if (calls === 1) return new Response(null, { status: 503 })
    if (calls === 2) return Response.json({ error: 'Please try again' })
    return Response.json({ MSI: 'NYSE:MSI' })
  })
  const stop = mountIntraday(root, { ticker: 'MSI', fallback: 'MSI · Dec 24 close · $568.70' })
  querySelector('[data-tradingview]').onclick()
  const host = querySelector('[data-board="single"]')
  for (let attempt = 0; attempt < 2; attempt++) {
    await new Promise(setImmediate)
    assert.match(host.frame.textContent, /Refresh to retry/)
    assert.match(host.frame.textContent, /Dec 24 close/)
    querySelector('[data-reload]').onclick()
  }
  await new Promise(setImmediate)
  assert.equal(calls, 3)
  assert.match(decodeURIComponent(host.frame.src), /NYSE:MSI/)
  assert.match(querySelector('[data-chart-external]').href, /NYSE%3AMSI/)
  stop()
})

test('Paging changes only the current prices and keeps keyboard focus on a usable direction', async (t) => {
  const { root, querySelector } = boardFixture(t)
  const watch = ['AAPL', ...Array.from({ length: 7 }, (_, i) => 'T' + i), 'BRK-B']
  const closes = Object.fromEntries(watch.map((t) => [t, { price: 25, asof: '2026-12-24' }]))
  const stop = mountIntraday(root, { watch, useWatch: true, closes })
  querySelector('[data-tradingview]').onclick()
  await new Promise(setImmediate)
  const pager = querySelector('.quote-pages')
  const controls = querySelector('.quote-shortcuts')
  const list = querySelector('[data-board="prices"]')
  const board = querySelector('[data-board="gainers"]')
  const rankings = board.frame
  const first = list.frame
  let focus
  pager.querySelector = (selector) => ({
    focus() {
      focus = selector
    },
  })
  const step = async (step) => {
    pager.onclick({ target: { closest: () => ({ dataset: { step } }) }, detail: 0 })
    await new Promise(setImmediate)
  }
  assert.match(pager.innerHTML, /1 \/ 2/)
  assert.doesNotMatch(controls.innerHTML, /BRK-B/)
  await step('1')
  assert.match(controls.innerHTML, /data-stock="BRK-B"/)
  assert.doesNotMatch(controls.innerHTML, /AAPL/)
  assert.match(decodeURIComponent(list.frame.src), /NYSE:BRK.B/)
  assert(first.removed)
  assert.equal(board.frame, rankings)
  assert.match(focus, /data-step="-1"/)
  await step('-1')
  assert.match(controls.innerHTML, /data-stock="AAPL"/)
  assert.match(focus, /data-step="1"/)
  assert.equal(board.frame, rankings)
  stop()
  assert.equal(pager.onclick, null)
  assert(rankings.removed)
})

test('Closed-session controls work without a widget or venue request and restrict the watchlist to known stocks', () => {
  const closes = {
    AAPL: { price: 345.67, day: 0.012, asof: '2026-12-24' },
    TSLA: { price: 240, asof: '2026-12-24' },
  }
  const html = intradayPage(true, false, closes, ['AAPL', 'OTHER'])
  assert.match(html, /data-tables="daily" aria-pressed="true"/)
  assert.match(html, /data-practice="AAPL"/)
  assert.match(html, /Dec 24 close/)
  assert.match(html, /Last session movers/)
  assert.doesNotMatch(html, /data-board|TSLA|OTHER/)
  assert.match(intradayPage(false, false, closes), /data-stock="TSLA"/)
  assert.match(intradayPage(true, false, closes, []), /Star a stock/)
  assert.match(intradayQuote('AAPL', closes.AAPL, true), /data-minutes="AAPL"/)
})

test('Every delayed display asks before sharing its scope and links to the policy', () => {
  for (const [scope, html, data] of [
    ['chart', dayChart(), /chart/i],
    ['chart', intradayQuote('AAPL'), /chart/i],
    ['leaders', intradayPage(false), /US leaders/i],
    ['watchlist', intradayPage(true), /watchlist/i],
    ['holdings', holdingsBoard(), /holdings/i],
  ]) {
    assert.match(html, new RegExp('data-tradingview="' + scope + '"'))
    assert.match(html, /Enable TradingView/)
    assert.match(html, /IP address/)
    assert.match(html, /tickers?/)
    assert.match(html, /privacy\.html#tradingview" target="_blank" rel="noopener noreferrer"/)
    assert.match(html, data)
    assert.doesNotMatch(html, /<iframe/)
  }
})

test('Opening, refreshing or returning to any board does not opt in. Grants are scoped and end on pagehide.', async (t) => {
  const { root, querySelector, tick } = boardFixture(t)
  const chart = { ticker: 'AAPL', fallback: 'AAPL close' }
  const closes = { AAPL: { price: 100, asof: '2026-12-24' } }
  const consent = () => querySelector('[data-tradingview]')
  const table = querySelector('[data-board="prices"]')
  for (const options of [
    chart,
    { closes },
    { closes, useWatch: true, watch: ['AAPL'] },
    { holdings: ['AAPL'] },
  ]) {
    const stop = mountIntraday(root, options)
    assert.equal(consent()['aria-pressed'], 'false')
    querySelector('[data-reload]').onclick()
    tick()
    await new Promise(setImmediate)
    assert.equal(table.frame?.src, undefined)
    assert.equal(querySelector('[data-board="gainers"]').frame?.src, undefined)
    assert.equal(querySelector('[data-board="single"]').frame?.src, undefined)
    assert.equal(globalThis.fetch.mock.callCount(), 0)
    if (options.useWatch)
      assert.match(querySelector('.quote-shortcuts').innerHTML, /data-practice="AAPL"/)
    stop()
    assert.equal(consent().onclick, null)
  }
  let stop = mountIntraday(root, chart)
  consent().onclick()
  await new Promise(setImmediate)
  assert.equal(consent()['aria-pressed'], 'true')
  assert.match(querySelector('[data-board="single"]').frame.src, /advanced-chart/)
  stop()
  for (const options of [
    { closes },
    { closes, useWatch: true, watch: ['AAPL'] },
    { holdings: ['AAPL'] },
  ]) {
    stop = mountIntraday(root, options)
    assert.equal(consent()['aria-pressed'], 'false')
    consent().onclick()
    await new Promise(setImmediate)
    assert.match(table.frame.src, /market-quotes/)
    stop()
  }
  stop = mountIntraday(root, chart)
  assert.equal(consent()['aria-pressed'], 'true')
  await new Promise(setImmediate)
  const frame = querySelector('[data-board="single"]').frame
  window.dispatchEvent(new Event('pagehide'))
  assert(frame.removed)
  assert.equal(consent()['aria-pressed'], 'false')
  assert.match(querySelector('[data-board="single"]').frame.textContent, /AAPL close/)
  stop()
  stop = mountIntraday(root, { holdings: ['AAPL'] })
  assert.equal(consent()['aria-pressed'], 'false')
  stop()
})

test('Revoking from a dialog also stops the open dashboard chart', async (t) => {
  const { root, querySelector } = boardFixture(t)
  const modal = { isConnected: true, querySelector: (s) => querySelector('dialog ' + s) }
  const stopHero = mountIntraday(root, { ticker: 'AAPL' })
  const stopModal = mountIntraday(modal, { ticker: 'BRK-B' })
  querySelector('[data-tradingview]').onclick()
  await new Promise(setImmediate)
  const frames = [root, modal].map((view) => view.querySelector('[data-board="single"]').frame)
  assert(frames.every((frame) => frame.src && !frame.removed))
  modal.querySelector('[data-tradingview]').onclick()
  assert(frames.every((frame) => frame.removed))
  assert.equal(querySelector('[data-tradingview]')['aria-pressed'], 'false')
  assert.equal(querySelector('[data-chart-external]').href, undefined)
  stopHero()
  stopModal()
})

test('Turning off TradingView cancels all active frames and ignores an unfinished directory lookup', async (t) => {
  const { root, querySelector, tick } = boardFixture(t)
  const { mountIntraday } = await import('../v8/public/intraday.js?late-directory')
  let release
  globalThis.fetch.mock.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  const stop = mountIntraday(root, { closes: { AAPL: { price: 200, asof: '2026-12-24' } } })
  const consent = querySelector('[data-tradingview]')
  consent.onclick()
  const ranks = ['gainers', 'losers'].map(
    (side) => querySelector('[data-board="' + side + '"]').frame,
  )
  assert(ranks.every((frame) => frame.src && !frame.removed))
  consent.onclick()
  assert(ranks.every((frame) => frame.removed))
  release(Response.json({ AAPL: 'NASDAQ:AAPL' }))
  await new Promise(setImmediate)
  tick()
  await new Promise(setImmediate)
  assert.equal(querySelector('[data-board="prices"]').frame?.src, undefined)
  assert.equal(consent['aria-pressed'], 'false')
  stop()
})
