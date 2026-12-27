import test from 'node:test'
import assert from 'node:assert/strict'
import { createFeed } from '../v8/public/practice-feed.js'
globalThis.ResizeObserver = class {}
const { createMonitor, schedule, reading, trace } = await import('../v8/public/monitor.js')
const stock = { ticker: 'AAPL', price: 101, day: 0.01, asof: '2026-12-22' }
const at = Date.parse('2026-12-23T15:00:00Z')

test('Session banner uses actual US hours, holidays, early closes and the New York day', () => {
  assert.equal(schedule(at).when, 'Closes 4:00 PM ET')
  assert.equal(schedule(Date.parse('2026-12-24T17:59Z')).when, 'Closes 1:00 PM ET')
  for (const date of ['2026-12-24T18:00Z', '2026-12-25T15:00Z', '2026-12-27T10:00Z'])
    assert.deepEqual(schedule(Date.parse(date)), {
      label: 'US market closed',
      when: 'Opens Dec 28 · 9:30 AM ET',
    })
  assert.equal(schedule(Date.parse('2027-03-15T13:30Z')).label, 'US market open')
  assert.equal(schedule(Date.parse('2029-07-03T16:30Z')).when, 'Closes 1:00 PM ET')
  assert.equal(schedule(Date.parse('2036-01-01T05:00Z')).label, 'Calendar unavailable')
})

test('Daily quote fallback and timestamped quotes never mix daily moves from different sources', () => {
  const q = { ...stock, at, asof: '2026-12-23', price: 110, prior: 100 }
  assert.equal(reading(stock, q).stamp, '10:00:00 AM ET')
  assert.ok(Math.abs(reading(stock, q).move - 0.1) < 0.0001)
  assert.equal(reading(stock, { ...q, prior: null }).move, null)
  assert.equal(reading(stock, { ...q, ticker: 'TSLA' }).price, 101)
  assert.equal(reading({ ...stock, asof: q.asof }, q).price, 101)
  assert.equal(reading(stock, null).stamp, 'Dec 22 close')
  assert.equal(trace([q]), '')
  assert.doesNotMatch(trace([q, { ...q, at: at + 60000 }]), /NaN|Infinity/)
})

test('The same tick reaches all pages, survives route changes and never alters a daily stock or manual mark', async (t) => {
  let now = at
  t.mock.method(Date, 'now', () => now)
  const winJobs = new Map(),
    events = new Map()
  const win = {
    navigator: { onLine: true },
    addEventListener: (k, fn) => events.set(k, fn),
    removeEventListener: (k) => events.delete(k),
    setTimeout: (fn, d) => {
      winJobs.set(fn, d)
      return fn
    },
    clearTimeout: (fn) => winJobs.delete(fn),
  }
  const nodes = ['card', 'watch', 'search', 'screen', 'strip', 'detail', 'observed'].map(
    (format) => ({ dataset: { spot: 'AAPL', format } }),
  )
  const doc = {
    ...win,
    visibilityState: 'visible',
    querySelector: () => null,
    querySelectorAll: () => nodes,
  }
  const symbols = []
  const feed = createFeed({
    request: async (ticker, _, { now }) => {
      symbols.push(ticker)
      return {
        ticker,
        price: 110,
        prior: 105,
        at: now,
        asof: '2026-12-23',
        exchange: 'NASDAQ',
        mic_code: 'XNGS',
      }
    },
  })
  const saved = structuredClone(stock)
  const current = { focus: 'AAPL', extras: ['AAPL'] }
  const monitor = createMonitor({
    feed,
    getStock: (t) => (t === 'AAPL' ? stock : null),
    selection: () => current,
    positions: () => ['AAPL'],
    redraw() {},
    dialog: { open: false },
    notify() {},
    win,
    doc,
  })
  feed.connect('test-personal-credential')
  monitor.begin('')
  await new Promise(setImmediate)
  assert.deepEqual(symbols, ['AAPL'])
  const manual = feed.manual('AAPL', '109')
  now += 1000
  assert(feed.ingest('AAPL', { at: now, price: 112.35, currency: 'USD', exchange: 'NASDAQ' }))
  current.focus = null
  monitor.route()
  assert.equal(feed.choose(stock, true), manual)
  assert.equal(nodes.at(-1).innerHTML, '')
  for (const node of nodes.slice(0, 6)) {
    assert.match(node.innerHTML, /\$112.35/)
    assert.match(node.innerHTML, /10:00:01 AM ET/)
    assert.doesNotMatch(node.innerHTML, /test-personal/)
  }
  assert.deepEqual(stock, saved)
  feed.clear()
  assert.equal(feed.choose(stock, true).price, 112.35)
  now += 60000
  await monitor.refresh()
  assert.equal(symbols.length, 2)
  assert.match(nodes.at(-1).innerHTML, /2 observed minutes/)
  doc.visibilityState = 'hidden'
  events.get('visibilitychange')()
  await monitor.refresh(true)
  assert.equal(symbols.length, 2)
  doc.visibilityState = 'visible'
  events.get('visibilitychange')()
  await new Promise(setImmediate)
  monitor.disconnect()
  assert.equal(winJobs.size, 0)
  assert.equal(feed.quote('AAPL'), null)
  assert.equal(nodes.at(-1).innerHTML, '')
  assert.match(nodes[0].innerHTML, /Dec 22 close/)
  assert.equal(nodes[3].innerHTML, '')
})

