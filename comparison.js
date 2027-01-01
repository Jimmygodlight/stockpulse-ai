import { compareLimit, comparePeriods } from './compare-tools.js'
import { validDate } from './feed-validation.js'

// A newer stock quote can still cover the entire SPY window. Match by
// session date so its later close never appears on SPY's last trading day.
function performance(stock, dates, benchmark) {
  const { ticker, dates: calendar, prices, asof } = stock
  if (
    !Array.isArray(calendar) ||
    !Array.isArray(prices) ||
    calendar.length !== prices.length ||
    calendar.length < dates.length ||
    calendar.at(-1) !== asof
  )
    return null

  const closes = []
  for (let i = 0; i < calendar.length; i++) {
    const day = calendar[i]
    if (!validDate(day) || (i > 0 && day <= calendar[i - 1])) return null
    if (day !== dates[closes.length]) continue
    if (!Number.isFinite(prices[i]) || prices[i] <= 0) return null
    closes.push(prices[i])
  }
  if (closes.length !== dates.length) return null

  // Chart values use percentage points. Keep summary metrics as fractions.
  const start = closes[0]
  let peak = start,
    drawdown = 0
  const values = []
  for (const close of closes) {
    peak = Math.max(peak, close)
    drawdown = Math.min(drawdown, (close - peak) / peak)
    const value = ((close - start) / start) * 100
    if (!Number.isFinite(value)) return null
    values.push(value)
  }
  const close = closes.at(-1)
  const change = (close - start) / start
  const gap = benchmark ? change - benchmark.change : 0
  return { ticker, values, change, drawdown, gap, close }
}

export function compareCloses(stocks, spy, sessions) {
  const dates =
    Object.values(comparePeriods).includes(sessions) &&
    spy?.ticker === 'SPY' &&
    Array.isArray(spy.dates) &&
    spy.dates.length > sessions
      ? spy.dates.slice(-sessions - 1)
      : []
  const benchmark = dates.length ? performance(spy, dates) : null
  const seen = new Set(['SPY'])
  const rows = []
  for (const stock of Array.isArray(stocks) ? stocks : []) {
    const ticker = stock?.ticker
    if (typeof ticker !== 'string' || !/^[A-Z][A-Z0-9-]{0,10}$/.test(ticker) || seen.has(ticker))
      continue
    seen.add(ticker)
    const row = benchmark && performance(stock, dates, benchmark)
    rows.push(row ?? { ticker, values: [], change: null, drawdown: null, gap: null, close: null })
    if (rows.length === compareLimit) break
  }
  return { dates: benchmark ? dates : [], rows, benchmark }
}
