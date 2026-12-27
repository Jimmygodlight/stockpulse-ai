import assert from 'node:assert/strict'
import test from 'node:test'
import { createFeed } from '../v8/public/practice-feed.js'
import { ledger, valueAccount } from '../v8/public/practice.js'

const key = 'personal-test-fixture'
const noon = Date.parse('2026-12-23T17:00Z')
const close = Date.parse('2026-12-23T21:00Z')
const minute = 60_000
const stock = { ticker: 'ABC', price: 101, asof: '2026-12-22' }
const daily = { ...stock, price: 106, asof: '2026-12-23' }
const tick = (ticker, at) => ({ ticker, at, asof: daily.asof, price: 104, prior: 101 })
const fail = (code) => Promise.reject(Object.assign(new Error('private'), { code }))

test('No provider is required to select a dated snapshot or a verified prior session', async () => {
  let now = noon
  const feed = createFeed({ now: () => now, request: () => assert.fail('no key') })
  assert.equal(feed.connected(), false)
  assert.equal(feed.connect('demo'), false)
  assert.equal(await feed.load('ABC'), null)
  await feed.cycle(['ABC'])
  assert.deepEqual(feed.choose(stock, true), { ...stock, at: null, kind: 'close' })
  assert.deepEqual(feed.choose(stock, false), { ...stock, at: null, kind: 'snapshot' })
  assert.equal(feed.choose(daily, true), null)
  for (const invalid of [null, {}, { ...stock, price: NaN }, { ...stock, price: 0 }])
    assert.equal(feed.choose(invalid, true), null)
  now = close
  assert.equal(feed.choose(stock, true).kind, 'snapshot')
  assert.equal(feed.choose(daily, true).kind, 'close')
})

test('An intraday mark covers a missing snapshot, expires and yields to a new close', async () => {
  let now = noon
  const feed = createFeed({
    now: () => now,
    request: async (ticker, _, opts) => tick(ticker, opts.now),
  })
  assert.equal(feed.connect(key), true)
  await feed.load('ABC')
  const intraday = feed.choose(stock, true)
  assert.equal(intraday.kind, 'personal')
  assert.equal(intraday.price, 104)
  assert.equal(intraday.at, noon)
  assert.equal(intraday.prior, stock.price)
  assert.deepEqual(feed.choose({ ticker: 'ABC' }, false), intraday)
  now += 20 * minute
  assert.deepEqual(feed.choose(stock, true), intraday)
  now++
  assert.equal(feed.choose(stock, true).kind, 'close')
  now = close - minute
  await feed.load('ABC')
  now = close
  assert.equal(feed.choose(stock, true).kind, 'personal')
  assert.deepEqual(feed.choose(daily, true), { ...daily, at: null, kind: 'close' })
  now = Date.parse('2026-12-24T14:29Z')
  assert.equal(feed.choose(stock, false).asof, daily.asof)
  now += minute
  assert.equal(feed.choose(stock, true).kind, 'snapshot')
})

test('Tickets and holdings agree when personal and daily prices share a closing bell', async () => {
  const feed = createFeed({ now: () => close, request: async () => tick('ABC', close) })
  const mark = (fill, quote) => {
    const buy = { ...fill, date: daily.asof, side: 'buy', shares: 1, placed: close }
    return valueAccount(ledger([buy]), { ABC: quote }, daily.asof).positions[0].quote
  }
  const snapshot = feed.choose(daily, false)
  const verified = feed.choose(daily, true)
  feed.connect(key)
  await feed.load('ABC')
  const personal = feed.choose(daily, false)
  assert.equal(personal.kind, 'personal')
  assert.equal(mark(snapshot, personal).price, personal.price)
  assert.equal(mark(personal, snapshot).kind, 'fill')
  assert.equal(mark(personal, verified).kind, 'close')
  assert.equal(feed.choose(daily, true).kind, 'close')

  feed.manual('ABC', '107')
  const manual = feed.choose(daily, true)
  assert.equal(manual.kind, 'manual')
  assert.equal(mark(verified, manual).price, manual.price)
  assert.equal(mark(manual, verified).kind, 'fill')
})

