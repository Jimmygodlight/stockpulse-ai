import { session } from './session.js'

// A local, long-only simulator. Cash, principal and fees use
// integer cents. An order price can retain the feed's sub-cent precision.
export const startingCash = 1_000_000
const shareLimit = 1_000_000_000
const legacyFields = ['ticker', 'side', 'shares', 'price', 'date']
const timedFields = [...legacyFields, 'kind', 'asof', 'at', 'placed']
const validPrice = (price) =>
  Number.isFinite(price) && price > 0 && price <= Number.MAX_SAFE_INTEGER / 100
const ticker = /^[A-Z][A-Z0-9-]{0,10}$/
const goodDay = (day) =>
  typeof day === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(day) &&
  Number.isFinite(Date.parse(day)) &&
  new Date(day).toISOString().startsWith(day)

const ny = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
function easternDay(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 8.64e15) return ''
  const parts = Object.fromEntries(ny.formatToParts(ms).map(({ type, value }) => [type, value]))
  return parts.year + '-' + parts.month + '-' + parts.day
}
const onDay = (ms, day) => day === easternDay(ms)
const intraday = (q) => q.kind === 'manual' || q.kind === 'personal'
function validQuote(q) {
  if (!q || !goodDay(q.asof) || !validPrice(q.price)) return false
  if (intraday(q)) return onDay(q.at, q.asof)
  return (
    (q.kind === undefined || q.kind === 'close' || q.kind === 'snapshot') &&
    (q.at == null || onDay(q.at, q.asof))
  )
}
function validTimes(order, previous) {
  // Old receipts recorded a close date only. New orders have two clocks:
  // the time the user traded, and the date/time of the underlying price.
  // Legacy receipts can only precede the first timestamped order. Otherwise
  // inserting one could reset the placement clock during replay.
  if (order.kind === undefined)
    return (
      !previous?.kind &&
      order.placed === undefined &&
      order.asof === undefined &&
      order.at === undefined
    )
  return (
    validQuote(order) &&
    onDay(order.placed, order.date) &&
    order.placed >= (previous?.placed ?? 0) &&
    order.asof <= order.date &&
    (order.at == null || order.at <= order.placed)
  )
}
// Calculate from the decimal quote so a half cent such as 1.005 rounds up.
// Rounding takes place once per amount, after multiplying by share count.
// The scenario view supplies an integer percentage of the original quote.
// Apply it before rounding, with the same precision as an ordinary position.
export function positionCents(price, shares, percent = 100) {
  if (!Number.isSafeInteger(percent) || percent < 0) return null
  if (!validPrice(price) || !Number.isSafeInteger(shares) || shares <= 0) return null
  const [number, exponent = '0'] = String(price).split('e')
  const [integer, fraction = ''] = number.split('.')
  const shift = Number(exponent) - fraction.length
  const amount = BigInt(integer + fraction) * BigInt(shares) * BigInt(percent)
  const divisor = 10n ** BigInt(Math.abs(shift))
  const rounded = Number(shift >= 0 ? amount * divisor : (amount + divisor / 2n) / divisor)
  return Number.isSafeInteger(rounded) ? rounded : null
}
export function cost(price, shares) {
  if (!Number.isSafeInteger(shares) || shares > shareLimit) return null
  const gross = positionCents(price, shares)
  if (!Number.isSafeInteger(gross) || gross < 1) return null
  return { gross, fee: Math.round(gross / 2000) }
}
export function maxBuy(price, cash) {
  if (!validPrice(price) || !Number.isSafeInteger(cash) || cash < 1) return 0
  let hi = Math.min(shareLimit, Math.floor((cash + 1) / (100 * price)))
  let lo = 0
  while (hi > lo) {
    const q = Math.ceil((lo + hi) / 2)
    const p = cost(price, q)
    if (p && p.gross + p.fee > cash) hi = q - 1
    else lo = q
  }
  return cost(price, lo) ? lo : 0
}

