import {
  chartSession,
  fetchBars,
  fetchQuote,
  freshQuote,
  usListing,
  validKey,
  validTicker,
} from './personal-quotes.js'
import { session } from './session.js'
import { expectedClose } from './freshness.js'
import { executable } from './practice.js'

const minute = 60000
// Previews use the same validation and timestamp as an applied manual mark.
export function manualQuote(ticker, text, at) {
  if (!/^(?:\d{1,8}(?:\.\d{1,8})?|\.\d{1,8})$/.test(text) || !(Number(text) > 0)) return null
  const asof = session(at)?.day
  return asof ? { ticker, kind: 'manual', asof, at, price: Number(text) } : null
}

// The client never persists a provider key or sends a portfolio to StockPulse.
// Quotas apply to this tab, across the account monitor and individual tickets.
export function createFeed({ now = Date.now, request = fetchQuote, barRequest } = {}) {
  let key = '',
    generation = 0,
    sequence = 0,
    checked = null,
    status = '',
    resume = 0
  const pending = new Map(),
    attempts = new Map(),
    errors = new Map(),
    prices = new Map(),
    series = new Map(),
    charts = new Map(),
    marks = new Map()
  let sent = []
  function disconnect() {
    key = ''
    generation++
    for (const job of pending.values()) job.controller.abort()
    pending.clear()
    attempts.clear()
    sequence = 0
    errors.clear()
    prices.clear()
    series.clear()
    charts.clear()
    checked = null
    resume = 0
    status = ''
  }
  function connect(value) {
    if (!validKey(value)) return false
    disconnect()
    key = value
    return true
  }
  function available() {
    const at = now()
    sent = sent.filter((t) => at - t < minute)
    return key && at >= resume ? Math.max(0, 6 - sent.length) : 0
  }
  function info() {
    const remaining = available()
    return {
      connected: !!key,
      status,
      checked,
      available: remaining,
      retryAt: !key || remaining ? null : Math.max(resume, sent.length >= 6 ? sent[0] + minute : 0),
      pending: pending.size,
      errors: Object.fromEntries(errors),
    }
  }
  function quote(ticker) {
    const row = prices.get(ticker)
    if (!row || (!row.stream && errors.has(ticker))) return null
    return freshQuote(row, now()) ? row : null
  }
  function history(ticker) {
    const day = series.get(ticker)
    if (!day) return []
    const at = now()
    const market = session(at)
    if (
      !market ||
      day.asof !== (market.tradingDay && at >= market.opens ? market.day : market.previous)
    )
      return []
    return day.points.slice()
  }

  // Keep only observed prices, time-stamped by the provider. The latest point
  // within each minute bounds memory even when ticks arrive many times a second.
  function publish(row) {
    const { ticker, asof, at, price } = row
    if (series.get(ticker)?.asof !== asof) series.set(ticker, { asof, points: [] })
    const { points } = series.get(ticker)
    if (Math.floor(points.at(-1)?.at / minute) === Math.floor(at / minute)) points.pop()
    points.push(Object.freeze(row.stream ? { at, price, stream: true } : { at, price }))
    prices.set(ticker, Object.freeze(row))
    errors.delete(ticker)
    if (status === 'unavailable' && !errors.size) status = ''
    return row
  }

  // A price message does not establish an instrument's identity. Only accept
  // ticks for a US listing already verified by a quote in this same session.
  function ingest(ticker, tick) {
    const base = prices.get(ticker)
    const received = now()
    const market = session(received)
    if (
      !key ||
      !base ||
      !market?.open ||
      base.asof !== market.day ||
      typeof tick?.exchange !== 'string' ||
      tick.exchange.trim().toUpperCase() !== base.exchange ||
      !usListing({ currency: tick.currency, exchange: base.exchange, mic_code: base.mic_code }) ||
      !Number.isFinite(tick.price) ||
      tick.price <= 0 ||
      tick.at < base.at ||
      !freshQuote({ at: tick.at, asof: base.asof }, received)
    )
      return false
    publish({ ...base, at: tick.at, price: tick.price, checked: received, stream: true })
    return true
  }

  // Compare request starts, not response times. Counting network latency in
  // the cache TTL silently turned a one-minute poll into a two-minute poll.
  function recent(ticker) {
    const started = attempts.get(ticker)?.at
    const at = now()
    if (started === undefined || at < started || at - started >= minute) return false
    // A clock wake at either bell must not reuse a pre-bell quote.
    const market = session(at)
    return (
      !market?.tradingDay ||
      ![market.opens, market.closes].some((bell) => started < bell && at >= bell)
    )
  }
  function load(ticker, force = false) {
    if (!key || !validTicker(ticker)) return Promise.resolve(null)
    const cached = quote(ticker)
    if (!force && cached && recent(ticker) && !pending.has(ticker)) return Promise.resolve(cached)
    return lookup(ticker, false)
  }

  // Only the explicit chart action may request minute bars. Keep chart data
  // separate from tradable quotes, observed ticks and practice valuations.
  async function bars(ticker, force = false) {
    if (!key || !validTicker(ticker)) return []
    const at = now()
    const market = chartSession(at)
    if (!market?.tradingDay || market.opens + minute > at) return []
    for (const [name, entry] of charts) {
      if (entry.day !== market.day || at < entry.started || at - entry.started >= minute)
        charts.delete(name)
    }
    const cached = force ? null : charts.get(ticker)?.points
    const points = cached ?? (await lookup(ticker, true))
    return points?.slice() ?? []
  }

  function lookup(ticker, chart) {
    const id = chart ? 'bars:' + ticker : ticker
    if (pending.has(id)) return pending.get(id).promise
    if (!available()) {
      status = 'limit'
      return Promise.resolve(null)
    }
    const token = generation
    const at = now()
    sent.push(at)
    // Multiple symbols commonly share a millisecond. Track their issue order
    // separately so rotating a partial batch never favors the first symbols.
    if (!chart) attempts.set(ticker, { at, order: ++sequence })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 9500)
    const promise = Promise.resolve()
      .then(async () => {
        if (generation !== token) return null
        try {
          const options = { signal: controller.signal, now: at, clock: now }
          if (chart) {
            const points = await fetchBars(ticker, key, {
              ...options,
              request: barRequest,
              expected: prices.get(ticker),
            })
            if (generation !== token || controller.signal.aborted || !points.length) return null
            charts.set(ticker, { started: at, day: chartSession(at).day, points })
            return points
          }
          const row = await request(ticker, key, options)
          if (generation !== token) return null
          if (
            controller.signal.aborted ||
            row?.ticker !== ticker ||
            !Number.isFinite(row?.price) ||
            row.price <= 0
          )
            throw Error()
          const received = now()
          const latest = prices.get(ticker)
          if (latest?.stream && latest.at >= row.at && freshQuote(latest, received)) {
            errors.delete(ticker)
            if (received >= resume) status = ''
            return latest
          }
          if (!freshQuote(row, received) || (latest && row.at < latest.at))
            throw Object.assign(Error(), { code: 'stale' })
          // Project only the fields the UI needs. Never expose arbitrary
          // provider payloads or mutate a value held by an open order ticket.
          const value = publish({
            ticker,
            kind: 'personal',
            at: row.at,
            price: row.price,
            asof: row.asof,
            prior: Number.isFinite(row.prior) && row.prior > 0 ? row.prior : null,
            exchange: row.exchange,
            mic_code: row.mic_code,
            checked: received,
          })
          if (received >= resume) status = ''
          return value
        } catch (error) {
          if (generation !== token) return null
          if (error?.code === 'auth') {
            disconnect()
            status = 'auth'
          } else if (error?.code === 'limit') {
            if (!chart) errors.set(ticker, 'limit')
            status = 'limit'
            const delay = Number.isSafeInteger(error.retryMs) ? error.retryMs : 0
            resume = Math.max(resume, now() + Math.max(minute, delay))
          } else if (!chart) {
            errors.set(ticker, error?.code === 'stale' ? 'stale' : 'unavailable')
            if (now() >= resume) status = 'unavailable'
          }
          return null
        } finally {
          if (generation === token) {
            checked = now()
            pending.delete(id)
          }
        }
      })
      .finally(() => clearTimeout(timer))
    pending.set(id, { promise, controller })
    return promise
  }

  async function cycle(tickers, force = false, reserve = 0, { focus, holdings = [] } = {}) {
    if (!key || !tickers.length) return 0
    // Spend credits on new or least recently attempted symbols first, even
    // when the user changes screens or one ticker is repeatedly unavailable.
    // StockPulse covers more ticker formats than the personal quote endpoint.
    // Unsupported names never get an attempt timestamp, so filter them before
    // assigning scarce slots or they will keep winning the next rotation.
    const unique = [...new Set(tickers)].filter(validTicker)
    const inflight = unique.filter((t) => pending.has(t))
    const rows = unique
      .filter((t) => !pending.has(t) && (force || !recent(t)))
      .sort((a, b) => (attempts.get(a)?.order || 0) - (attempts.get(b)?.order || 0))
    // Join requests already made by another view so the caller paints the
    // completed result. Only newly started requests consume the local budget.
    const remaining = available()
    const reserved = Number.isInteger(reserve) ? Math.max(0, reserve) : 0
    const capacity = Math.max(0, remaining - reserved)
    // Keep the active chart or ticket current. Prioritize a rotating group of
    // holdings but leave room for the oldest other requests on a large list.
    const priority = rows.includes(focus) ? [focus] : []
    const owned = new Set(holdings)
    for (const ticker of rows) {
      if (priority.length >= Math.min(3, capacity - 1)) break
      if (ticker !== focus && owned.has(ticker)) priority.push(ticker)
    }
    const ready = [...new Set([...priority, ...rows])].slice(0, capacity)
    if (rows.length && !remaining) status = 'limit'
    const selected = [...inflight, ...ready]
    if (!selected.length) return 0
    const token = generation
    const results = await Promise.all(selected.map((ticker) => load(ticker, force)))
    if (token === generation && results.some((q) => !q) && status !== 'limit')
      status = 'unavailable'
    return results.filter(Boolean).length
  }

  function manual(ticker, text) {
    const q = manualQuote(ticker, text, now())
    if (q) marks.set(ticker, q)
    return q
  }
  function choose(s, verified) {
    const at = now()
    const today = session(at)
    if (!s || !today) return null
    const target = expectedClose(at)
    const close = executable(s, target, verified)
    const day = s.asof
    let q =
      day && day <= target && Number.isFinite(s.price) && s.price > 0
        ? {
            ticker: s.ticker,
            price: s.price,
            asof: day,
            kind: close ? 'close' : 'snapshot',
            at: null,
          }
        : null
    const input = marks.get(s.ticker)
    // An explicit mark remains separate from official data. Retire it when
    // a newer close is available, including a later close that same day.
    if (
      input &&
      input.at <= at &&
      input.asof === today.day &&
      (!q || q.asof < input.asof || (q.asof === input.asof && input.at >= today.closes))
    )
      return input
    const current = quote(s.ticker)
    if (
      current &&
      (!q ||
        current.asof > q.asof ||
        (current.asof === q.asof && !close && current.at === session(current.at)?.closes))
    )
      q = current
    return q
  }
  return {
    load,
    cycle,
    quote,
    info,
    history,
    bars,
    ingest,
    manual,
    choose,
    connect,
    disconnect,
    connected: () => !!key,
    status: () => status,
    clear: (ticker) => (ticker ? marks.delete(ticker) : marks.clear()),
  }
}