test('Manual prices override a personal quote until cleared or replaced by a newer close', async () => {
  let now = noon
  const feed = createFeed({ now: () => now, request: async () => tick('ABC', noon) })
  feed.connect(key)
  await feed.load('ABC')
  const mark = feed.manual('ABC', '.12345678')
  assert.deepEqual(mark, {
    ticker: 'ABC',
    price: 0.12345678,
    kind: 'manual',
    asof: daily.asof,
    at: noon,
  })
  for (const bad of ['', '-1', '0', 'NaN', '1e2', '1,234', '0.123456789', '100000000'])
    assert.equal(feed.manual('ABC', bad), null)
  assert.deepEqual(feed.choose(stock, true), mark)
  feed.clear('ABC')
  assert.equal(feed.choose(stock, true).kind, 'personal')
  feed.manual('ABC', '105')
  feed.manual('XYZ', '8')
  now = close
  assert.equal(feed.choose(stock, true).kind, 'manual')
  assert.equal(feed.choose(daily, true).kind, 'close')
  now++
  feed.manual('ABC', '107')
  assert.equal(feed.choose(daily, true).price, 107)
  feed.clear()
  assert.equal(feed.choose(daily, true).price, 106)
  assert.equal(feed.choose({ ticker: 'XYZ' }, false), null)
  feed.manual('ABC', '108')
  now = Date.parse('2026-12-24T05:00Z')
  assert.equal(feed.choose(daily, true).kind, 'close')
})

test('A rolling request budget rotates through unique holdings and covers forced ticket requests', async () => {
  let now = noon
  const calls = []
  const feed = createFeed({
    now: () => now,
    request: async (ticker) => {
      calls.push(ticker)
      return tick(ticker, now)
    },
  })
  feed.connect(key)
  const names = ['A', 'B', 'C', 'D', 'A', 'E', 'F', 'G', 'H', 'B']
  await feed.cycle(names)
  assert.deepEqual(calls, ['A', 'B', 'C', 'D', 'E', 'F'])
  await feed.load('F')
  now += minute - 1
  assert.equal(await feed.load('F', true), null)
  assert.equal(feed.status(), 'limit')
  assert.equal(calls.length, 6)
  now++
  await feed.cycle(names)
  assert.deepEqual(calls.slice(6), ['G', 'H', 'A', 'B', 'C', 'D'])
  assert.equal(feed.status(), '')
})

test('Overlapping requests share a single lookup and a late reply cannot revive a disconnected feed', async () => {
  let count = 0,
    signal
  const job = Promise.withResolvers()
  const feed = createFeed({
    now: () => noon,
    request: (ticker, _, opts) => {
      signal = opts.signal
      count++
      return job.promise
    },
  })
  feed.connect(key)
  const one = feed.load('ABC')
  const two = feed.load('ABC', true)
  await Promise.resolve()
  assert.equal(count, 1)
  feed.disconnect()
  assert.equal(signal.aborted, true)
  assert.equal(feed.connected(), false)
  feed.connect(key)
  job.resolve(tick('ABC', noon))
  assert.deepEqual(await Promise.all([one, two]), [null, null])
  assert.equal(feed.choose(stock, true).kind, 'close')
})

test('A rate limit pauses requests while rejected credentials remove cached personal prices', async () => {
  let now = noon,
    count = 0
  const feed = createFeed({
    now: () => now,
    request: async (ticker) => {
      count++
      return ticker === 'ABC' ? tick(ticker, now) : fail(ticker === 'DEF' ? 'limit' : 'auth')
    },
  })
  feed.connect(key)
  await feed.load('ABC')
  assert.equal(await feed.load('DEF'), null)
  assert.equal(feed.status(), 'limit')
  now += minute - 1
  await feed.load('XYZ', true)
  assert.equal(count, 2)
  now++
  await feed.load('XYZ')
  assert.equal(count, 3)
  assert.equal(feed.connected(), false)
  assert.equal(feed.status(), 'auth')
  assert.equal(feed.choose(stock, true).kind, 'close')
})

