import { dateLabel, dollars } from './charts.js'
import {
  executable,
  ledger,
  maxBuy,
  previewTrade,
  receiptCSV,
  startingCash,
  valueAccount,
} from './practice.js'
import { expectedClose } from './freshness.js'

const money = (cents) =>
  cents === null
    ? '—'
    : (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const pnl = (cents) =>
  cents === null
    ? '—'
    : `<span class="${cents > 0 ? 'up' : cents < 0 ? 'down' : ''}">${cents > 0 ? '+' : ''}${money(cents)}</span>`
const quotePrice = (p) =>
  p.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 8 })
const key = 'practice-v1'
const hints = 'Whole shares · 0.05% fee each way · USD'
const colors = ['var(--purple)', 'var(--blue)', '#25ac92', '#e89c39', '#d06ba2', '#6d93e1']
function allocation(cash, values) {
  if (!values.equity) return ''
  const holdings = [...values.positions].sort((a, b) => b.mark - a.mark)
  const slices = holdings.slice(0, 5).map((p) => [p.ticker, p.mark])
  if (holdings.length > 5)
    slices.push(['Other holdings', holdings.slice(5).reduce((s, p) => s + p.mark, 0)])
  slices.push(['Cash', cash])
  let total = 0
  const arcs = []
  const labels = slices.map(([name, cents], i) => {
    const share = (cents / values.equity) * 100
    const color = name === 'Cash' ? 'var(--line)' : colors[i]
    arcs.push(`${color} ${total}% ${total + share}%`)
    total += share
    return `<div><i style="background:${color}"></i>${name}<b>${share.toFixed(1)}%</b></div>`
  })
  return `<aside class="card allocations"><h2>Allocation</h2><div class="weights">
    <div class="wheel" aria-hidden="true" style="background:conic-gradient(${arcs.join(',')})"><div><b>${holdings.length}</b><small>${holdings.length === 1 ? 'Stock' : 'Stocks'}</small></div></div>
    <div class="weight-labels">${labels.join('')}</div></div></aside>`
}

