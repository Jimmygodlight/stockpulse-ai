import assert from 'node:assert/strict'
import test from 'node:test'
import { createFeed } from '../v8/public/practice-feed.js'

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