test('Invalid, future, stale and mismatched personal quotes cannot replace the daily fallback', async () => {
  for (const patch of [
    { price: Infinity },
    { price: 0 },
    { ticker: 'XYZ' },
    { at: noon + 1 },
    { asof: '2026-12-22' },
    { at: noon - 21 * minute },
  ]) {
    const feed = createFeed({
      now: () => noon,
      request: async () => ({ ...tick('ABC', noon), ...patch }),
    })
    feed.connect(key)
    assert.equal(await feed.load('ABC'), null)
    assert.equal(feed.status(), 'unavailable')
    assert.equal(feed.choose(stock, true).kind, 'close')
  }
})

test('A failed refresh retires the outdated quote and an ordinary retry can recover', async () => {
  let calls = 0
  const feed = createFeed({
    now: () => noon,
    request: async (ticker) => tick(ticker, ++calls === 2 ? noon - minute : noon),
  })
  feed.connect(key)
  await feed.load('ABC')
  await feed.load('ABC')
  assert.equal(calls, 1)
  assert.equal(await feed.load('ABC', true), null)
  assert.equal(feed.choose(stock, true).kind, 'close')
  await feed.load('ABC')
  assert.equal(calls, 3)
  assert.equal(feed.choose(stock, true).kind, 'personal')
  assert.equal(feed.status(), '')
})

test('A normal minute refresh starts on time even after network latency', async () => {
  let now = noon
  const calls = []
  const feed = createFeed({
    now: () => now,
    request: async (ticker) => {
      calls.push(now)
      now += 1250
      return tick(ticker, now)
    },
  })
  feed.connect(key)
  await feed.cycle(['ABC'])
  assert.equal(feed.info().checked, noon + 1250)
  assert.equal(feed.info().available, 5)
  now = noon + minute - 1
  await feed.cycle(['ABC'])
  assert.equal(calls.length, 1)
  now++
  await feed.cycle(['ABC'])
  assert.deepEqual(calls, [noon, noon + minute])
  assert.equal(feed.quote('ABC').at, now)
  assert.equal(feed.quote('ABC').checked, now)
})

test('Track only observed quotes, independent of manual marks, without duplicate or invented bars', async () => {
  let now = noon
  let result = { ...tick('ABC', now), privateData: key }
  const feed = createFeed({ now: () => now, request: async () => result })
  feed.connect(key)
  await feed.load('ABC')
  feed.manual('ABC', '150')
  assert.equal(feed.quote('ABC').price, 104)
  assert.equal(feed.choose(stock, true).price, 150)
  assert.equal(feed.quote('ABC').prior, 101)
  assert.doesNotMatch(
    JSON.stringify([feed.quote('ABC'), feed.info(), feed.history('ABC')]),
    new RegExp(key),
  )
  now += minute
  await feed.load('ABC')
  assert.deepEqual(feed.history('ABC'), [{ at: noon, price: 104 }])
  result = { ...result, price: 105 }
  await feed.load('ABC', true)
  assert.deepEqual(feed.history('ABC'), [{ at: noon, price: 105 }])
  now += 5 * minute
  result = { ...result, price: 106, at: now }
  await feed.load('ABC')
  const points = feed.history('ABC')
  assert.deepEqual(points, [
    { at: noon, price: 105 },
    { at: now, price: 106 },
  ])
  points.pop()
  assert.equal(feed.history('ABC').length, 2)
  now += 21 * minute
  assert.equal(feed.quote('ABC'), null)
  assert.equal(feed.history('ABC').length, 2)
  now = Date.parse('2026-12-24T14:30Z')
  assert.deepEqual(feed.history('ABC'), [])
  result = { ...result, asof: '2026-12-24', at: now }
  await feed.load('ABC')
  assert.deepEqual(feed.history('ABC'), [{ at: now, price: 106 }])
  feed.disconnect()
  assert.deepEqual(feed.history('ABC'), [])
  assert.equal(feed.info().checked, null)
  assert.equal(feed.quote('ABC'), null)
})

