// Quotes and model decisions can arrive at different times. Never assign a
// model score to a new symbol, or mix two sessions in the same mover ranking.
const aliases = {
  SPCX: 'spacex space x',
  GOOG: 'google youtube',
  GOOGL: 'google youtube',
  META: 'facebook instagram whatsapp',
  XYZ: 'square block',
  MSTR: 'microstrategy',
  CART: 'instacart',
  GME: 'gamestop',
  TSLA: 'tesla',
  BRK: 'berkshire hathaway',
  TSM: 'tsmc',
  HOOD: 'robinhood',
  NVDA: 'nvidia',
  PLTR: 'palantir',
  RKLB: 'rocket lab',
  ARM: 'arm holdings',
  SKHY: 'sk hynix',
}
const normalize = (key) =>
  key
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
export function matches(stock, text) {
  const key = normalize(text)
  if (!key) return !text.trim()
  return (
    normalize(stock.ticker).includes(key) ||
    normalize(stock.name).includes(key) ||
    normalize(aliases[stock.ticker] || '').includes(key)
  )
}

export function relevance(stock, text) {
  const key = normalize(text)
  const ticker = normalize(stock.ticker)
  if (ticker === key) return 0
  if (normalize(aliases[stock.ticker] || '').includes(key) && key.length > 2) return 1
  if (ticker.startsWith(key)) return 2
  if (normalize(stock.name).startsWith(key)) return 3
  return 4
}

export function validMarket(feed) {
  const backup = feed?.provider === 'yahoo'
  const date = (v) =>
    typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v))
  if (
    !feed ||
    (feed.provider != null && !backup) ||
    (backup && (!date(feed.metadataAsOf) || feed.metadataAsOf > feed.asof)) ||
    !Array.isArray(feed.dates) ||
    feed.dates.length !== 253 ||
    !feed.dates.every((v, i, a) => date(v) && (!i || v > a[i - 1])) ||
    feed.dates.at(-1) !== feed.asof ||
    !Array.isArray(feed.stocks) ||
    feed.stocks.length < 3000
  )
    return false
  const seen = new Set()
  let ranked = 0
  for (const s of feed.stocks) {
    if (
      !s ||
      typeof s.ticker !== 'string' ||
      !/^[A-Z][A-Z0-9-]{0,10}$/.test(s.ticker) ||
      s.ticker === 'SPY' ||
      seen.has(s.ticker) ||
      typeof s.name !== 'string' ||
      typeof s.sector !== 'string' ||
      !(
        (Number.isFinite(s.day) && s.day > -1) ||
        (backup && s.day === null && s.prices?.length === 1)
      ) ||
      (s.asof !== undefined &&
        (!backup || !date(s.asof) || s.asof >= feed.asof || s.prices?.length !== 1)) ||
      ![s.cap, s.volume].every((v) => v === null || (Number.isSafeInteger(v) && v > 0)) ||
      !Array.isArray(s.prices) ||
      s.prices.length > 253 ||
      !s.prices.length ||
      !s.prices.every((p) => Number.isFinite(p) && p > 0) ||
      s.price !== s.prices.at(-1)
    )
      return false
    if (!s.asof && Number.isFinite(s.day)) ranked++
    seen.add(s.ticker)
  }
  return !backup || ranked >= Math.max(3000, feed.stocks.length * 0.95)
}

export function change(s, n = 1) {
  if (n === 1 && (s.day === null || Number.isFinite(s.day))) return s.day
  const before = s.prices.at(-n - 1),
    last = s.prices.at(-1)
  return last && before ? last / before - 1 : null
}

// The ETF is independent of both the Nasdaq equity universe and the model
// journal. An unavailable benchmark must not invalidate stock quotes.
function validBenchmark(chart, market) {
  return (
    chart?.ticker === 'SPY' &&
    chart.provider === 'yahoo' &&
    chart.asof === market?.asof &&
    Array.isArray(market?.dates) &&
    market.dates.length === 253 &&
    Array.isArray(chart.dates) &&
    chart.dates.length === market.dates.length &&
    chart.dates.at(-1) === chart.asof &&
    chart.dates.every((v, i) => v === market.dates[i]) &&
    Array.isArray(chart.prices) &&
    chart.prices.length === chart.dates.length &&
    chart.prices.every((v) => Number.isFinite(v) && v > 0) &&
    (chart.volatility == null || (Number.isFinite(chart.volatility) && chart.volatility >= 0))
  )
}

