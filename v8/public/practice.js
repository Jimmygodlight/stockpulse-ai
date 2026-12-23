// A local, long-only closing-price simulator. Cash, principal and fees use
// integer cents. An order price can retain the feed's sub-cent precision.
export const startingCash = 1_000_000
const ticker = /^[A-Z][A-Z0-9-]{0,10}$/
const goodDay = (day) =>
  typeof day === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(day) &&
  Number.isFinite(Date.parse(day)) &&
  new Date(day).toISOString().startsWith(day)
// Calculate from the decimal quote so a half cent such as 1.005 rounds up.
// Rounding takes place once per amount, after multiplying by share count.
function cents(price, shares) {
  if (!Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(shares) || shares <= 0)
    return null
  const [number, exponent = '0'] = String(price).split('e')
  const [integer, fraction = ''] = number.split('.')
  const shift = Number(exponent) + 2 - fraction.length
  const amount = BigInt(integer + fraction) * BigInt(shares)
  const divisor = 10n ** BigInt(Math.abs(shift))
  const rounded = Number(shift >= 0 ? amount * divisor : (amount + divisor / 2n) / divisor)
  return Number.isSafeInteger(rounded) ? rounded : null
}
export function cost(price, shares) {
  const gross = cents(price, shares)
  if (!Number.isSafeInteger(gross) || gross < 1) return null
  return { gross, fee: Math.round(gross / 2000) }
}
export function maxBuy(price, cash) {
  if (!Number.isFinite(price) || price <= 0 || cash < 1) return 0
  let hi = Math.min(1_000_000_000, Math.floor((cash + 1) / (100 * price)))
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
    typeof name !== 'string' ||
    !ticker.test(name) ||
    !['buy', 'sell'].includes(side) ||
    !Number.isFinite(price) ||
    price <= 0 ||
    !goodDay(date) ||
    date < account.date
  )
    return { error: 'A valid, current close is required.' }
  if (!Number.isSafeInteger(shares) || shares <= 0 || shares > 1_000_000_000)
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
  return { gross, fee, net, balance, basis, pnl: side === 'sell' ? net - basis : null }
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
    account.trades.push({ ticker: name, side, shares, price, date, ...fill })
  }
  return account
}
export function valueAccount(account, quotes, target) {
  let invested = 0,
    basis = 0
  const positions = []
  for (const [name, holding] of account.holdings) {
    const s = quotes[name]
    const available = s && s.asof >= account.date && Number.isFinite(s.price) && s.price > 0
    const mark = available ? cents(s.price, holding.shares) : null
    positions.push({
      ticker: name,
      ...holding,
      mark,
      pnl: mark === null ? null : mark - holding.basis,
      stale: !available || s.asof !== target,
    })
    if (mark === null) invested = null
    else if (invested !== null) invested += mark
    basis += holding.basis
  }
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
    verified === true &&
    goodDay(target) &&
    s.asof === target &&
    Number.isFinite(s.price) &&
    s.price > 0
  )
}
export function receiptCSV(account) {
  const header =
    'date,ticker,side,shares,price_usd,fee_usd,cash_change_usd,realized_pnl_usd,balance_usd'
  return [
    header,
    ...account.trades.map((t) =>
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
      ].join(','),
    ),
  ].join('\r\n')
}