test('Partial failures are isolated per symbol and ordinary cycles avoid burning credits on retries', async () => {
  let now = noon
  const calls = []
  const feed = createFeed({
    now: () => now,
    request: async (ticker) => {
      calls.push(ticker)
      if (ticker === 'BAD' && now === noon) return fail('stale')
      return tick(ticker, now)
    },
  })
  feed.connect(key)
  await feed.cycle(['BAD', 'OK'])
  assert.equal(feed.quote('BAD'), null)
  assert.equal(feed.quote('OK').at, noon)
  assert.equal(feed.info().status, 'unavailable')
  assert.deepEqual(feed.info().errors, { BAD: 'stale' })
  await feed.cycle(['BAD', 'OK', 'NEW', 'NEW'])
  assert.deepEqual(calls, ['BAD', 'OK', 'NEW'])
  now += minute
  await feed.cycle(['BAD', 'OK', 'NEW'])
  assert.equal(feed.quote('BAD').at, now)
  assert.deepEqual(feed.info().errors, {})
  assert.equal(feed.status(), '')
})

test('Server cooldown overrides remaining local quota and a valid request clears it', async () => {
  let now = noon
  const feed = createFeed({
    now: () => now,
    request: async (ticker) => {
      if (now === noon) throw Object.assign(Error(key), { code: 'limit', retryMs: 3 * minute })
      return tick(ticker, now)
    },
  })
  feed.connect(key)
  await feed.load('ABC')
  assert.equal(feed.info().available, 0)
  assert.equal(feed.info().retryAt, noon + 3 * minute)
  now += minute
  assert.equal(await feed.load('ABC', true), null)
  now += minute * 2
  assert.equal((await feed.load('ABC')).price, 104)
  assert.equal(feed.info().retryAt, null)
  assert.equal(feed.info().status, '')
})

test('Closing session quotes and history survive the Christmas weekend but expire at the next opening', async () => {
  let now = Date.parse('2026-12-24T18:03Z')
  const at = Date.parse('2026-12-24T17:59Z')
  const feed = createFeed({
    now: () => now,
    request: async (ticker) => ({ ...tick(ticker, at), asof: '2026-12-24' }),
  })
  feed.connect(key)
  await feed.load('ABC')
  now = Date.parse('2026-12-28T14:30Z') - 1
  assert.equal(feed.quote('ABC').at, at)
  assert.deepEqual(feed.history('ABC'), [{ at, price: 104 }])
  now++
  assert.equal(feed.quote('ABC'), null)
  assert.deepEqual(feed.history('ABC'), [])
})

const listed = (at = noon) => ({ ...tick('ABC', at), exchange: 'NASDAQ', mic_code: 'XNGS' })
const event = (at = noon) => ({ at, price: 105, exchange: 'NASDAQ', currency: 'USD' })

test('Stream updates need a matching US listing and session. Never alter manual or model prices', async () => {
  let now = noon
  const feed = createFeed({ now: () => now, request: async () => listed() })
  assert.equal(feed.ingest('ABC', event()), false)
  feed.connect(key)
  assert.equal(feed.ingest('ABC', event()), false)
  await feed.load('ABC')
  now += minute
  for (const patch of [
    { exchange: 'NYSE' },
    { exchange: undefined },
    { currency: 'CAD' },
    { currency: null },
    { price: Infinity },
    { price: -1 },
    { price: '105' },
    { at: now + 1 },
    { at: noon - 1 },
  ]) {
    assert.equal(feed.ingest('ABC', { ...event(now), ...patch }), false)
  }
  assert.equal(feed.ingest('UNKNOWN', event(now)), false)
  assert.equal(feed.ingest('ABC', event(now)), true)
  assert.equal(feed.quote('ABC').stream, true)
  assert.equal(feed.choose(stock, true).price, 105)
  assert.equal(feed.choose(stock, true).prior, 101)
  feed.manual('ABC', '115')
  assert.equal(feed.ingest('ABC', { ...event(++now), price: 110 }), true)
  assert.equal(feed.choose(stock, true).price, 115)
  assert.equal(feed.quote('ABC').price, 110)
  assert.deepEqual(feed.history('ABC'), [
    { at: noon, price: 104 },
    { at: now, price: 110, stream: true },
  ])
  assert.equal(feed.info().available, 6)
  now = close + 1
  assert.equal(feed.ingest('ABC', event(close)), false)
  now = Date.parse('2026-12-24T15:00:00Z')
  assert.equal(feed.ingest('ABC', event(now)), false)
  assert.equal(feed.quote('ABC'), null)
  now = noon
  feed.disconnect()
  assert.equal(feed.ingest('ABC', event()), false)
})

