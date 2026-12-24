import { fetchQuote, freshQuote, validKey } from './personal-quotes.js'
import { session } from './session.js'
import { expectedClose } from './freshness.js'
import { executable } from './practice.js'

const minute = 60000
// The client never persists a provider key or sends a portfolio to StockPulse.
// Quotas apply to this tab, across the account monitor and individual tickets.
export function createFeed({ now = Date.now, request = fetchQuote } = {}) {
  let key = '',
    generation = 0,
    next = 0,
    status = '',
    resume = 0
  const pending = new Map(),
    prices = new Map(),
    marks = new Map()
  let sent = []
  function disconnect() {
    key = ''
    generation++
    for (const job of pending.values()) job.controller.abort()
    pending.clear()
    prices.clear()
    next = resume = 0
    status = ''
  }
  function connect(value) {
    if (!validKey(value)) return false
    disconnect()
    key = value
    return true
  }
  function available() {
    sent = sent.filter((at) => now() - at < minute)
    return key && now() >= resume ? Math.max(0, 6 - sent.length) : 0
  }
  function load(ticker, force = false) {
    if (!key) return Promise.resolve(null)
    if (pending.has(ticker)) return pending.get(ticker).promise
    const cached = prices.get(ticker)
    if (
      !force &&
      cached &&
      !cached.stale &&
      now() - cached.checked < minute &&
      freshQuote(cached, now())
    )
      return Promise.resolve(cached)
    if (!available()) {
      status = 'limit'
      return Promise.resolve(null)
    }
    const token = generation
    sent.push(now())
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 9500)
    const promise = Promise.resolve()
      .then(async () => {
        if (generation !== token) return null
        try {
          const row = await request(ticker, key, { signal: controller.signal, now: now() })
          if (generation !== token || controller.signal.aborted) return null
          if (
            !row ||
            row.ticker !== ticker ||
            !freshQuote(row, now()) ||
            !(row.price > 0) ||
            !Number.isFinite(row.price) ||
            (cached && row.at < cached.at)
          )
            throw Error()
          const quote = { ...row, kind: 'personal', checked: now() }
          prices.set(ticker, quote)
          if (status !== 'limit' || now() >= resume) status = ''
          return quote
        } catch (error) {
          if (generation !== token) return null
          if (error?.code === 'auth') {
            disconnect()
            status = 'auth'
          } else if (error?.code === 'limit') {
            status = 'limit'
            resume = now() + minute
          } else if (status !== 'limit') status = 'unavailable'
          if (cached) cached.stale = true
          return null
        } finally {
          clearTimeout(timer)
          if (generation === token) pending.delete(ticker)
        }
      })
      .finally(() => clearTimeout(timer))
    pending.set(ticker, { promise, controller })
    return promise
  }

  async function cycle(tickers, force = false) {
    if (!key || !tickers.length) return
    const rows = [...new Set(tickers)]
    const count = Math.min(rows.length, available())
    if (count === 0) {
      status = 'limit'
      return
    }
    const selected = Array.from({ length: count }, (_, i) => rows[(next + i) % rows.length])
    next = (next + count) % rows.length
    const token = generation
    const results = await Promise.all(selected.map((ticker) => load(ticker, force)))
    if (token === generation && results.some((q) => !q) && status !== 'limit')
      status = 'unavailable'
  }

  function manual(ticker, text) {
    if (!/^(?:\d{1,8}(?:\.\d{1,8})?|\.\d{1,8})$/.test(text) || !(Number(text) > 0)) return null
    const at = now()
    const day = session(at)?.day
    if (!day) return null
    const q = { ticker, kind: 'manual', asof: day, at, price: Number(text) }
    marks.set(ticker, q)
    return q
  }
  function choose(s, verified) {
    const at = now()
    const today = session(at)
    if (!s || !today) return null
    const close = executable(s, expectedClose(at), verified)
    const day = s.asof
    let q =
      day && day <= expectedClose(at) && Number.isFinite(s.price) && s.price > 0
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
    const current = prices.get(s.ticker)
    if (
      current &&
      !current.stale &&
      freshQuote(current, at) &&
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
    manual,
    choose,
    connect,
    disconnect,
    connected: () => !!key,
    status: () => status,
    clear: (ticker) => (ticker ? marks.delete(ticker) : marks.clear()),
  }
}
