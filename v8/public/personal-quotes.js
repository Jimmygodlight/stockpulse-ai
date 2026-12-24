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
function usListing(row) {
  if (row?.currency !== 'USD' || typeof row.exchange !== 'string') return false
  const mic = row.mic_code
  switch (row.exchange.toUpperCase()) {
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

export async function fetchQuote(ticker, key, { signal, now = Date.now(), request = fetch } = {}) {
  if (!validKey(key)) throw failure('auth')
  if (typeof ticker !== 'string' || !/^[A-Z][A-Z0-9]{0,4}(-[A-Z])?$/.test(ticker))
    throw failure('unavailable')
  if (!session(now)) throw failure('stale')
  const symbol = ticker.replace('-', '.')
  let response, row
  try {
    response = await request('https://api.twelvedata.com/quote?symbol=' + symbol, {
      signal,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { Authorization: 'apikey ' + key },
    })
    if (response.ok) row = await response.json()
  } catch {
    // Do not relay the exception, provider text, headers or request details.
    throw failure('unavailable')
  }
  if (signal?.aborted) throw failure('unavailable')
  const code = response.ok ? row?.code : response.status
  if (code === 401) throw failure('auth')
  if (code === 429) throw failure('limit')
  if (!response.ok || row?.status === 'error' || row?.symbol !== symbol || !usListing(row))
    throw failure('unavailable')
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
  }
  if (!freshQuote(quote, now)) throw failure('stale')
  return quote
}