test('An older REST reply cannot overwrite a newer validated stream update', async () => {
  let now = noon
  const response = Promise.withResolvers()
  const feed = createFeed({
    now: () => now,
    request: async () => (now === noon ? listed() : response.promise),
  })
  feed.connect(key)
  await feed.load('ABC')
  now += minute
  const job = feed.load('ABC')
  await Promise.resolve()
  assert.equal(feed.info().pending, 1)
  assert.equal(feed.ingest('ABC', event(now)), true)
  response.resolve(listed(now - 1000))
  assert.equal((await job).price, 105)
  assert.equal(feed.info().pending, 0)
  assert.equal(feed.quote('ABC').stream, true)
  assert.equal(feed.history('ABC').length, 2)
})

test('The opening and closing bells override a recent attempt from the prior market phase', async () => {
  const open = Date.parse('2026-12-23T14:30Z')
  let now = open - 1000
  const feed = createFeed({
    now: () => now,
    request: async () =>
      now < open ? { ...listed(Date.parse('2026-12-22T21:00Z')), asof: '2026-12-22' } : listed(now),
  })
  feed.connect(key)
  await feed.cycle(['ABC'])
  assert.equal(feed.quote('ABC').asof, stock.asof)
  now = open
  await feed.cycle(['ABC'])
  assert.equal(feed.quote('ABC').at, open)
  now = close - 1000
  await feed.cycle(['ABC'])
  assert.equal(feed.quote('ABC').at, now)
  now = close
  await feed.cycle(['ABC'])
  assert.equal(feed.quote('ABC').at, close)
})

test('A valid stream tick restores a single unavailable symbol and keeps later polls from regressing it', async () => {
  let now = noon
  let result = listed()
  const feed = createFeed({ now: () => now, request: async () => result })
  feed.connect(key)
  await feed.load('ABC')
  result = null
  now += minute
  await feed.load('ABC')
  assert.equal(feed.status(), 'unavailable')
  assert.equal(feed.quote('ABC'), null)
  assert.equal(feed.ingest('ABC', event(now)), true)
  assert.equal(feed.status(), '')
  assert.deepEqual(feed.info().errors, {})
  result = listed(noon)
  await feed.load('ABC', true)
  assert.equal(feed.quote('ABC').at, now)
  assert.equal(feed.quote('ABC').stream, true)
})

test('A screen refresh waits for an in-flight ticket lookup without consuming another slot', async () => {
  const slow = Promise.withResolvers()
  const calls = []
  const feed = createFeed({
    now: () => noon,
    request: async (t) => {
      calls.push(t)
      return t === 'ABC' ? slow.promise : tick(t, noon)
    },
  })
  feed.connect(key)
  const ticket = feed.load('ABC')
  let finished = false
  const refresh = feed.cycle(['ABC', 'A', 'B', 'C', 'D', 'E']).then(() => {
    finished = true
  })
  await new Promise(setImmediate)
  assert.deepEqual(calls, ['ABC', 'A', 'B', 'C', 'D', 'E'])
  assert.equal(finished, false)
  slow.resolve(tick('ABC', noon))
  await Promise.all([refresh, ticket])
  assert.equal(finished, true)
  assert.equal(feed.quote('ABC').at, noon)
  assert.equal(feed.info().available, 0)
})

