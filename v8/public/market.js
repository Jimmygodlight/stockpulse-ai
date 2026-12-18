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
  const date = (v) =>
    typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v))
  if (
    !feed ||
    !Array.isArray(feed.dates) ||
    feed.dates.length !== 253 ||
    !feed.dates.every((v, i, a) => date(v) && (!i || v > a[i - 1])) ||
    feed.dates.at(-1) !== feed.asof ||
    !Array.isArray(feed.stocks) ||
    feed.stocks.length < 3000
  )
    return false
  const seen = new Set()
  for (const s of feed.stocks) {
    if (
      !s ||
      typeof s.ticker !== 'string' ||
      !/^[A-Z][A-Z0-9-]{0,10}$/.test(s.ticker) ||
      s.ticker === 'SPY' ||
      seen.has(s.ticker) ||
      typeof s.name !== 'string' ||
      typeof s.sector !== 'string' ||
      !Number.isFinite(s.day) ||
      s.day <= -1 ||
      ![s.cap, s.volume].every((v) => v === null || (Number.isSafeInteger(v) && v > 0)) ||
      !Array.isArray(s.prices) ||
      s.prices.length > 253 ||
      !s.prices.length ||
      !s.prices.every((p) => Number.isFinite(p) && p > 0) ||
      s.price !== s.prices.at(-1)
    )
      return false
    seen.add(s.ticker)
  }
  return true
}

export function change(s, n = 1) {
  if (n === 1 && Number.isFinite(s.day)) return s.day
  const before = s.prices.at(-n - 1),
    last = s.prices.at(-1)
  return last && before ? last / before - 1 : null
}

export function mergeQuotes(feed, market) {
  const names = new Map(
    feed.stocks.map((s) => [s.ticker, { ...s, model: true, dates: feed.dates, asof: feed.asof }]),
  )
  if (!market) return [...names.values()].map((s) => ({ ...s, day: change(s) }))
  for (const row of market.stocks) {
    const s = names.get(row.ticker)
    let prices = row.prices
    // A single newer Nasdaq close may extend a model chart only if the
    // published prior close matches. Don't draw through unverified splits.
    if (s && market.asof === feed.asof) {
      prices = [...s.prices.slice(0, -1), row.price]
    } else if (
      s &&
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
      dates: market.dates.slice(-prices.length),
      asof: market.asof,
      listed: true,
    }
    names.set(row.ticker, quote)
  }
  return [...names.values()]
}

// Only signed daily moves are classified as gainers and losers. A low forecast
// can still be positive, so compare the tails without assigning a direction.
export function movers(stocks, forecast, minCap = 0) {
  const ranked = []
  for (const stock of stocks) {
    if (stock.ticker === 'SPY' || (stock.cap || 0) < minCap) continue
    const value = forecast ? stock.net : stock.day
    if (!Number.isFinite(value) || (!forecast && Math.abs(value) < 0.00005)) continue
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
