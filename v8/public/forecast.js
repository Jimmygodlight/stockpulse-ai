import { session } from './session.js'

const horizon = 40

// Match v8.paper. The next open is day one. Fixed UTC afternoon anchors
// keep the New York calendar day unchanged across daylight saving changes.
export function forecastWindow(asof) {
  if (typeof asof !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(asof)) return null
  let at = Date.parse(asof + 'T17:00:00Z')
  const cutoff = session(at)
  if (!cutoff?.tradingDay || cutoff.day !== asof) return null
  let entryDate, exitDate
  for (let remaining = horizon; remaining > 0;) {
    at += 86_400_000
    const next = session(at)
    if (!next) return null
    if (!next.tradingDay) continue
    entryDate ??= next.day
    exitDate = next.day
    remaining--
  }
  return { entryDate, exitDate }
}

// Illustrative sensitivity only. Recent daily volatility is not a fitted
// forecast error distribution, so this range carries no coverage probability.
export function scenarioRange(stock) {
  if (stock?.eligible !== true) return null
  const { net, volatility } = stock
  if (!Number.isFinite(net) || net < -1 || !Number.isFinite(volatility) || volatility <= 0)
    return null
  const width = volatility * Math.sqrt(horizon / 252)
  if (!Number.isFinite(net + width)) return null
  return { low: Math.max(-1, net - width), high: net + width }
}

// Use the original model row. A merged listing can include later prices.
// These are overlapping close-to-close moves before costs, not simulated fills.
export function historicalRange(stock) {
  const prices = stock?.prices
  if (!Array.isArray(prices) || prices.length !== 253) return null
  const moves = []
  for (let i = 0; i < prices.length; i++) {
    if (!Number.isFinite(prices[i]) || prices[i] <= 0) return null
    if (i < horizon) continue
    const move = prices[i] / prices[i - horizon] - 1
    if (!Number.isFinite(move)) return null
    moves.push(move)
  }
  moves.sort((a, b) => a - b)
  function quantile(q) {
    const position = (moves.length - 1) * q
    const i = Math.floor(position)
    return moves[i] + (position - i) * (moves[i + 1] - moves[i])
  }
  return { low: quantile(0.1), high: quantile(0.9), count: moves.length }
}

// v8.feed._explain reports the two largest contributions to the ranking
// score. Only use its known labels and directions, never arbitrary feed text.
const effect = {
  adds: 'raised',
  subtracts: 'lowered',
  'has little effect': 'had little effect on',
}
export function signalDrivers(stock) {
  if (stock?.eligible !== true || typeof stock.explanation !== 'string') return []
  const reasons = []
  for (const sentence of stock.explanation.split('. ', 2)) {
    const match =
      /^(Price trend|Revenue growth|Financial quality) (adds|subtracts|has little effect) /.exec(
        sentence,
      )
    if (!match) continue
    const [, label, action] = match
    const growth = stock.growth
    const detail =
      label === 'Revenue growth' && Number.isFinite(growth)
        ? ' (' + (growth > 0 ? '+' : '') + (growth * 100).toFixed(1) + '% year over year)'
        : ''
    reasons.push(label + detail + ' ' + effect[action] + ' the ranking score.')
  }
  return reasons
}