const chartReply = (symbol = 'ABC') =>
  Response.json({
    meta: {
      symbol,
      interval: '1min',
      currency: 'USD',
      exchange_timezone: 'America/New_York',
      exchange: 'NASDAQ',
      mic_code: 'XNGS',
    },
    values: [{ datetime: '2026-12-23 11:59:00', close: '999' }],
  })
test('Only an explicit chart request fetches bars, sharing quota and identical calls without repricing trades', async () => {
  let now = noon,
    requests = 0
  const feed = createFeed({
    now: () => now,
    request: async () => listed(),
    barRequest: async () => {
      requests++
      return chartReply()
    },
  })
  assert.deepEqual(await feed.bars('ABC'), [])
  feed.connect(key)
  assert.deepEqual(await feed.bars('ABC?'), [])
  await feed.cycle(['ABC'])
  assert.equal(requests, 0)
  assert.equal(feed.info().available, 5)
  const expected = [{ at: noon - minute, price: 999 }]
  const rows = await Promise.all([feed.bars('ABC'), feed.bars('ABC')])
  assert.deepEqual(rows, [expected, expected])
  assert.equal(feed.info().available, 4)
  assert.equal(feed.quote('ABC').price, 104)
  assert.equal(feed.choose(stock, true).price, 104)
  assert.deepEqual(feed.history('ABC'), [{ at: noon, price: 104 }])
  now += minute - 1
  assert.deepEqual(await feed.bars('ABC'), expected)
  assert.equal(requests, 1)
  now++
  assert.deepEqual(await feed.bars('ABC'), expected)
  assert.equal(requests, 2)
  feed.disconnect()
  assert.deepEqual(await feed.bars('ABC'), [])
  feed.connect(key)
  await feed.bars('ABC')
  assert.equal(requests, 3)
})

test('Chart calls respect a full budget and unusable chart data preserves valid account quotes', async () => {
  let now = noon,
    calls = 0
  const feed = createFeed({
    now: () => now,
    request: async (t) => tick(t, now),
    barRequest: async () => {
      calls++
      if (calls === 1) throw Error(key)
      if (calls === 2) return chartReply('OTHER')
      return { ok: false, status: 429 }
    },
  })
  feed.connect(key)
  await feed.cycle(['ABC', 'A', 'B', 'C', 'D', 'E'])
  assert.deepEqual(await feed.bars('ABC'), [])
  assert.equal(calls, 0)
  now += minute
  for (let i = 1; i <= 3; i++) {
    assert.deepEqual(await feed.bars('ABC'), [])
    assert.equal(calls, i)
    assert.equal(feed.quote('ABC').price, 104)
  }
  assert.equal(feed.info().available, 0)
  assert.equal(feed.status(), 'limit')
})

test('Manual bar refresh bypasses the minute cache, coalesces requests and honors quota', async () => {
  let count = 0
  const feed = createFeed({
    now: () => noon,
    barRequest: async () => {
      count++
      return chartReply()
    },
  })
  feed.connect(key)
  await feed.bars('ABC')
  await feed.bars('ABC')
  assert.equal(count, 1)
  await Promise.all([feed.bars('ABC', true), feed.bars('ABC', true)])
  assert.equal(count, 2)
  for (let i = 0; i < 4; i++) await feed.bars('ABC', true)
  assert.equal(feed.info().available, 0)
  assert.deepEqual(await feed.bars('ABC', true), [])
  assert.equal(count, 6)
})

