import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchBars, fetchQuote, freshQuote, validKey } from '../v8/public/personal-quotes.js'

const key = 'example-for-tests-only'
const instant = Date.parse('2026-12-23T18:00:00Z')
const row = {
  symbol: 'ABC',
  exchange: 'NASDAQ',
  mic_code: 'XNGS',
  currency: 'USD',
  datetime: '2026-12-23',
  timestamp: Date.parse('2026-12-23T14:30Z') / 1000,
  last_quote_at: instant / 1000,
  close: '119.81723',
  previous_close: '119.50000',
}
const response = (body, status = 200) => ({
  ok: status === 200,
  status,
  json: async () => body,
})
const read = (edits, ticker = 'ABC') =>
  fetchQuote(ticker, key, { now: instant, request: async () => response({ ...row, ...edits }) })

test('Personal pricing sends a single symbol and a header only to the fixed quote service', async () => {
  const { signal } = new AbortController()
  let seen
  const request = async (url, options) => {
    seen = { url, options }
    return response(row)
  }
  const result = await fetchQuote('ABC', key, { request, signal, now: instant })
  assert.equal(seen.url, 'https://api.twelvedata.com/quote?symbol=ABC')
  assert.deepEqual(seen.options, {
    headers: { Authorization: 'apikey ' + key },
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal,
  })
  assert.deepEqual(result, {
    ticker: 'ABC',
    price: 119.81723,
    prior: 119.5,
    asof: '2026-12-23',
    at: instant,
    exchange: row.exchange,
    mic_code: row.mic_code,
  })
  assert.equal((await read({ previous_close: null })).prior, null)
})

test('Unsupported symbols, mixed instruments and invalid credentials never make a request', async () => {
  let calls = 0
  const opts = { now: instant, request: () => calls++ }
  for (const bad of [null, {}, '', 'demo', 'abc', 'a'.repeat(129), key + '\n', key + '&']) {
    assert.equal(validKey(bad), false)
    await assert.rejects(fetchQuote('ABC', bad, opts), { code: 'auth' })
  }
  for (const bad of [undefined, 'AB/C', 'USD/EUR', 'AB.C', 'ABC,XYZ', 'ABC&x=y', 'abc', 'AB-']) {
    await assert.rejects(fetchQuote(bad, key, opts), { code: 'unavailable' })
  }
  assert.equal(calls, 0)
})

test('Quotes must match the share class, currency and a supported US venue', async () => {
  const nyse = { symbol: 'AB.B', exchange: 'NYSE', mic_code: 'XNYS' }
  assert.equal((await read(nyse, 'AB-B')).ticker, 'AB-B')
  await assert.rejects(read(nyse, 'AB-A'), { code: 'unavailable' })
  for (const fields of [
    { currency: 'CAD' },
    { mic_code: 'XASX' },
    { exchange: 'OTC' },
    { exchange: 'NYSE' },
    { symbol: 'ABC/XYZ' },
    { close: true },
    { close: 0 },
    { close: '0xFF' },
    { close: '1.2 USD' },
    { close: Infinity },
    { last_quote_at: null },
  ]) {
    await assert.rejects(read(fields), { code: 'unavailable' })
  }
})

test('Only last_quote_at determines freshness and it cannot cross a session or look ahead', async () => {
  const t = row.last_quote_at
  const quote = await read({ last_quote_at: t - 1200 })
  assert.equal(freshQuote(quote, instant + 1), false)
  for (const fields of [
    { timestamp: t, last_quote_at: t - 1201 },
    { last_quote_at: t + 1 },
    { last_quote_at: instant },
    { datetime: '2026-12-22' },
  ]) {
    await assert.rejects(read(fields), { code: 'stale' })
  }
  const open = Date.parse('2026-12-23T14:30Z')
  assert.equal(freshQuote({ ...quote, at: open - 1 }, open), false)
  assert.equal(freshQuote({ ...quote, at: open }, open), true)
  assert.equal(freshQuote(quote, NaN), false)
})

