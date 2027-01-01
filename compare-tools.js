import { validDate } from './feed-validation.js'

export const comparePeriods = { '1D': 1, '1W': 5, '1M': 21, '3M': 63, '6M': 126, '1Y': 252 }
export const compareLimit = 5
const ticker = (t) => typeof t === 'string' && /^[A-Z][A-Z0-9-]{0,10}$/.test(t)

// Fragments contain only the chosen horizon and public symbols. Missing
// listings can become available when the latest directory finishes loading.
export function comparisonRoute(route) {
  if (route === 'compare') return { period: '1W', tickers: [] }
  if (typeof route !== 'string' || route.length > 70 || !/^[a-zA-Z0-9/,.-]+$/.test(route))
    return null
  const fields = route.split('/')
  if (fields[0] !== 'compare' || fields.length > 3) return null
  const period = fields[1]?.toUpperCase()
  if (!Object.hasOwn(comparePeriods, period)) return null
  const tickers = fields[2]?.toUpperCase().split(',') ?? []
  if (
    tickers.length > compareLimit ||
    new Set(tickers).size !== tickers.length ||
    tickers.some((t) => !ticker(t) || t === 'SPY')
  )
    return null
  return { period, tickers }
}

export function comparisonHash(symbols, period = '1W') {
  const chosen = [...new Set(symbols.filter((t) => ticker(t) && t !== 'SPY'))].slice(
    0,
    compareLimit,
  )
  return (
    '#compare/' +
    (Object.hasOwn(comparePeriods, period) ? period : '1W') +
    (chosen.length ? '/' + chosen.join(',') : '')
  )
}

export function comparisonLink(base, hash) {
  if (!hash.startsWith('#') || !comparisonRoute(hash.slice(1))?.tickers.length) return null
  const url = new URL(base)
  if (!['http:', 'https:'].includes(url.protocol)) return null
  return url.origin + url.pathname + hash
}

// Use unformatted chart percentages. An empty column signals missing
// history, and is distinct from a genuine zero return.
export function comparisonCSV({ dates, rows, benchmark }) {
  if (!benchmark || !dates.length || !dates.every(validDate) || !rows.some((r) => r.values.length))
    return ''
  const series = [...rows, benchmark]
  if (!series.every((s) => ticker(s.ticker))) return ''
  return [
    ['Date', ...series.map((s) => s.ticker + ' (%)')].join(','),
    ...dates.map((day, i) =>
      [
        day,
        ...series.map(({ values }) => (Number.isFinite(values[i]) ? +values[i].toFixed(6) : '')),
      ].join(','),
    ),
  ].join('\r\n')
}
