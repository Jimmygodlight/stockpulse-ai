// Validate JSON before it reaches formatting, sorting or the paper account.
// Never coerce objects, arrays or strings into numbers, dates or identities.
const finite = Number.isFinite
const count = (n) => Number.isSafeInteger(n) && n >= 0
const price = (n) => finite(n) && n > 0
const probability = (n) => finite(n) && n >= 0 && n <= 1
const optional = (value, check) => value == null || check(value)
// The dashboard displays short, single-line labels. Reject control characters
// and directional overrides that could disguise a name or the sign of a value.
const text = (s) =>
  typeof s === 'string' &&
  s.length <= 512 &&
  s.trim().length > 0 &&
  !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(s)

export function validDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    finite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}

const ordered = (day, i, dates) => validDate(day) && (!i || day > dates[i - 1])
export function validCalendar(feed) {
  return (
    Array.isArray(feed?.dates) &&
    feed.dates.length === 253 &&
    feed.dates.every(ordered) &&
    feed.dates.at(-1) === feed.asof
  )
}

export function validIssuer(s) {
  return (
    typeof s?.ticker === 'string' &&
    /^[A-Z][A-Z0-9-]{0,10}$/.test(s.ticker) &&
    text(s.name) &&
    text(s.sector)
  )
}

// The directory and price monitor own these fields. A forecast must never
// supply a displayed one-day move, company valuation or verification flag.
const quoteFields = [
  'day',
  'volume',
  'cap',
  'capAsOf',
  'listed',
  'benchmark',
  'price',
  'kind',
  'stream',
  'at',
]
function validNote(s) {
  if (s.note == null) return s.noteProvider == null
  return (
    ['OpenAI', 'Gemini', 'Research'].includes(s.noteProvider) &&
    text(s.note) &&
    !/[<>]/.test(s.note)
  )
}
function validStock(s) {
  return (
    validIssuer(s) &&
    !quoteFields.some((key) => Object.hasOwn(s, key)) &&
    typeof s.eligible === 'boolean' &&
    [s.score, s.growth, s.roa, s.volatility].every((n) => optional(n, finite)) &&
    [s.win, s.beat].every((n) => (s.eligible ? probability(n) : n === null)) &&
    [s.net, s.excess].every((n) => (s.eligible ? finite(n) : n === null)) &&
    optional(s.filed, validDate) &&
    optional(s.cik, (value) => typeof value === 'string' && /^\d{1,10}$/.test(value)) &&
    optional(s.explanation, text) &&
    validNote(s) &&
    Array.isArray(s.prices) &&
    s.prices.length === 253 &&
    s.prices.every((v) => v === null || price(v)) &&
    price(s.prices.at(-1))
  )
}

const statuses = new Set(['pending', 'unfilled', 'open', 'closed', 'halted'])
function validJournal(paper, pick) {
  return (
    typeof paper.recorded === 'boolean' &&
    typeof paper.halted === 'boolean' &&
    validDate(paper.start) &&
    paper.start <= paper.asof &&
    (paper.halted ? validDate(paper.haltDate) : paper.haltDate === null) &&
    ['loggedDays', 'missingSessions', 'closed', 'open', 'pending', 'unfilled'].every((key) =>
      count(paper[key]),
    ) &&
    price(paper.capital) &&
    finite(paper.nav) &&
    finite(paper.drawdown) &&
    optional(paper.winRate, probability) &&
    [paper.spy, paper.net].every((n) => optional(n, finite)) &&
    Array.isArray(paper.curve) &&
    paper.curve.length > 0 &&
    paper.curve.every(
      (c, i, rows) =>
        validDate(c?.date) &&
        c.date <= paper.asof &&
        (!i || c.date > rows[i - 1].date) &&
        finite(c.value) &&
        finite(c.spy),
    ) &&
    Array.isArray(paper.signals) &&
    paper.signals.length > 0 &&
    paper.signals.every(
      (s) =>
        pick(s) &&
        statuses.has(s.status) &&
        validDate(s.date) &&
        s.date <= paper.asof &&
        validDate(s.entryDate) &&
        s.entryDate > s.date &&
        validDate(s.exitDate) &&
        s.exitDate > s.entryDate &&
        optional(s.entryPrice, price) &&
        optional(s.mark, (n) => finite(n) && n >= 0) &&
        [s.net, s.pnl].every((n) => optional(n, finite)),
    )
  )
}

// Keep the recording limit aligned with v8.feed.MAX_FILING_AGE. A historical
// copy ages against its own cutoff, never against the viewer's current clock.
export const filingAgeLimit = 90
export function validModel(feed) {
  if (
    !validCalendar(feed) ||
    feed.paper?.asof !== feed.asof ||
    !validDate(feed.filingsAsOf) ||
    feed.filingsAsOf >= feed.asof ||
    (feed.paper.recorded &&
      Date.parse(feed.asof) - Date.parse(feed.filingsAsOf) > filingAgeLimit * 86400000) ||
    !text(feed.market?.regime) ||
    typeof feed.market.above200 !== 'boolean' ||
    !optional(feed.market.breadth, probability) ||
    !optional(feed.market.volatility, finite) ||
    !Array.isArray(feed.stocks) ||
    feed.stocks.length !== 503 ||
    !feed.stocks.every(validStock) ||
    feed.stocks.some((s) => s.filed && s.filed > feed.filingsAsOf) ||
    !feed.stocks.some((s) => s.filed === feed.filingsAsOf)
  )
    return false
  const tickers = new Set(feed.stocks.map((s) => s.ticker))
  const pick = (s) =>
    tickers.has(s?.ticker) && probability(s.probability) && finite(s.score) && probability(s.weight)
  return (
    tickers.size === feed.stocks.length &&
    tickers.has('SPY') &&
    Array.isArray(feed.picks) &&
    feed.picks.every(pick) &&
    validJournal(feed.paper, pick)
  )
}

// Only validated numeric values and calendar dates may enter the historical
// comparison table, fee selector and chart. Backtests are optional at startup.
export function validHistory(history) {
  return ['expanded', 'original'].every((key) => {
    const h = history?.[key]
    return (
      count(h?.equities) &&
      h.equities > 0 &&
      Array.isArray(h.dates) &&
      h.dates.length > 0 &&
      h.dates.every(ordered) &&
      [h.v6, h.spy].every(
        (values) =>
          Array.isArray(values) && values.length === h.dates.length && values.every(finite),
      ) &&
      Array.isArray(h.costs) &&
      h.costs.length > 0 &&
      h.costs.every(
        (c) =>
          count(c?.bps) &&
          finite(c.spy) &&
          finite(c.spy_drawdown) &&
          finite(c.v6?.total_return) &&
          finite(c.v6.drawdown),
      ) &&
      count(h.costs[0].v6.stock_trades) &&
      probability(h.costs[0].v6.stock_win_rate) &&
      finite(h.costs[0].v7?.total_return) &&
      finite(h.costs[0].v7.drawdown)
    )
  })
}

// Content-Length can be missing or refer to compressed bytes. Bound the
// decoded stream before parsing JSON and never propagate response fragments.
export async function readJson(response, limit = 32 * 1024 * 1024) {
  const reader = response.body?.getReader()
  if (!reader) throw Error('Invalid feed')
  try {
    if (Number(response.headers.get('content-length')) > limit) throw Error()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let remaining = limit,
      text = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      remaining -= value.byteLength
      if (remaining < 0) throw Error()
      text += decoder.decode(value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } catch {
    reader.cancel().catch(() => {})
    throw Error('Invalid feed')
  } finally {
    reader.releaseLock()
  }
}
