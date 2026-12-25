import assert from 'node:assert/strict'
import test from 'node:test'
import { makeStream } from '../v8/public/stream.js'
import { createFeed } from '../v8/public/practice-feed.js'

const key = 'stream-fixture-no-credentials'
const listed = (symbol) =>
  symbol === 'BRK.B'
    ? { symbol, exchange: 'NYSE', mic_code: 'XNYS' }
    : { symbol, exchange: 'NASDAQ', mic_code: 'XNGS' }
const ack = (symbols) => ({
  event: 'subscribe-status',
  status: 'ok',
  success: symbols.map(listed),
  fails: null,
})
const price = (at, edits = {}) => ({
  event: 'price',
  symbol: 'AAPL',
  exchange: 'NASDAQ',
  currency: 'USD',
  price: 125.25,
  timestamp: at / 1000,
  ...edits,
})

// No global clock or network. Each socket can deliver late callbacks captured
// before the user hid the page, changed symbols or disconnected.
function harness({ start = '2026-12-23T17:00Z', Socket, actualFeed = false } = {}) {
  let time = Date.parse(start)
  const now = () => time
  const timers = new Map()
  let id = 0
  const win = {
    setTimeout(fn, ms) {
      timers.set(++id, { fn, at: now() + ms })
      return id
    },
    clearTimeout(token) {
      timers.delete(token)
    },
  }
  function advance(ms) {
    const target = time + ms
    while (timers.size) {
      const [token, job] = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (job.at > target) break
      timers.delete(token)
      assert.ok(job.at > time, 'expected a positive delay')
      time = job.at
      job.fn()
    }
    time = target
  }
  const sockets = [],
    changes = []
  class FakeSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      sockets.push(this)
    }
    open() {
      this.readyState = 1
      this.onopen?.()
    }
    send(data) {
      this.sent.push(JSON.parse(data))
    }
    deliver(msg) {
      this.onmessage?.({ data: JSON.stringify(msg) })
    }
    close() {
      this.readyState = 3
    }
  }
  const request = async (ticker) => ({
    ...listed(ticker.replace('-', '.')),
    ticker,
    at: time,
    asof: new Date(time).toISOString().slice(0, 10),
    price: 120,
    prior: 115,
  })
  const feed = createFeed({ now, request })
  feed.connect(key)
  // Timer-only tests can start outside a session or with a large watchlist.
  const source = actualFeed
    ? feed
    : {
        connected: feed.connected,
        quote: (ticker) => (ticker === 'MISS' ? null : listed(ticker.replace('-', '.'))),
        ingest: () => assert.fail('stale channel reached the feed'),
      }
  const stream = makeStream({
    now,
    win,
    Socket: Socket === undefined ? FakeSocket : Socket,
    feed: source,
    changed: (symbol) => changes.push(symbol),
  })
  function startStream(tickers = ['AAPL']) {
    stream.enable(key)
    stream.update(tickers)
    return sockets.at(-1)
  }
  return { stream, feed, sockets, timers, changes, startStream, advance, now }
}

test('Streaming requires independent opt-in, a connected feed and an active session', () => {
  const { stream, sockets, timers, feed } = harness()
  for (const invalid of [null, 'demo', key + '?', '']) {
    stream.update(['AAPL'])
    stream.enable(invalid)
    stream.update(['AAPL'])
    assert.equal(stream.status(), 'off')
  }
  feed.disconnect()
  stream.enable(key)
  stream.update(['AAPL'])
  assert.equal(sockets.length, 0)
  assert.equal(timers.size, 0)
  for (const start of [
    '2026-12-25T16:31Z',
    '2026-12-26T16:31Z',
    '2026-12-24T18:00Z',
    '2029-01-03T17:00Z',
  ]) {
    const h = harness({ start })
    h.startStream()
    assert.equal(h.sockets.length, 0)
    assert.equal(h.timers.size, 0)
  }
})

test('At the open only deduplicated verified symbols go to the fixed provider, without account data', () => {
  const h = harness({ start: '2026-12-23T14:29:59Z' })
  h.startStream()
  assert.equal(h.sockets.length, 0)
  h.advance(1000)
  const symbols = ['AAPL', 'BRK-B', 'AAPL', 'MISS', 'bad', 'bad?', 'A,B', ...'DEFGHIJ']
  h.stream.update(symbols)
  assert.equal(h.stream.status(), 'connecting')
  const [ws] = h.sockets
  assert.equal(ws.url, 'wss://ws.twelvedata.com/v1/quotes/price?apikey=' + key)
  assert.deepEqual(ws.sent, [])
  ws.open()
  assert.deepEqual(ws.sent, [{ action: 'subscribe', params: { symbols: 'AAPL,BRK.B,D,E,F,G' } }])
  h.stream.update(symbols)
  assert.equal(h.sockets.length, 1)
  assert.equal(ws.sent.length, 1)
  assert(!JSON.stringify(h.changes).includes(key))
})

