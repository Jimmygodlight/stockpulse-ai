import { readJson } from './feed-validation.js'
import { session } from './session.js'

const windowMs = 20 * 60_000
const messages = {
  auth: 'Check your personal Twelve Data key.',
  limit: 'Twelve Data reached the request limit. Try again later.',
  unavailable: 'No matching US quote is available.',
  stale: 'The quote is outside the current pricing window.',
}

function failure(code) {
  return Object.assign(new Error(messages[code]), { code })
}

export function validKey(key) {
  return typeof key === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(key)
}

// The US listing, currency and instrument must all agree. A symbol on a
// foreign exchange, an OTC quote or a different share class is not equivalent.
export function usListing(row) {
  if (row?.currency !== 'USD' || typeof row.exchange !== 'string') return false
  const mic = row.mic_code
  switch (row.exchange.trim().toUpperCase()) {
    case 'NASDAQ':
      return ['XNAS', 'XNMS', 'XNGS', 'XNCM'].includes(mic)
    case 'NYSE':
      return mic === 'XNYS'
    case 'NYSE AMERICAN':
      return mic === 'XASE'
    case 'NYSE ARCA':
    case 'NYSEARCA':
      return mic === 'ARCX'
    case 'AMEX':
      return mic === 'XASE' || mic === 'ARCX'
    default:
      return false
  }
}

function price(value) {
  if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value)) value = Number(value)
  return Number.isFinite(value) && value > 0 ? value : null
}

// Recheck at review and fill, including across an opening bell. On holidays
// and before the open, judge age against the previous session's actual close.
export function freshQuote(quote, now = Date.now()) {
  const market = session(now)
  const at = quote?.at
  if (!market || !Number.isSafeInteger(at) || at > now) return false
  const when = session(at)
  if (!when?.tradingDay || when.day !== quote.asof || at < when.opens || at > when.closes)
    return false
  const day = market.tradingDay && now >= market.opens ? market.day : market.previous
  return when.day === day && (market.open ? now : when.closes) - at <= windowMs
}

// Some providers return a delay in seconds, others an HTTP date. Never pass
// a provider-supplied string, request URL or error text on to the UI.
function retryDelay(response, at) {
  const value = response.headers?.get?.('retry-after')
  if (!value) return null
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - at
  // A safe integer can still be too large to render as an ET retry time.
  return Number.isSafeInteger(delay) && delay > 0 && Number.isFinite(new Date(at + delay).getTime())
    ? delay
    : null
}

export const validTicker = (ticker) =>
  typeof ticker === 'string' && /^[A-Z][A-Z0-9]{0,4}(-[A-Z])?$/.test(ticker)

async function providerData(
  ticker,
  key,
  { signal, now, clock = now === undefined ? Date.now : () => now, request = fetch } = {},
  chart = false,
) {
  if (!validKey(key)) throw failure('auth')
  if (!validTicker(ticker)) throw failure('unavailable')
  const started = now ?? clock()
  if (!session(started)) throw failure('stale')
  const symbol = ticker.replace('-', '.')
  const url = chart
    ? 'https://api.twelvedata.com/time_series?symbol=' +
      symbol +
      '&interval=1min&outputsize=390&timezone=America%2FNew_York'
    : 'https://api.twelvedata.com/quote?symbol=' + symbol
  let response, row
  try {
    response = await request(url, {
      signal,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { Authorization: 'apikey ' + key },
    })
    if (response.ok) row = await readJson(response, chart ? 1024 * 1024 : 64 * 1024)
  } catch {
    // Do not relay the exception, provider text, headers or request details.
    throw failure('unavailable')
  }
  if (signal?.aborted) throw failure('unavailable')
  const received = clock()
  const code = response.ok ? row?.code : response.status
  if (code === 401 || code === '401') throw failure('auth')
  if (code === 429 || code === '429')
    throw Object.assign(failure('limit'), { retryMs: retryDelay(response, received) })
  const listing = chart ? row?.meta : row
  if (
    !response.ok ||
    row?.status === 'error' ||
    (listing?.symbol !== symbol && listing?.symbol !== ticker) ||
    !usListing(listing)
  )
    throw failure('unavailable')
  return { row, started, received }
}

export async function fetchQuote(ticker, key, options) {
  const { row, received } = await providerData(ticker, key, options)
  // In a daily /quote payload, timestamp identifies the open of the bar.
  // Only last_quote_at identifies the time of the actual price update.
  const current = price(row.close)
  if (current === null || !Number.isSafeInteger(row.last_quote_at)) throw failure('unavailable')
  const quote = {
    ticker,
    price: current,
    asof: row.datetime,
    at: row.last_quote_at * 1000,
    prior: price(row.previous_close),
    exchange: row.exchange.trim().toUpperCase(),
    mic_code: row.mic_code,
  }
  // A tick may be published while the request is in flight. Judge its age
  // against the receive time, rechecking any session boundary crossed.
  if (!freshQuote(quote, received)) throw failure('stale')
  return quote
}

// The last NY session is still the relevant chart before the next opening
// bell, including weekends, holidays and early closes. Noon UTC is reliably
// on that New York calendar day on both sides of daylight saving transitions.
export function chartSession(at) {
  const market = session(at)
  if (!market || (market.tradingDay && at >= market.opens)) return market
  return session(Date.parse(market.previous + 'T12:00:00Z'))
}

export async function fetchBars(ticker, key, options = {}) {
  const { row, started, received } = await providerData(ticker, key, options, true)
  const { meta, values } = row
  const { expected } = options
  if (
    meta.interval !== '1min' ||
    meta.exchange_timezone !== 'America/New_York' ||
    !Array.isArray(values) ||
    values.length > 390 ||
    (expected?.exchange && meta.exchange.trim().toUpperCase() !== expected.exchange) ||
    (expected?.mic_code && meta.mic_code !== expected.mic_code)
  )
    throw failure('unavailable')
  const market = chartSession(received)
  if (!market?.tradingDay || market.day !== chartSession(started)?.day) return []
  const cutoff = Math.min(received, started, market.closes)
  const points = new Map()
  for (const bar of values) {
    if (typeof bar?.datetime !== 'string') continue
    const stamp = /^(\d{4}-\d\d-\d\d) (\d\d):([0-5]\d):00$/.exec(bar.datetime)
    if (!stamp || stamp[1] !== market.day) continue
    // The provider labels a bar by the start of its minute. Never turn the
    // still-forming minute, premarket or extended-hours prints into closes.
    const offset = Number(stamp[2]) * 60 + Number(stamp[3]) - (9 * 60 + 30)
    const at = market.opens + offset * 60000
    const value = price(bar.close)
    if (at < market.opens || at + 60000 > cutoff || value === null) continue
    if (points.has(at) && points.get(at) !== value) return []
    points.set(at, value)
  }
  return [...points].sort(([a], [b]) => a - b).map(([at, price]) => Object.freeze({ at, price }))
}