export function carryBenchmark(candidate, saved) {
  if (
    !candidate ||
    candidate.asof !== saved?.asof ||
    validBenchmark(candidate.benchmark, candidate) ||
    !validBenchmark(saved?.benchmark, candidate) ||
    !validBenchmark(saved?.benchmark, saved)
  )
    return candidate
  return { ...candidate, benchmark: saved.benchmark }
}

export function mergeQuotes(feed, market) {
  const names = new Map(
    feed.stocks.map((s) => [
      s.ticker,
      {
        ...s,
        price: s.prices.at(-1),
        day: change(s),
        model: true,
        dates: feed.dates,
        asof: feed.asof,
      },
    ]),
  )
  if (!market) return [...names.values()]
  const spy = names.get('SPY')
  const chart = market.benchmark
  if (spy && market.asof > feed.asof && validBenchmark(chart, market)) {
    // Replace the entire adjusted series to handle a dividend or revision.
    // Never import model fields from the separate display-only chart.
    names.set('SPY', {
      ...spy,
      listed: false,
      benchmark: true,
      dates: chart.dates,
      asof: chart.asof,
      prices: chart.prices,
      price: chart.prices.at(-1),
      day: change({ prices: chart.prices }),
      volatility: chart.volatility ?? null,
    })
  }
  for (const row of market.stocks) {
    const s = names.get(row.ticker)
    const asof = row.asof || market.asof
    const capAsOf = market.metadataAsOf || market.asof
    // A directory can arrive late or lack a traded close for one symbol.
    // Keep its company metadata without losing newer Yahoo research prices.
    if (s && asof < feed.asof) {
      names.set(row.ticker, { ...s, listed: true, cap: row.cap, capAsOf, volume: null })
      continue
    }
    let prices = row.prices
    // A single newer market close may extend a model chart only if the
    // published prior close matches. Don't draw through unverified splits.
    if (s && asof === feed.asof) {
      prices = [...s.prices.slice(0, -1), row.price]
    } else if (
      s &&
      !row.asof &&
      Number.isFinite(row.day) &&
      market.dates.at(-2) === feed.asof &&
      Math.abs(row.price / (1 + row.day) - s.prices.at(-1)) <= Math.max(0.015, row.price * 0.00002)
    ) {
      prices = [...s.prices.slice(1), row.price]
    }
    const { ticker, day, price, volume, cap } = row
    const quote = {
      ...s,
      ticker,
      day,
      price,
      volume,
      cap,
      prices,
      name: s?.name || row.name,
      sector: s?.sector || row.sector,
      dates: row.asof ? [row.asof] : market.dates.slice(-prices.length),
      asof,
      capAsOf,
      listed: true,
    }
    names.set(row.ticker, quote)
  }
  return [...names.values()]
}

// Only signed daily moves are classified as gainers and losers. A low forecast
// can still be positive, so compare the tails without assigning a direction.
export function movers(stocks, forecast, minCap = 0, sessionDate) {
  const ranked = []
  for (const stock of stocks) {
    if (!forecast && sessionDate && stock.asof !== sessionDate) continue
    if (stock.ticker === 'SPY' || (stock.cap || 0) < minCap) continue
    const value = forecast ? stock.net : stock.day
    if (!Number.isFinite(value) || (!forecast && value === 0)) continue
    ranked.push({ stock, value })
  }
  ranked.sort((a, b) => b.value - a.value || a.stock.ticker.localeCompare(b.stock.ticker))
  if (forecast) {
    const mid = Math.ceil(ranked.length / 2)
    return { highest: ranked.slice(0, mid), lowest: ranked.slice(mid).reverse() }
  }
  return {
    highest: ranked.filter((r) => r.value > 0),
    lowest: ranked.filter((r) => r.value < 0).sort((a, b) => a.value - b.value),
  }
}
