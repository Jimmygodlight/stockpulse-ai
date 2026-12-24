import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchQuote, freshQuote, validKey } from '../v8/public/personal-quotes.js'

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