test('A prior close expires at the open, honoring holidays, early closes and daylight saving', () => {
  for (const [day, end, next] of [
    ['2026-12-23', '21:00', '2026-12-24T14:30Z'],
    ['2026-12-24', '18:00', '2026-12-28T14:30Z'],
    ['2027-03-12', '21:00', '2027-03-15T13:30Z'],
    ['2028-07-03', '17:00', '2028-07-05T13:30Z'],
  ]) {
    const close = Date.parse(day + 'T' + end + 'Z')
    const open = Date.parse(next)
    const quote = { asof: day, at: close - 20 * 60_000 }
    assert.equal(freshQuote(quote, close), true)
    assert.equal(freshQuote(quote, open - 1), true)
    assert.equal(freshQuote(quote, open), false)
    assert.equal(freshQuote({ ...quote, at: quote.at - 1 }, close), false)
    assert.equal(freshQuote({ ...quote, at: close + 1 }, open - 1), false)
  }
})

test('Provider errors, malformed JSON and aborts expose only sanitized messages', async () => {
  const signal = AbortSignal.abort()
  for (const [code, request, cancel] of [
    ['limit', async () => response({ message: key }, 429)],
    ['auth', async () => response({ message: key }, 401)],
    ['unavailable', async () => response({ message: key }, 403)],
    ['limit', async () => response({ code: 429, status: 'error', message: key })],
    ['unavailable', async () => Promise.reject(new Error(key))],
    ['unavailable', async () => ({ ok: true, json: () => JSON.parse(key) })],
    ['unavailable', async () => response(row), signal],
  ]) {
    await assert.rejects(
      fetchQuote('ABC', key, { now: instant, request, signal: cancel }),
      (e) => e.code === code && !e.message.includes(key) && !e.cause,
    )
  }
})

test('Validate each provider response at arrival, including across the opening bell', async () => {
  const quote = await fetchQuote('ABC', key, {
    now: instant,
    clock: () => instant + 1000,
    request: async () => response({ ...row, last_quote_at: row.last_quote_at + 1 }),
  })
  assert.equal(quote.at, instant + 1000)
  const open = Date.parse('2026-12-24T14:30Z')
  await assert.rejects(
    fetchQuote('ABC', key, {
      now: open - 100,
      clock: () => open,
      request: async () =>
        response({ ...row, last_quote_at: Date.parse('2026-12-23T21:00Z') / 1000 }),
    }),
    { code: 'stale' },
  )
})

test('Public quote parsing accepts US ETF and listed share class aliases with exact MICs', async () => {
  const spy = { symbol: 'SPY', exchange: 'NYSE Arca', mic_code: 'ARCX' }
  assert.equal((await read(spy, 'SPY')).ticker, 'SPY')
  const brk = { symbol: 'BRK-B', exchange: 'NYSE', mic_code: 'XNYS' }
  assert.equal((await read(brk, 'BRK-B')).ticker, 'BRK-B')
  await assert.rejects(read(brk, 'BRK-A'), { code: 'unavailable' })
  await assert.rejects(read({ ...spy, mic_code: 'XNAS' }, 'SPY'), { code: 'unavailable' })
})

test('Relay safe rate-limit wait times without provider text', async () => {
  for (const [value, duration] of [
    ['90', 90000],
    [new Date(instant + 120000).toUTCString(), 120000],
    [key, null],
  ]) {
    const request = async () => ({
      ...response(null, 429),
      headers: new Headers({ 'Retry-After': value }),
    })
    await assert.rejects(
      fetchQuote('ABC', key, { now: instant, request }),
      (e) => e.code === 'limit' && e.retryMs === duration && !String(e).includes(key),
    )
  }
})

const meta = {
  symbol: 'ABC',
  interval: '1min',
  currency: 'USD',
  exchange_timezone: 'America/New_York',
  exchange: 'NASDAQ',
  mic_code: 'XNGS',
}
const minuteBar = (datetime, close = '105') => ({ datetime, close })
const dayBars = [
  minuteBar('2026-12-23 13:01:00'),
  minuteBar('2026-12-23 13:00:00'),
  minuteBar('2026-12-23 12:59:00'),
  minuteBar('2026-12-23 12:58:00', '104.50'),
  minuteBar('2026-12-23 09:30:00', '102'),
  minuteBar('2026-12-23 09:29:00'),
  minuteBar('2026-12-22 15:59:00'),
]
const readBars = (values = dayBars, now = instant, changes = {}, extra = {}) =>
  fetchBars('ABC', key, {
    now,
    request: async () => response({ meta: { ...meta, ...changes }, values }),
    ...extra,
  })