test('Pausing on hide and changing the visible symbols invalidate previous callbacks', () => {
  const h = harness()
  const first = h.startStream()
  first.open()
  const delayed = first.onmessage
  const lateClose = first.onclose
  h.stream.update([])
  assert.equal(first.readyState, 3)
  assert.equal(h.stream.status(), 'paused')
  assert.equal(h.timers.size, 0)
  h.advance(50000)
  h.stream.update(['AAPL'])
  h.stream.update(['BRK-B'])
  const last = h.sockets.at(-1)
  assert.equal(h.sockets.length, 3)
  assert.equal(h.sockets[1].readyState, 3)
  last.open()
  lateClose()
  delayed({ data: JSON.stringify(price(h.now())) })
  assert.equal(last.readyState, 1)
  assert.deepEqual(last.sent, [{ action: 'subscribe', params: { symbols: 'BRK.B' } }])
  h.feed.disconnect()
  h.advance(10000)
  assert.equal(last.readyState, 3)
  assert.equal(h.timers.size, 0)
})

test('A session ending between two heartbeats rejects after-hours ticks and releases the socket', () => {
  for (const start of ['2026-12-23T20:59:59Z', '2026-12-24T17:59:59Z']) {
    const h = harness({ start })
    const ws = h.startStream()
    ws.open()
    ws.deliver(ack(['AAPL']))
    h.advance(1000)
    ws.deliver(price(h.now()))
    h.advance(9000)
    assert.equal(h.stream.status(), 'paused')
    assert.equal(ws.readyState, 3)
    assert.equal(h.timers.size, 0)
  }
})

test('Stream-to-feed path accepts Unix seconds, maps share classes and keeps the previous close', async () => {
  const h = harness({ actualFeed: true })
  await h.feed.load('BRK-B')
  const ws = h.startStream(['BRK-B'])
  ws.open()
  ws.deliver(ack(['BRK.B']))
  assert.equal(h.stream.status(), 'waiting')
  h.advance(1000)
  ws.deliver(price(h.now(), { symbol: 'BRK.B', exchange: 'NYSE', price: '126.321' }))
  const q = h.feed.quote('BRK-B')
  assert.equal(q.at, h.now())
  assert.equal(q.price, 126.321)
  assert.equal(q.prior, 115)
  assert.equal(q.stream, true)
  assert.equal(h.stream.status(), 'receiving')
  assert.deepEqual(h.changes.filter(Boolean), ['BRK-B'])
})

test('Malformed, stale, future, misrouted and unsupported ticks never change the verified quote', async () => {
  const h = harness({ actualFeed: true })
  const original = await h.feed.load('AAPL')
  const ws = h.startStream()
  ws.open()
  h.advance(1000)
  const tick = price(h.now())
  ws.deliver(tick)
  assert.equal(h.feed.quote('AAPL').price, 120, 'must acknowledge subscription first')
  ws.deliver(ack(['AAPL']))
  for (const data of [
    null,
    {},
    'null',
    '{',
    '{}',
    '[]',
    '32',
    new ArrayBuffer(2),
    JSON.stringify({ ...tick, extra: '1'.repeat(16384) }),
  ])
    ws.onmessage({ data })
  for (const fields of [
    { event: 'foreign' },
    { symbol: 'BRK.B' },
    { symbol: 'MSFT' },
    { symbol: null },
    { currency: 'EUR' },
    { exchange: 'NYSE' },
    { mic_code: 'XNYS' },
    { price: -1 },
    { price: 0 },
    { price: '1e3' },
    { price: true },
    { timestamp: h.now() },
    { timestamp: tick.timestamp + 1 },
    { timestamp: tick.timestamp - 2 },
    { timestamp: tick.timestamp + 0.5 },
    { timestamp: String(tick.timestamp) },
  ]) {
    ws.deliver({ ...tick, ...fields })
    assert.equal(h.feed.quote('AAPL').price, 120, JSON.stringify(fields))
  }
  assert.equal(h.stream.status(), 'waiting')
  assert.deepEqual(h.changes.filter(Boolean), [])
  assert.deepEqual(h.feed.quote('AAPL'), original)
  ws.deliver(tick)
  assert.equal(h.feed.quote('AAPL').price, 125.25)
})

test('A partial subscription accepts listed successes and rejects failed symbols', async () => {
  const h = harness({ actualFeed: true })
  await h.feed.load('AAPL')
  await h.feed.load('MSFT')
  const ws = h.startStream(['AAPL', 'MSFT'])
  ws.open()
  ws.deliver({ ...ack(['MSFT']), status: 'error', fails: [{ symbol: 'AAPL' }] })
  h.advance(1000)
  ws.deliver(price(h.now()))
  ws.deliver(price(h.now(), { symbol: 'MSFT' }))
  assert.equal(h.feed.quote('AAPL').price, 120)
  assert.equal(h.feed.quote('MSFT').price, 125.25)
  assert.deepEqual(h.changes.filter(Boolean), ['MSFT'])
})