export function previewTrade(account, order) {
  const { ticker: name, side, shares, price, date } = order || {}
  if (
    !account ||
    !order ||
    !legacyFields.every((field) => Object.hasOwn(order, field)) ||
    typeof name !== 'string' ||
    !ticker.test(name) ||
    !['buy', 'sell'].includes(side) ||
    !validPrice(price) ||
    !goodDay(date) ||
    date < account.date ||
    !validTimes(order, account.trades.at(-1))
  )
    return { error: 'Check the price and trade time, then reopen the practice ticket.' }
  if (!Number.isSafeInteger(shares) || shares <= 0 || shares > shareLimit)
    return { error: 'Enter a positive whole number of shares, up to one billion.' }
  const amounts = cost(price, shares)
  if (!amounts) return { error: 'Choose a trade value of at least one cent within your balance.' }
  const { gross, fee } = amounts
  const position = account.holdings.get(name)
  if (side === 'sell' && shares > (position?.shares || 0))
    return { error: 'You can only sell shares held in this practice account.' }
  const net = (side === 'buy' ? -gross : gross) - fee
  const balance = account.cash + net
  if (balance < 0)
    return { error: 'Insufficient practice cash after fees. Reduce the share count.' }
  if (!Number.isSafeInteger(balance)) return { error: 'Trade value is too large.' }
  const basis =
    side === 'sell'
      ? Number(
          (BigInt(position.basis) * BigInt(shares) + BigInt(position.shares) / 2n) /
            BigInt(position.shares),
        )
      : 0
  const pnl = side === 'sell' ? net - basis : null
  // Cash plus all outstanding cost bases equals initial cash plus realized
  // gains. Check this aggregate even if the individual balance still fits.
  if (
    !Number.isSafeInteger(account.fees + fee) ||
    !Number.isSafeInteger(startingCash + account.realized + (pnl ?? 0)) ||
    (side === 'buy' && !Number.isSafeInteger((position?.shares ?? 0) + shares))
  )
    return { error: 'Trade value is too large.' }
  return { gross, fee, net, balance, basis, pnl }
}

// Replay the validated receipts instead of trusting a saved balance.
export function ledger(receipts) {
  if (!Array.isArray(receipts)) return null
  const account = {
    cash: startingCash,
    holdings: new Map(),
    realized: 0,
    fees: 0,
    trades: [],
    date: '',
  }
  for (const receipt of receipts) {
    const fill = previewTrade(account, receipt)
    if (fill.error) return null
    const { ticker: name, side, price, shares, date } = receipt
    const current = account.holdings.get(name) || { shares: 0, basis: 0 }
    const quantity = current.shares + (side === 'buy' ? shares : -shares)
    if (!quantity) account.holdings.delete(name)
    else
      account.holdings.set(name, {
        shares: quantity,
        basis: current.basis - (side === 'buy' ? fill.net : fill.basis),
      })
    account.date = date
    account.fees += fill.fee
    account.realized += fill.pnl || 0
    account.cash = fill.balance
    const { kind, asof, at, placed } = receipt
    const details = kind ? { kind, asof, at: at ?? null, placed } : {}
    account.trades.push({ ticker: name, side, shares, price, date, ...details, ...fill })
  }
  return account
}

const format = 'stockpulse-practice'
const byteLimit = 2 * 1024 * 1024
const tradeLimit = 10_000
function exactKeys(value, keys) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

// Only save the inputs to ledger(). Never serialize storage, feed state,
// arbitrary extra fields or derived values such as balances and fees.
export function practiceBackup(receipts) {
  if (!Array.isArray(receipts) || !receipts.length || receipts.length > tradeLimit) return null
  const book = ledger(receipts)
  if (!book) return null
  const trades = book.trades.map((trade) =>
    Object.fromEntries((trade.kind ? timedFields : legacyFields).map((key) => [key, trade[key]])),
  )
  const json = JSON.stringify({ format, version: 1, trades })
  // All allowed receipt fields contain ASCII only.
  return json.length <= byteLimit ? json : null
}

export async function readPracticeBackup(file, now = Date.now()) {
  if (
    !file ||
    typeof file.name !== 'string' ||
    !/\.json$/i.test(file.name) ||
    !Number.isSafeInteger(file.size) ||
    file.size < 1 ||
    file.size > byteLimit
  )
    return null
  try {
    const bytes = await file.arrayBuffer()
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== file.size) return null
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (
      !exactKeys(data, ['format', 'version', 'trades']) ||
      data.format !== format ||
      data.version !== 1 ||
      !Array.isArray(data.trades) ||
      !data.trades.length ||
      data.trades.length > tradeLimit
    )
      return null
    for (const trade of data.trades) {
      const fields = trade?.kind === undefined ? legacyFields : timedFields
      if (!exactKeys(trade, fields) || trade.placed > now) return null
    }
    const book = ledger(data.trades)
    return book && book.date <= easternDay(now) ? data.trades : null
  } catch {
    return null
  }
}