test('Time series uses one fixed URL with no token or holdings in the request URL', async () => {
  let seen
  await readBars(
    dayBars,
    instant,
    {},
    {
      request: async (url, opts) => {
        seen = { url, opts }
        return response({ meta, values: dayBars })
      },
    },
  )
  const url = new URL(seen.url)
  assert.equal(url.origin, 'https://api.twelvedata.com')
  assert.equal(url.pathname, '/time_series')
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    symbol: 'ABC',
    interval: '1min',
    outputsize: '390',
    timezone: 'America/New_York',
  })
  assert.deepEqual(seen.opts.headers, { Authorization: 'apikey ' + key })
  assert.equal(seen.opts.credentials, 'omit')
  assert.equal(seen.opts.referrerPolicy, 'no-referrer')
  assert.equal(seen.opts.redirect, 'error')
  assert.equal(seen.opts.cache, 'no-store')
})

test('Minute chart retains completed regular NY bars with provider start times and genuine gaps', async () => {
  const points = await readBars()
  assert.deepEqual(points, [
    { at: Date.parse('2026-12-23T14:30Z'), price: 102 },
    { at: Date.parse('2026-12-23T17:58Z'), price: 104.5 },
    { at: Date.parse('2026-12-23T17:59Z'), price: 105 },
  ])
  assert.deepEqual(
    await readBars(dayBars, instant - 1, {}, { clock: () => instant + 1 }),
    points.slice(0, -1),
  )
  const summer = await readBars([minuteBar('2027-03-15 09:30:00')], Date.parse('2027-03-15T13:31Z'))
  assert.deepEqual(summer, [{ at: Date.parse('2027-03-15T13:30Z'), price: 105 }])
})

test('Minute chart honors the last early close through the holiday until the next session', async () => {
  const values = [
    minuteBar('2026-12-24 13:01:00'),
    minuteBar('2026-12-24 13:00:00'),
    minuteBar('2026-12-24 12:59:00'),
    ...dayBars,
  ]
  const open = Date.parse('2026-12-28T14:30Z')
  const expected = [{ at: Date.parse('2026-12-24T17:59Z'), price: 105 }]
  for (const ms of [Date.parse('2026-12-24T18:00Z'), Date.parse('2026-12-25T18:30Z'), open - 1]) {
    assert.deepEqual(await readBars(values, ms), expected)
  }
  assert.deepEqual(await readBars(values, open), [])
  assert.deepEqual(await readBars(values, open - 1, {}, { clock: () => open }), [])
})

test('Minute bars reject mixed listings, other currencies and alternate clocks', async () => {
  for (const patch of [
    { symbol: 'XYZ' },
    { interval: '5min' },
    { exchange_timezone: 'UTC' },
    { exchange: 'OTC' },
    { mic_code: 'XNYS' },
    { currency: 'CAD' },
  ]) {
    await assert.rejects(readBars(dayBars, instant, patch), { code: 'unavailable' })
  }
  await assert.rejects(
    readBars(dayBars, instant, {}, { expected: { exchange: 'NYSE', mic_code: 'XNYS' } }),
    { code: 'unavailable' },
  )
  const invalid = ['12:59:30', 'xx:xx:00', '09:60:00', '25:00:00'].map((time) =>
    minuteBar('2026-12-23 ' + time),
  )
  invalid.push(
    ...[0, Infinity, NaN, '1e3', '-1', '100 USD', null].map((p) =>
      minuteBar('2026-12-23 09:30:00', p),
    ),
  )
  assert.deepEqual(await readBars(invalid), [])
  assert.deepEqual(await readBars([...dayBars, minuteBar('2026-12-23 12:59:00', '106')]), [])
})