test('Subscriptions rejected by the provider or referring to another listing do not stream prices', async () => {
  for (const edits of [
    { status: 'error', success: null, fails: [{ symbol: 'AAPL' }] },
    { success: [{ ...listed('AAPL'), exchange: 'NYSE', mic_code: 'XNYS' }] },
    { success: [{ ...listed('AAPL'), mic_code: 'XLON' }] },
  ]) {
    const h = harness({ actualFeed: true })
    await h.feed.load('AAPL')
    const ws = h.startStream()
    ws.open()
    ws.deliver({ ...ack(['AAPL']), ...edits })
    h.advance(1000)
    ws.deliver(price(h.now()))
    assert.equal(h.feed.quote('AAPL').price, 120)
    assert.equal(h.stream.status(), 'fallback')
    h.advance(180000)
    assert.equal(h.sockets.length, 1)
    assert.equal(h.timers.size, 0)
  }
})

test('Heartbeats keep the channel open without implying a new price, silence triggers fallback', () => {
  const h = harness()
  const ws = h.startStream()
  ws.open()
  ws.deliver(ack(['AAPL']))
  h.advance(9999)
  assert.equal(ws.sent.length, 1)
  h.advance(1)
  assert.deepEqual(ws.sent.at(-1), { action: 'heartbeat' })
  for (let i = 0; i < 4; i++) {
    ws.deliver({ event: 'heartbeat', status: 'ok' })
    h.advance(10000)
  }
  assert.equal(h.stream.status(), 'waiting')
  assert.equal(ws.readyState, 1)
  h.advance(30000)
  assert.equal(ws.readyState, 3)
  assert.equal(h.stream.status(), 'fallback')
  assert.equal(h.sockets.length, 1)
  h.stream.stop()
  h.advance(120000)
  assert.equal(h.sockets.length, 1)
  assert.equal(h.timers.size, 0)
})

test('Reconnect delays are bounded and duplicate error and close events cannot schedule retries twice', () => {
  const h = harness()
  h.startStream()
  for (const delay of [3000, 12000, 45000, 120000]) {
    const count = h.sockets.length
    const ws = h.sockets.at(-1)
    const lateClose = ws.onclose
    ws.onerror({ message: key })
    lateClose()
    h.stream.update(['AAPL'])
    assert.equal(h.stream.status(), 'fallback')
    assert.equal(h.timers.size, 1)
    h.advance(delay - 1)
    assert.equal(h.sockets.length, count)
    h.advance(1)
    assert.equal(h.sockets.length, count + 1)
  }
  h.sockets.at(-1).onclose()
  h.advance(300000)
  assert.equal(h.sockets.length, 5)
  assert.equal(h.timers.size, 0)
  assert.equal(h.stream.status(), 'fallback')
  assert(!JSON.stringify(h.changes).includes(key))
})

test('Unsupported sockets and throwing constructors, sends and closes allow safe disconnection', () => {
  for (const Socket of [
    null,
    class {
      constructor() {
        throw Error(key)
      }
    },
  ]) {
    const h = harness({ Socket })
    h.startStream()
    assert.equal(h.stream.status(), 'fallback')
    h.stream.stop()
    assert.equal(h.timers.size, 0)
  }
  const h = harness()
  const ws = h.startStream()
  ws.send = ws.close = () => {
    throw Error(key)
  }
  ws.open()
  assert.equal(h.stream.status(), 'fallback')
  h.stream.stop()
  h.stream.stop()
  h.stream.update(['AAPL'])
  h.advance(300000)
  assert.equal(h.sockets.length, 1)
  assert.equal(h.stream.status(), 'off')
  assert.equal(h.timers.size, 0)
  assert(!JSON.stringify(h.changes).includes(key))
})

test('A successful tick resets retry delays, and reconnects require a new subscription', async () => {
  const h = harness({ actualFeed: true })
  await h.feed.load('AAPL')
  h.startStream().onerror()
  h.advance(3000)
  const second = h.sockets.at(-1)
  second.open()
  second.deliver(ack(['AAPL']))
  second.deliver(price(h.now()))
  assert.equal(h.stream.status(), 'receiving')
  second.onclose()
  h.advance(3000)
  assert.equal(h.sockets.length, 3)
  const replacement = h.sockets.at(-1)
  replacement.open()
  replacement.deliver(price(h.now(), { price: 140 }))
  assert.equal(h.feed.quote('AAPL').price, 125.25)
  const lateMessage = replacement.onmessage
  h.stream.stop()
  lateMessage({ data: JSON.stringify(ack(['AAPL'])) })
  lateMessage({ data: JSON.stringify(price(h.now(), { price: 140 })) })
  assert.equal(h.feed.quote('AAPL').price, 125.25)
  assert.equal(replacement.readyState, 3)
  assert.equal(h.stream.status(), 'off')
  assert.equal(h.timers.size, 0)
})

test('A handshake crossing the early close sends no subscription', () => {
  const h = harness({ start: '2026-12-24T17:59:59Z' })
  const ws = h.startStream()
  h.advance(1000)
  ws.open()
  assert.equal(ws.sent.length, 0)
  assert.equal(ws.readyState, 3)
  assert.equal(h.stream.status(), 'paused')
})