// Tickets and account values must break ties at the same closing bell.
// A manual mark at the bell takes precedence over a verified close, and a
// personal closing tick takes precedence over an unverified snapshot.
export function coversPrice(previous, quote) {
  const day = previous.asof ?? previous.date
  if (quote.asof !== day) return quote.asof > day
  if (intraday(previous) && intraday(quote)) return quote.at >= previous.at
  if (!intraday(previous) && !intraday(quote)) return true
  const timed = intraday(quote) ? quote : previous
  const daily = intraday(quote) ? previous : quote
  const market = session(timed.at)
  const preferTimed =
    market?.tradingDay &&
    (timed.at > market.closes ||
      (timed.at === market.closes && (timed.kind === 'manual' || daily.kind === 'snapshot')))
  return intraday(quote) ? preferTimed : !preferTimed
}

function positionQuote(last, quote) {
  // A fill in another stock must not move this holding's valuation cutoff.
  if (validQuote(quote) && quote.ticker === last.ticker && coversPrice(last, quote)) return quote
  if (!last.kind) return null
  return { ticker: last.ticker, price: last.price, kind: 'fill', asof: last.asof, at: last.at }
}

export function valueAccount(account, quotes, target) {
  let invested = 0,
    basis = 0
  const positions = []
  const latest = new Map()
  for (const trade of account.trades) latest.set(trade.ticker, trade)
  for (const [name, holding] of account.holdings) {
    const quote = positionQuote(latest.get(name), quotes[name])
    const mark = quote ? positionCents(quote.price, holding.shares) : null
    positions.push({
      ticker: name,
      ...holding,
      quote,
      mark,
      pnl: mark === null ? null : mark - holding.basis,
      stale:
        mark === null ||
        !target ||
        quote.kind === 'fill' ||
        quote.kind === 'snapshot' ||
        quote.stale === true ||
        (intraday(quote) ? quote.asof < target : quote.asof !== target),
    })
    if (mark === null) invested = null
    else if (invested !== null) invested += mark
    basis += holding.basis
  }
  // A group of individually representable marks can still overflow the
  // combined account. Keep individual marks and suppress inaccurate totals.
  if (invested !== null && !Number.isSafeInteger(account.cash + invested)) invested = null
  const equity = invested === null ? null : account.cash + invested
  return {
    positions,
    invested,
    equity,
    open: invested === null ? null : invested - basis,
    pnl: equity === null ? null : equity - startingCash,
  }
}
export function executable(s, target, verified) {
  return (
    !!s &&
    (s.kind === undefined || s.kind === 'close') &&
    !s.stale &&
    verified === true &&
    goodDay(target) &&
    s.asof === target &&
    validPrice(s.price)
  )
}
export function receiptCSV(account) {
  // Rebuild the typed rows at this boundary as well. Never interpolate
  // arbitrary metadata or caller-supplied computed cells into a spreadsheet.
  const book = ledger(account?.trades)
  if (!book) return null
  const extended = book.trades.some((t) => t.kind)
  const header =
    'date,ticker,side,shares,price_usd,fee_usd,cash_change_usd,realized_pnl_usd,balance_usd' +
    (extended ? ',kind,asof,quote_time_utc,placed_utc' : '')
  const iso = (ms) => (ms == null ? '' : new Date(ms).toISOString())
  return [
    header,
    ...book.trades.map((t) =>
      [
        t.date,
        t.ticker,
        t.side,
        t.shares,
        t.price,
        (t.fee / 100).toFixed(2),
        (t.net / 100).toFixed(2),
        t.pnl === null ? '' : (t.pnl / 100).toFixed(2),
        (t.balance / 100).toFixed(2),
        ...(extended ? [t.kind ?? 'close', t.asof ?? t.date, iso(t.at), iso(t.placed)] : []),
      ].join(','),
    ),
  ].join('\r\n')
}