test('The quote strip only lists symbols being checked when a personal feed is connected', () => {
  const strip = { dataset: {}, querySelector: () => null }
  const doc = {
    querySelector: (s) => (s === '#quote-strip' ? strip : null),
    querySelectorAll: () => [],
  }
  const feed = createFeed()
  let current = []
  const monitor = createMonitor({
    feed,
    doc,
    win: { navigator: {} },
    getStock: (t) => (['AAPL', 'NVDA', 'MSFT', 'SPY'].includes(t) ? { ...stock, ticker: t } : null),
    positions: () => current,
    selection: () => ({}),
    redraw() {},
    dialog: { open: false },
  })
  monitor.paint()
  assert.match(strip.innerHTML, /data-intraday="MSFT"/)
  feed.connect('tab-only-fixture-quote')
  monitor.paint()
  assert.deepEqual(monitor.scope(), ['AAPL'])
  assert.match(strip.innerHTML, /data-intraday="AAPL"/)
  assert.doesNotMatch(strip.innerHTML, /MSFT/)
  current = ['NVDA']
  monitor.paint()
  assert.deepEqual(monitor.scope(), current)
  assert.match(strip.innerHTML, /data-intraday="NVDA"/)
  assert.doesNotMatch(strip.innerHTML, /AAPL|SPY|MSFT/)
})

test('Refresh prices checks the last free slot, explains cooldowns and reports inside the open dialog', async (t) => {
  t.mock.method(Date, 'now', () => at)
  const calls = []
  const feed = createFeed({
    request: async (ticker) => {
      calls.push(ticker)
      return { ticker, at, price: 99, asof: '2026-12-23' }
    },
  })
  const messages = []
  const control = { hidden: true },
    quick = { hidden: true }
  const result = {}
  const doc = {
    visibilityState: 'visible',
    querySelector: (s) => (s === '#quote-result' ? result : null),
    querySelectorAll: (s) => (s === '[data-minutes]' ? [control, quick] : []),
  }
  const dialog = { open: true, classList: { contains: (s) => s === 'monitor-report' } }
  const win = { navigator: { onLine: true }, clearTimeout() {} }
  const monitor = createMonitor({
    feed,
    doc,
    win,
    dialog,
    getStock: () => stock,
    selection: () => ({ focus: 'AAPL' }),
    positions: () => [],
    redraw() {},
    notify: (s) => messages.push(s),
  })
  feed.connect('only-a-test-fixture')
  await feed.cycle(['A', 'B', 'C', 'D', 'E'])
  assert.equal(feed.info().available, 1)
  const request = monitor.refresh(true, true)
  assert.match(result.textContent, /Checking/)
  await request
  assert.match(result.textContent, /Checked 1/)
  assert.equal(calls.at(-1), 'AAPL')
  assert.equal(control.hidden, false)
  assert.equal(quick.hidden, false)
  await monitor.refresh(true, true)
  assert.equal(calls.length, 6)
  assert.match(result.textContent, /limit/i)
  assert.deepEqual(messages, [])
  dialog.open = false
  win.navigator.onLine = false
  await monitor.refresh(true, true)
  assert.match(messages.at(-1), /Offline/)
  monitor.disconnect()
  assert.equal(control.hidden, true)
  assert.equal(quick.hidden, true)
})

test('Refresh bars sends a new request without remounting and keeps a dated chart through temporary errors', async (t) => {
  t.mock.method(Date, 'now', () => at)
  const { minuteChart } = await import('../v8/public/minutes.js')
  const prev = { window: globalThis.window, document: globalThis.document }
  t.after(() => Object.assign(globalThis, prev))
  const listeners = { addEventListener() {}, removeEventListener() {} }
  globalThis.window = {
    ...listeners,
    navigator: { onLine: true },
    setTimeout: () => 1,
    clearTimeout() {},
  }
  globalThis.document = { ...listeners, visibilityState: 'visible' }
  const nodes = {}
  const el = (s) =>
    s === '.chart' ? null : (nodes[s] ??= { isConnected: true, querySelector: el })
  const args = []
  let mounts = 0
  const gate = Promise.withResolvers()
  const feed = {
    connected: () => true,
    bars: async (ticker, force) => {
      args.push([ticker, force])
      return force ? gate.promise : [{ at: at - 60_000, price: 98 }]
    },
    history: () => [],
    info: () => ({ retryAt: args.length === 2 ? at + 60_000 : null }),
  }
  const stop = minuteChart('AAPL', {
    feed,
    modal() {
      mounts++
    },
    dlg: { open: true, querySelector: el },
    monitor: { paint() {}, route() {} },
  })
  await new Promise(setImmediate)
  const initial = el('#minute-result').innerHTML
  assert.match(initial, /Completed minutes/)
  const button = el('#reload-bars')
  const next = button.onclick()
  assert.equal(button.disabled, true)
  assert.deepEqual(args, [
    ['AAPL', false],
    ['AAPL', true],
  ])
  gate.resolve([])
  await next
  assert.equal(button.disabled, false)
  assert.equal(mounts, 1)
  assert.equal(el('#minute-result').innerHTML, initial)
  assert.match(el('#minute-check').textContent, /limit/)
  stop()
  assert.equal(button.onclick, null)
})