export function createPractice({
  get,
  save,
  modal,
  dlg,
  notify,
  identity,
  quotes,
  verified,
  source,
  icon,
  redraw,
}) {
  let memory = get(key, [])
  let volatile = false
  const latest = () => (volatile ? memory : get(key, memory))
  function commit(expected, receipts) {
    if (JSON.stringify(latest()) !== expected) {
      notify('Your account changed in another tab. Open the ticket again.')
      dlg.close()
      redraw()
      return false
    }
    memory = receipts
    volatile = !save(key, receipts)
    return true
  }

  const controls = (name, sell = false) =>
    `<button type="button" class="practice-button${sell ? ' subtle' : ''}" data-practice="${name}" data-side="${sell ? 'sell' : 'buy'}">${sell ? 'Sell' : 'Buy'}</button>`
  function dashboard() {
    const account = ledger(latest())
    const head = `<div class="heading practice-heading"><div><h1>Practice account</h1>
      <p class="window">Virtual USD · Saved in this browser</p></div>
      <button class="practice-button" data-action="newTrade">${icon('plus')}New practice trade</button></div>`
    if (!account)
      return `<h1>Practice account</h1><p class="empty">Saved practice trades could not be read. <button data-action="resetAccount">Reset practice account</button></p>`
    const byTicker = quotes()
    const target = expectedClose()
    const value = valueAccount(account, byTicker, target)
    const { equity, positions } = value
    const rows = positions
      .map((p) => {
        const s = byTicker[p.ticker]
        return `<tr><td>${s ? `<button data-stock="${p.ticker}">${identity(s)}</button>` : p.ticker}</td>
      <td>${p.shares.toLocaleString('en-US')}</td><td>${dollars(p.basis / (p.shares * 100))}</td>
      <td>${p.mark === null ? '—' : quotePrice(s.price)}${s ? `<small class="prior-date">${dateLabel(s.asof, false)}</small>` : ''}</td>
      <td>${money(p.mark)}</td><td>${pnl(p.pnl)}</td>
      <td>${s ? controls(p.ticker, true) : 'Unavailable'}</td></tr>`
      })
      .join('')
    const portfolio = rows
      ? `<div class="scroll"><table class="positions"><thead><tr><th>Stock</th><th>Shares</th><th>Avg cost</th><th>Close</th><th>Value</th><th>Open P&amp;L</th><th>Trade</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : `<div class="no-positions"><div>${icon('briefcase-business')}</div><h3>${account.trades.length ? 'No open positions' : 'Try a virtual trade'}</h3>
      <p>Search for a stock, choose your share count and review the cost. Practice fills use the last verified closing price.</p>
      <button class="practice-button subtle" data-action="newTrade">${icon('search')}Find a stock</button></div>`
    const log = account.trades.length
      ? `<section class="card trade-log"><div class="card-head"><h2>Trade history</h2>
      <button data-action="receipts" class="reload">${icon('download')}Export CSV</button></div>
      <div class="scroll"><table><thead><tr><th>Stock</th><th>Close date</th><th>Side</th><th>Shares</th><th>Price</th><th>Fee</th><th>Cash change</th><th>Realized P&amp;L</th></tr></thead>
      <tbody>${account.trades
        .reverse()
        .map(
          (t) =>
            `<tr><td>${t.ticker}</td><td>${dateLabel(t.date)}</td><td>${t.side === 'buy' ? 'Buy' : 'Sell'}</td><td>${t.shares}</td><td>${quotePrice(t.price)}</td><td>${money(t.fee)}</td><td>${money(t.net)}</td><td>${pnl(t.pnl)}</td></tr>`,
        )
        .join('')}</tbody></table></div></section>`
      : ''
    return `${head}<div class="practice-layout"><section class="card account-overview">
    <div class="capital"><span>Account value</span><strong>${money(equity)}</strong>
    <div>${pnl(value.pnl)} ${equity === null ? '' : `(${((value.pnl / startingCash) * 100).toFixed(2)}%)`} <span>since start</span></div></div>
    <div class="balances"><div>Cash available<strong>${money(account.cash)}</strong></div>
    <div>Open P&amp;L<strong>${pnl(value.open)}</strong></div><div>Realized P&amp;L<strong>${pnl(account.realized)}</strong></div>
    <div>Fees paid<strong>${money(account.fees)}</strong></div></div></section>
    ${allocation(account.cash, value)}</div>
    ${volatile ? '<p class="practice-warning">Storage unavailable. These changes last until reload.</p>' : ''}
    ${positions.some((p) => p.stale) ? '<p class="practice-warning">Check the close dates below. Older prices may affect account value. Missing prices leave totals blank.</p>' : ''}
    <section class="card holdings"><div class="card-head"><h2>Holdings</h2><span class="badge">Simulated</span></div>${portfolio}</section>
    ${log}
    <div class="practice-foot"><span>Started with ${money(startingCash)}. ${hints}. Average cost includes purchase fees. Open values use available closes before exit fees. No dividends, split adjustments to share counts or real orders. <a href="#portfolio">View the separate model portfolio</a></span>
    ${log ? '<button data-action="resetAccount">Reset account</button>' : ''}</div>`
  }

  function reset() {
    const before = JSON.stringify(latest())
    modal(
      `<h2 id="title">Reset practice account?</h2><p>This removes your personal practice trades and restores ${money(startingCash)} on this device. Your watchlist, alerts and the model journal stay intact.</p><div class="ticket-controls"><button class="reload" data-action="close">Cancel</button><button class="practice-button" id="erase-practice">Reset virtual balance</button></div>`,
      'ticket',
    )
    dlg.querySelector('#erase-practice').onclick = () => {
      if (commit(before, [])) {
        dlg.close()
        redraw()
      }
    }
  }
  function exportLog() {
    const account = ledger(latest())
    if (!account) return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([receiptCSV(account)], { type: 'text/csv' }))
    a.download = 'stockpulse-practice.csv'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  function ticket(name, side = 'buy', amount = 1) {
    const original = quotes()[name]
    if (!original) return
    const s = { ...original }
    const receipts = latest()
    const before = JSON.stringify(receipts)
    const account = ledger(receipts)
    const owned = account?.holdings.get(name)?.shares || 0
    const buying = side === 'buy'
    const title = `<h2 id="title">Practice trade</h2>
      <div class="ticket-symbol">${identity(s)}<div><b>${quotePrice(s.price)}</b><small>${source(s)} · ${dateLabel(s.asof)}</small></div></div>`
    const available = () => {
      const now = quotes()[name]
      return (
        now &&
        executable(now, expectedClose(), verified(now)) &&
        now.price === s.price &&
        now.asof === s.asof
      )
    }
    function blocked(message) {
      modal(
        `${title}<p role="status">${message}</p><div class="ticket-controls"><button class="reload" data-action="close">Close</button><button type="button" class="practice-button" data-action="toPractice">Practice account</button></div>`,
        'ticket',
      )
    }
    if (!account)
      return blocked('Your saved practice account could not be read. Open the account to reset it.')
    if (!available())
      return blocked(
        'This trade needs the latest verified closing price. Check the feed status and try again after the next update.',
      )
    const limit = buying ? maxBuy(s.price, account.cash) : owned
    modal(
      `${title}<div class="switch ticket-side"><button data-practice="${name}" data-side="buy" aria-pressed="${buying}">Buy</button><button data-practice="${name}" data-side="sell" aria-pressed="${!buying}">Sell</button></div>
      <form id="order" novalidate><div class="ticket-line"><label for="shares">Shares</label>
      <small>${buying ? money(account.cash) + ' cash' : owned.toLocaleString('en-US') + ' held'}</small></div>
      <input id="shares" type="number" inputmode="numeric" min="1" step="1" max="${limit}" value="${amount}" autocomplete="off" required>
      <div class="fractions">${[25, 50, 75, 100].map((n) => `<button type="button" data-portion="${n}" ${limit ? '' : 'disabled'}>${n === 100 ? 'Max' : n + '%'}</button>`).join('')}</div>
      <div id="ticket-total" aria-live="polite"></div>
      <p>${hints}. Simulate an immediate fill at the displayed daily close. No real order will be sent.</p>
      <button type="submit" class="practice-button">Review practice ${side}</button></form>`,
      'ticket',
    )
    const form = dlg.querySelector('#order')
    const input = dlg.querySelector('#shares')
    function update() {
      const shares = /^\d+$/.test(input.value) ? Number(input.value) : 0
      const order = { ticker: name, side, shares, price: s.price, date: s.asof }
      const fill = previewTrade(account, order)
      const totals = fill.error
        ? `<p class="ticket-error">${fill.error}</p>`
        : `<div class="ticket-line">Share value<b>${money(fill.gross)}</b></div>
        <div class="ticket-line">Fee<b>${money(fill.fee)}</b></div>
        <div class="ticket-line">${buying ? 'Total cost' : 'Net proceeds'}<b>${money(Math.abs(fill.net))}</b></div>
        <div class="ticket-line">Cash after trade<b>${money(fill.balance)}</b></div>
        ${buying ? '' : `<div class="ticket-line">Realized P&amp;L<b>${pnl(fill.pnl)}</b></div>`}`
      dlg.querySelector('#ticket-total').innerHTML = totals
      dlg.querySelector('button[type="submit"]').disabled = !!fill.error
      return { order, totals, fill }
    }
    input.oninput = update
    form.onclick = (e) => {
      const n = Number(e.target.dataset.portion)
      if (n) {
        input.value = String(Math.max(1, Math.floor((limit * n) / 100)))
        update()
      }
    }
    update()
    input.select?.()
    form.onsubmit = (e) => {
      e.preventDefault()
      const { order, totals, fill } = update()
      if (fill.error) return
      modal(
        `<h2 id="title">Review practice ${side}</h2>
        <div class="ticket-symbol">${identity(s)}<b>${order.shares.toLocaleString('en-US')} × ${quotePrice(s.price)}</b></div>
        ${totals}<p>This simulation uses the ${dateLabel(s.asof)} close. You will ${side} ${order.shares.toLocaleString('en-US')} virtual shares of ${name}. No order goes to a broker.</p>
        <div class="ticket-controls"><button class="reload" id="edit-practice">Edit</button><button class="practice-button" id="fill-practice">Confirm practice ${side}</button></div>`,
        'ticket',
      )
      dlg.querySelector('#edit-practice').onclick = () => ticket(name, side, order.shares)
      dlg.querySelector('#edit-practice').focus()
      dlg.querySelector('#fill-practice').onclick = (e) => {
        e.currentTarget.disabled = true
        if (!available())
          return blocked(
            'Price or feed status changed. Reopen the trade to review a verified close.',
          )
        if (!commit(before, [...receipts, order])) return
        dlg.close()
        redraw()
        notify(
          (buying ? 'Bought ' : 'Sold ') +
            order.shares.toLocaleString('en-US') +
            ' ' +
            name +
            ' · Practice only' +
            (volatile ? ' · Session only' : ''),
        )
      }
    }
  }
  return { dashboard, ticket, reset, exportLog }
}