test('Unsupported tickers cannot consume all five slots or starve a supported quote', async () => {
  const feed = createFeed({ now: () => noon, request: async (t) => tick(t, noon) })
  feed.connect(key)
  await feed.cycle(['LONGA1', 'LONGB2', 'LONGC3', 'LONGD4', 'LONGE5', 'ABC'], false, 1)
  assert.equal(feed.quote('ABC')?.price, 104)
  assert.equal(feed.info().available, 5)
})
test('Disconnect aborts unfinished chart requests and keeps late results out of cache', async () => {
  const slow = Promise.withResolvers()
  let signal,
    calls = 0
  const feed = createFeed({
    now: () => noon,
    barRequest: async (url, options) => {
      signal = options.signal
      if (++calls === 1) return slow.promise
      return chartReply()
    },
  })
  feed.connect(key)
  const chart = feed.bars('ABC')
  await Promise.resolve()
  feed.disconnect()
  assert.equal(signal.aborted, true)
  feed.connect(key)
  slow.resolve(chartReply())
  assert.deepEqual(await chart, [])
  assert.equal((await feed.bars('ABC')).length, 1)
  assert.equal(calls, 2)
})

test('Reserving one slot leaves room for a chart and rotates equal-time attempts fairly', async () => {
  let now = noon
  const calls = []
  const feed = createFeed({
    now: () => now,
    request: async (t) => {
      calls.push(t)
      return tick(t, now)
    },
    barRequest: async () => chartReply('A'),
  })
  feed.connect(key)
  const symbols = ['A', 'B', 'C', 'D', 'A', 'E', 'F', 'G']
  await feed.cycle(symbols, false, 1)
  assert.deepEqual(calls, ['A', 'B', 'C', 'D', 'E'])
  assert.equal(feed.info().available, 1)
  await feed.cycle(symbols, true, 1)
  assert.equal(calls.length, 5)
  assert.equal(feed.status(), '')
  assert.equal((await feed.bars('A')).length, 1)
  assert.equal(feed.info().available, 0)
  now += minute
  await feed.cycle(symbols, false, 1)
  assert.deepEqual(calls.slice(5), ['F', 'G', 'A', 'B', 'C'])
  now += minute
  await feed.cycle(symbols, false, 1)
  assert.deepEqual(calls.slice(10), ['D', 'E', 'F', 'G', 'A'])
  assert.equal(feed.info().available, 1)
  assert.equal((await feed.load('XYZ')).price, 104)
  assert.equal(feed.info().available, 0)
})

test('Reserve is deducted from the remaining rolling quota, never from a fresh six', async () => {
  let now = noon
  const calls = []
  const feed = createFeed({
    now: () => now,
    request: async (t) => {
      calls.push(t)
      return tick(t, now)
    },
  })
  feed.connect(key)
  const symbols = ['A', 'B', 'C', 'D', 'E', 'F', 'G']
  await feed.cycle(symbols, false, 8)
  assert.equal(calls.length, 0)
  assert.equal(feed.status(), '')
  await feed.load('Z')
  now += 2000
  await feed.cycle(symbols, false, 1)
  assert.deepEqual(calls, ['Z', 'A', 'B', 'C', 'D'])
  now = noon + minute
  await feed.cycle(symbols, false, 1)
  assert.deepEqual(calls, ['Z', 'A', 'B', 'C', 'D', 'E'])
  assert.equal(feed.info().available, 1)
  await feed.cycle(symbols, false, -1)
  assert.deepEqual(calls, ['Z', 'A', 'B', 'C', 'D', 'E', 'F'])
  assert.equal(feed.info().available, 0)
})

test('Keep an inspected ticker and holdings fresh without starving a wider watchlist', async () => {
  let now = noon
  const calls = []
  const feed = createFeed({
    now: () => now,
    request: async (ticker) => {
      calls.push(ticker)
      return tick(ticker, now)
    },
  })
  feed.connect(key)
  const holdings = ['A', 'B', 'C', 'D', 'E', 'F']
  const symbols = [...holdings, 'G', 'H', 'I', 'J', 'K', 'L']
  for (let i = 0; i < 6; i++) {
    await feed.cycle(symbols, false, 1, { focus: 'L', holdings })
    const batch = calls.slice(-5)
    assert.equal(batch[0], 'L')
    assert.ok(batch.filter((t) => holdings.includes(t)).length >= 2)
    assert.equal(feed.info().available, 1)
    now += minute
  }
  assert.equal(new Set(calls).size, symbols.length)
})
