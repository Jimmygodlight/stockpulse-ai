import { requestDownload } from './download.js'
import { canRelay } from './quote-channel.js'
import { createFeed, manualQuote } from './practice-feed.js'
import { validTicker } from './personal-quotes.js'
import { holdingsBoard, mountIntraday } from './intraday.js'
import { session } from './session.js'
import { dateLabel, dollars } from './charts.js'
import {
  ledger,
  maxBuy,
  positionCents,
  practiceBackup,
  previewTrade,
  readPracticeBackup,
  receiptCSV,
  startingCash,
  valueAccount,
} from './practice.js?v=42'
import { expectedClose, nextClose } from './freshness.js'

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const sharePrice = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 8,
})
const money = (cents) => (cents === null ? '—' : currency.format(cents / 100))
const pnl = (cents) =>
  cents === null
    ? '—'
    : `<span class="${cents > 0 ? 'up' : cents < 0 ? 'down' : ''}">${cents > 0 ? '+' : ''}${money(cents)}</span>`
const quotePrice = (p) => sharePrice.format(p)
const tradesPerPage = 25
function percent(amount, base) {
  const fraction = (100 * amount) / base
  return fraction.toFixed(fraction && Math.abs(fraction) < 0.005 ? 4 : 2) + '%'
}
export const practiceStorageKey = 'practice-v1'
const bellTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: 'numeric',
  minute: '2-digit',
})
const hints = 'Whole shares · 0.05% fee each way · USD'
const colors = ['var(--purple)', 'var(--blue)', '#25ac92', '#e89c39', '#d06ba2', '#6d93e1']
const priceMoves = [-20, -10, -5, 5, 10, 20]

function scenarioResult({ equity, positions }, ticker, move) {
  const unavailable = 'Account value is too large to preview.'
  if (equity === null) {
    const missing = positions.filter((p) => p.mark === null)
    if (!missing.length) return unavailable
    const names = missing
      .slice(0, 3)
      .map((p) => p.ticker)
      .join(', ')
    return `Missing prices for ${names}${missing.length > 3 ? ` and ${missing.length - 3} more` : ''}. All holdings need a price to preview account value.`
  }
  let projected = equity
  for (const p of positions) {
    if (ticker && p.ticker !== ticker) continue
    const mark = positionCents(p.quote.price, p.shares, 100 + move)
    if (!Number.isSafeInteger(mark)) return unavailable
    projected += mark - p.mark
    if (!Number.isSafeInteger(projected)) return unavailable
  }
  const change = projected - equity
  const impact = equity ? (change > 0 ? '+' : '') + percent(change, equity) : '—'
  return `<div class="balances"><div>Current value<strong>${money(equity)}</strong></div>
    <div>Scenario value<strong>${money(projected)}</strong></div>
    <div>Dollar change<strong>${pnl(change)}</strong></div>
    <div>Account impact<strong>${impact}</strong></div></div>`
}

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
  closingStatus = () => ({ online: true }),
  source,
  icon,
  redraw,
  feed = createFeed(),
  monitor,
}) {
  let memory = []
  let volatile = false
  let persistedBeforeFailure
  const stored = () => get(practiceStorageKey, [])
  const latest = () => (volatile ? memory : stored())
  const diverged = () => volatile && JSON.stringify(stored()) !== persistedBeforeFailure
  function commit(expected, receipts, restoring = false) {
    if (JSON.stringify(latest()) !== expected) {
      notify('Your account changed in another tab. Review it and try again.')
      dlg.close()
      redraw()
      return false
    }
    // Resume saving session trades only if the original stored book is
    // unchanged. Never replace a session-only book with an imported one.
    const saved = !(restoring && volatile) && !diverged() && save(practiceStorageKey, receipts)
    if (restoring && !saved) {
      notify('Storage unavailable. Your practice account is unchanged.')
      dlg.close()
      return false
    }
    if (saved) persistedBeforeFailure = undefined
    else if (!volatile) persistedBeforeFailure = expected
    memory = saved ? [] : receipts
    volatile = !saved
    return true
  }

  let panel,
    lastPaint,
    attempt = 0,
    connecting = false,
    refreshTicket
  const account = () => ledger(latest())
  const symbols = () => [...(account()?.holdings.keys() || [])]
  const selected = (name) => {
    const s = quotes()[name]
    return s && feed.choose(s, verified(s))
  }
  const tradeTime = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    second: '2-digit',
    hour: 'numeric',
    minute: '2-digit',
  })
  const et = (at) => tradeTime.format(at) + ' ET'
  const stamp = (q) => dateLabel(q.asof || q.date, false) + (q.at ? ' · ' + et(q.at) : '')
  const tag = (q) =>
    ({
      fill: 'Last fill',
      close: 'Close',
      snapshot: 'Saved close',
      personal: q.stream ? 'Stream' : 'Twelve Data',
      manual: 'Manual',
    })[q.kind] || 'Close'
  // Describe the marks actually used in the total. A connection alone says
  // nothing about which symbols received a usable intraday quote.
  function valueLabel(positions) {
    if (!positions.length) return 'Cash only'
    if (positions.some((p) => p.mark === null)) return 'Missing prices'
    const q = positions[0].quote
    if (positions.some((p) => p.quote.kind !== q.kind || p.quote.asof !== q.asof))
      return 'Mixed prices'
    if (q.kind === 'manual') return 'Manual price' + (positions.length > 1 ? 's' : '')
    if (q.kind === 'personal') return 'Intraday quotes'
    const label = q.kind === 'close' ? 'Daily close' : tag(q)
    return label + ' · ' + dateLabel(q.asof, false)
  }
  function dailyNote(positions, status) {
    if (!status.online) return 'Offline. Closing prices will be checked when you reconnect.'
    if (status.checking) return 'Checking published closes…'
    if (!positions.length) return 'Daily closing prices update automatically. No key needed.'
    if (positions.every((p) => p.quote?.kind === 'manual'))
      return 'Your account uses the prices you entered.'
    const latest = expectedClose()
    const pending =
      latest &&
      positions.some((p) => !p.quote || (p.quote.kind !== 'manual' && p.quote.asof < latest))
    const bell = nextClose()
    const label = pending
      ? 'Waiting for the ' + dateLabel(latest, false) + ' close'
      : bell
        ? 'Next market close · ' +
          dateLabel(bell.day, false) +
          ' at ' +
          bellTime.format(bell.closes) +
          ' ET'
        : 'Daily closing prices'
    const check = status.checked ? ' Last check · ' + et(status.checked) + '.' : ''
    return `<b>${label}</b>P&amp;L updates after publication. Checks every 5 min while visible.${check}`
  }
  function feedNote(positions, status) {
    const code = feed.status()
    if (code === 'auth') return 'Key rejected. Reconnect to use automatic prices.'
    if (code === 'limit') return 'Quote limit reached. Check the source on each position.'
    if (!feed.connected()) return dailyNote(positions, status)
    if (code === 'unavailable')
      return 'Some quotes are unavailable. Check each price source before trading.'
    if (!symbols().length)
      return 'Twelve Data connected for this tab. Open a ticket to check its latest quote.'
    return session()?.open
      ? 'Twelve Data · Updates up to five holdings a minute while visible. Quotes may be delayed.'
      : 'Market closed · Automatic updates resume at the next regular US session.'
  }
  let currentValue
  function values(book) {
    const byTicker = quotes()
    const marks = Object.fromEntries([...book.holdings.keys()].map((t) => [t, selected(t)]))
    const value = valueAccount(book, marks, expectedClose())
    currentValue = value
    const { equity, positions } = value
    const status = closingStatus()
    const rows = positions
      .map((p) => {
        const s = byTicker[p.ticker],
          q = p.quote
        const change = p.basis && p.pnl !== null ? percent(p.pnl, p.basis) : ''
        return `<tr><td>${s ? `<button data-intraday="${p.ticker}" title="View ${p.ticker} intraday chart">${identity(s)}</button>` : p.ticker}</td>
        <td data-label="Shares">${p.shares.toLocaleString('en-US')}</td><td data-label="Avg cost">${dollars(p.basis / (p.shares * 100))}</td>
        <td data-label="Price">${p.mark === null ? '—' : quotePrice(q.price)}${q ? `<small class="prior-date">${tag(q)} · ${stamp(q)}${q.kind === 'close' && s && source ? ' · ' + source(s) : ''}</small>` : ''}</td>
        <td data-label="Value">${money(p.mark)}</td>
        <td data-label="Open P&amp;L">${pnl(p.pnl)}<small class="prior-date">${change}</small></td>
        <td>${
          s
            ? `<div class="position-tools"><button data-practice="${p.ticker}" class="practice-button">Buy</button><button data-practice="${p.ticker}" data-side="sell" class="practice-button subtle">Sell</button>
        <button class="reload" data-mark="${p.ticker}">Set price</button></div>`
            : 'Unavailable'
        }</td></tr>`
      })
      .join('')
    const portfolio = rows
      ? `<div class="scroll"><table class="positions"><thead><tr><th>Stock · 1D chart</th><th>Shares</th><th>Avg cost</th><th>Price · Source</th><th>Value</th><th>Open P&amp;L</th><th>Practice</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : `<div class="no-positions"><div>${icon('briefcase-business')}</div><h3>${book.trades.length ? 'No open positions' : 'Try a virtual trade'}</h3>
      <p>Find a stock, pick your share count and review the cost. You can trade with virtual cash even when the market is closed.</p>
      <button class="practice-button" data-action="newTrade">${icon('search')}Find a stock</button></div>`
    return `<div class="practice-layout"><section class="card account-overview">
    <div class="capital"><span class="account-price"><span>Account value</span><small>${valueLabel(positions)}</small></span><strong>${money(equity)}</strong>
    <div>${pnl(value.pnl)} ${equity === null ? '' : `(${percent(value.pnl, startingCash)})`} <span>since start</span></div></div>
    <div class="balances"><div>Cash available<strong>${money(book.cash)}</strong></div>
    <div>Open P&amp;L<strong>${pnl(value.open)}</strong></div><div>Realized P&amp;L<strong>${pnl(book.realized)}</strong></div>
    <div>Fees paid<strong>${money(book.fees)}</strong></div></div></section>
    ${allocation(book.cash, value)}</div>
    <section class="card holdings"><div class="card-head"><h2>Holdings</h2><span class="badge">Simulated</span></div>
    <div class="price-tools"><span role="status">${feedNote(positions, status)}</span><div>
    ${
      feed.connected()
        ? '<button class="reload" data-action="refreshPractice">Refresh prices</button><button class="reload" data-action="disconnectQuotes">Disconnect</button>'
        : `<button class="reload" data-action="sync" ${status.checking || !status.online ? 'disabled' : ''}>${status.checking ? 'Checking…' : 'Check closes'}</button>
           <button class="reload" data-action="connectQuotes">Connect quotes</button>`
    }
    </div></div>
    ${positions.some((p) => p.quote?.kind === 'manual') ? '<p class="practice-warning hold-warning">Manual prices override automatic updates. Choose Set price → Clear manual price to resume them.</p>' : ''}
    ${positions.some((p) => p.stale) ? '<p class="practice-warning hold-warning">Saved closes and last fills may be out of date. Missing prices leave totals blank.</p>' : ''}
    ${portfolio}</section>`
  }
  // The controls live outside the frequently replaced holdings table. Only
  // their result changes on ticks, so even an open select stays usable.
  let scenarioTicker = '',
    scenarioMove = -10,
    scenarioOpen = false,
    scenarioFocus,
    scenarioOutput
  function scenario() {
    const { positions } = currentValue
    if (!positions.some((p) => p.ticker === scenarioTicker)) scenarioTicker = ''
    if (!positions.length) {
      scenarioOpen = false
      scenarioMove = -10
      return ''
    }
    const options = positions.map(
      ({ ticker }) => `<option${ticker === scenarioTicker ? ' selected' : ''}>${ticker}</option>`,
    )
    const presets = priceMoves.map(
      (n) =>
        `<label><input type="radio" name="scenario-move" id="scenario-move-${n}" value="${n}"${n === scenarioMove ? ' checked' : ''}><span>${n > 0 ? '+' : ''}${n}%</span></label>`,
    )
    return `<details class="card practice-scenario"${scenarioOpen ? ' open' : ''}>
      <summary id="scenario-summary">What if prices change?</summary>
      <div class="scenario-body">
        <div class="scenario-controls">
          <label>Apply to<select id="scenario-ticker"><option value="">All holdings</option>${options.join('')}</select></label>
          <fieldset><legend>Price change</legend><div>${presets.join('')}</div></fieldset>
        </div>
        <div id="scenario-result" role="status" aria-atomic="true">${scenarioResult(currentValue, scenarioTicker, scenarioMove)}</div>
      </div>
      <p>Hypothetical only. We use the prices above and keep cash fixed. Your practice account stays unchanged.</p>
    </details>`
  }
  function updateScenario() {
    if (!scenarioOutput) return
    const html = scenarioResult(currentValue, scenarioTicker, scenarioMove)
    if (scenarioOutput.innerHTML !== html) scenarioOutput.innerHTML = html
  }
  function bindScenario(root) {
    const details = root.querySelector('.practice-scenario')
    if (!details) return
    scenarioOutput = root.querySelector('#scenario-result')
    details.onchange = ({ target }) => {
      if (target.id === 'scenario-ticker') scenarioTicker = target.value
      else if (target.name === 'scenario-move' && priceMoves.includes(Number(target.value)))
        scenarioMove = Number(target.value)
      else return
      updateScenario()
    }
    if (scenarioFocus) root.querySelector('#' + scenarioFocus)?.focus({ preventScroll: true })
    return () => {
      scenarioOutput = null
      scenarioOpen = details.open
      // Restore focus only when the page is immediately rebuilt for new closes.
      if (details.contains?.(document.activeElement)) {
        scenarioFocus = document.activeElement.id
        queueMicrotask(() => {
          scenarioFocus = null
        })
      }
    }
  }
  // Only format the visible rows, even after restoring a large trade history.
  // The receipt order stays chronological for replay and export.
  function tradeRows(trades, offset) {
    const end = trades.length - offset
    return trades
      .slice(Math.max(0, end - tradesPerPage), end)
      .reverse()
      .map(
        (t) =>
          `<tr><td>${t.ticker}</td><td>${dateLabel(t.date)}${t.placed ? `<small class="prior-date">${et(t.placed)}</small>` : ''}</td><td>${t.side === 'buy' ? 'Buy' : 'Sell'}</td><td>${t.shares}</td><td>${quotePrice(t.price)}<small class="prior-date">${tag(t)} · ${stamp(t)}</small></td><td>${money(t.fee)}</td><td>${money(t.net)}</td><td>${pnl(t.pnl)}</td></tr>`,
      )
      .join('')
  }
  function tradeRange(total, offset) {
    return `${offset + 1}–${Math.min(offset + tradesPerPage, total)} of ${total}`
  }
  function bindHistory(root, trades) {
    if (trades.length <= tradesPerPage) return
    const newer = root.querySelector('#trades-newer')
    const older = root.querySelector('#trades-older')
    const rows = root.querySelector('#trade-rows')
    const range = root.querySelector('#trade-range')
    if (!newer || !older || !rows || !range) return
    let offset = 0
    function move(step) {
      const next = offset + step
      if (next < 0 || next >= trades.length) return
      offset = next
      rows.innerHTML = tradeRows(trades, offset)
      range.textContent = tradeRange(trades.length, offset)
      newer.disabled = offset === 0
      older.disabled = offset + tradesPerPage >= trades.length
      if (older.disabled) newer.focus({ preventScroll: true })
      else if (newer.disabled) older.focus({ preventScroll: true })
    }
    newer.disabled = true
    newer.onclick = () => move(-tradesPerPage)
    older.onclick = () => move(tradesPerPage)
  }
  function dashboard() {
    const book = account()
    const backup = '<button id="practice-backup">Back up or restore</button>'
    if (!book)
      return `<h1>Practice account</h1><p class="empty">Saved practice trades could not be read. ${backup} <button data-action="resetAccount">Reset practice account</button></p>`
    const head = `<div class="heading practice-heading"><div><h1>Practice account</h1>
      <p class="window">Virtual USD · ${volatile ? 'Session only' : 'Saved in this browser'}</p></div>
      <button class="practice-button" data-action="newTrade">${icon('plus')}New practice trade</button></div>`
    const log = book.trades.length
      ? `<section class="card trade-log"><div class="card-head"><h2>Trade history</h2>
      <button data-action="receipts" class="reload" title="Export all trades as CSV" aria-label="Export CSV for all trades">${icon('download')}Export CSV</button></div>
      ${
        book.trades.length > tradesPerPage
          ? `<div class="trade-pages" role="group" aria-label="Trade history pages">
      <span id="trade-range" role="status">${tradeRange(book.trades.length, 0)}</span>
      <button id="trades-newer" class="reload" disabled>Newer</button>
      <button id="trades-older" class="reload">Older</button></div>`
          : ''
      }
      <div class="scroll"><table><thead><tr><th>Stock</th><th>Trade date</th><th>Side</th><th>Shares</th><th>Price · Source</th><th>Fee</th><th>Cash change</th><th>Realized P&amp;L</th></tr></thead>
      <tbody id="trade-rows">${tradeRows(book.trades, 0)}</tbody></table></div></section>`
      : ''
    return (
      head +
      `${
        diverged()
          ? '<p class="practice-warning">Your saved account has changed. Trades here are session only. Back up this session before reloading to see the saved account.</p>'
          : volatile
            ? '<p class="practice-warning">Storage unavailable. These changes last until reload.</p>'
            : ''
      }
      <div id="practice-values">${values(book)}</div>
      ${scenario()}
      ${book.holdings.size ? holdingsBoard() : ''}
      ${log}
      <div class="practice-foot"><span>Started with ${money(startingCash)}. ${hints}. Average cost includes purchase fees. Open values use the prices above before exit fees. No dividends, split adjustments to share counts or real orders. <a href="#portfolio">View the separate model portfolio</a></span>
      ${backup}
      ${log ? '<button data-action="resetAccount">Reset account</button>' : ''}</div>`
    )
  }

  function repaint() {
    if (dlg.open && refreshTicket) refreshTicket()
    if (!panel) return
    const book = account()
    if (!book) return
    const html = values(book)
    updateScenario()
    if (lastPaint === html) return
    lastPaint = html
    const scroll = panel.querySelector('.scroll')?.scrollLeft
    const active = panel.contains?.(document.activeElement) ? document.activeElement : null
    const index = active ? [...panel.querySelectorAll('button')].indexOf(active) : -1
    panel.innerHTML = html
    if (index >= 0) panel.querySelectorAll('button')[index]?.focus({ preventScroll: true })
    if (scroll) panel.querySelector('.scroll').scrollLeft = scroll
  }
  function start(root) {
    lastPaint = null
    const backup = root.querySelector('#practice-backup')
    if (backup) backup.onclick = manageBackup
    panel = root.querySelector('#practice-values')
    if (!panel) return
    const book = account()
    if (book) bindHistory(root, book.trades)
    const holdings = [...(book?.holdings.keys() || [])]
    const stopScenario = holdings.length ? bindScenario(root) : null
    const stop = holdings.length
      ? mountIntraday(root.querySelector('.holdings-board'), { holdings })
      : null
    return () => {
      stopScenario?.()
      stop?.()
      panel = null
    }
  }
  // Cancel a pending key check immediately when its dialog is replaced or
  // dismissed. A later response must not activate the connection in this tab.
  function cancelConnection() {
    // Also clear an unsubmitted key before detaching or replacing its form.
    const input = dlg.querySelector('#feed-key')
    if (input) input.value = ''
    if (!connecting) return
    connecting = false
    attempt++
    feed.disconnect()
  }
  function leave() {
    cancelConnection()
    if (feed.connected()) monitor.disconnect()
  }
  function connect() {
    if (globalThis.isSecureContext === false || window.top !== window.self) {
      modal(
        '<h2 id="title">Open StockPulse directly</h2><p>To enter a personal data key, open the secure StockPulse page in its own browser tab.</p>',
        'ticket',
      )
      return
    }
    modal(
      `<h2 id="title">Connect market data</h2>
    <p>Daily closes are free and automatic. For intraday updates, use a <a href="https://twelvedata.com/pricing" target="_blank" rel="noopener noreferrer">Twelve Data</a> plan that permits this use. Quotes can be delayed.</p>
    <p>Each symbol costs one credit per check. A regular session uses about 390 credits per symbol at one check per minute. Other pages can add watchlist stocks. Charts and extra refreshes also use credits.</p>
    <form id="feed-form" autocomplete="off">
    <label for="feed-key">Twelve Data API key</label>
    <input type="password" id="feed-key" autocomplete="off" spellcheck="false" maxlength="128" required>
    <p>Use a separate, limited key. Your browser and extensions with access to this page can read it. Never enter brokerage credentials.</p>
    <p>Minute updates send your key and requested symbols directly to Twelve Data. These may include holdings, watchlist stocks, selected stocks and AAPL for coverage. This tab keeps your key in memory until disconnect or reload. <a href="privacy.html#twelvedata" target="_blank" rel="noopener noreferrer">Privacy policy</a></p>
    ${
      canRelay()
        ? `<label class="socket-opt"><input id="with-stream" type="checkbox" autocomplete="off"> Enable streaming where supported</label>
    <p>Streaming also sends your key and up to six symbols through StockPulse’s server to Twelve Data. StockPulse uses the key in request headers and does not save it. Leave this off for a direct connection only.</p>`
        : ''
    }
    <p id="feed-result" role="status"></p>
    <button class="practice-button" type="submit">Connect quotes</button></form>`,
      'ticket',
    )
    const input = dlg.querySelector('#feed-key')
    const form = dlg.querySelector('#feed-form')
    const message = dlg.querySelector('#feed-result')
    input.focus()
    form.onsubmit = async (e) => {
      e.preventDefault()
      if (connecting || !form.isConnected || !dlg.open) return
      const value = input.value.trim()
      const socket = canRelay() && dlg.querySelector('#with-stream')?.checked
      input.value = ''
      if (!feed.connect(value)) {
        message.textContent = 'Enter a valid personal market data key.'
        return
      }
      const id = ++attempt
      connecting = true
      input.disabled = true
      message.textContent = 'Checking price coverage…'
      const button = form.querySelector('button')
      button.disabled = true
      const first = symbols().find(validTicker) || 'AAPL'
      let q = await feed.load(first)
      if (id !== attempt) return
      if (!q && form.isConnected && dlg.open && first !== 'AAPL' && feed.status() === 'unavailable')
        q = await feed.load('AAPL')
      if (id !== attempt) return
      connecting = false
      if (!form.isConnected || !dlg.open) {
        feed.disconnect()
        repaint()
        return
      }
      if (!q) {
        const error = feed.status()
        feed.disconnect()
        message.textContent =
          error === 'auth'
            ? 'Key rejected. Check your Twelve Data key.'
            : error === 'limit'
              ? 'Request limit reached. Try again later.'
              : 'No current quote for ' +
                first +
                '. Check your plan and connection or use a practice price.'
        button.disabled = false
        input.disabled = false
        input.focus()
        return
      }
      dlg.close()
      repaint()
      notify('Twelve Data connected for this tab')
      monitor.begin(socket ? value : '')
    }
  }
  function mark(name, side, shares = 1) {
    const s = quotes()[name]
    if (!s) return
    const receipts = latest()
    const book = ledger(receipts)
    const current = selected(name)
    const use = side || (book?.holdings.has(name) ? '' : 'buy')
    const before = use ? null : JSON.stringify(receipts)
    modal(
      `<h2 id="title">Set practice price</h2>
      <div class="ticket-symbol">${identity(s)}<div><b>${quotePrice(s.price)}</b><small>${dateLabel(s.asof)} close</small></div></div>
      <form id="mark-form" autocomplete="off"><label for="mark-price">Price per share in USD</label>
      <input type="text" inputmode="decimal" maxlength="17" id="mark-price" required placeholder="Enter a price" aria-describedby="mark-hint mark-error">
      ${use ? '' : '<div id="mark-preview" role="status" aria-atomic="true"></div>'}
      <p id="mark-hint">${use ? 'Enter the price you see on the delayed chart or test your own scenario.' : 'Preview only. Select <b>Update holding and P&amp;L</b> to apply this price.'} This manual price applies to ${name} in this tab until you clear it, a new close arrives or the New York day ends.</p>
      <p id="mark-error" class="ticket-error" role="status"></p>
      <button type="submit" class="practice-button">${use ? 'Use for practice ' + use : 'Update holding and P&L'}</button></form>
      <div class="ticket-controls mark-tools">${current?.kind === 'manual' ? '<button id="clear-mark" class="reload">Clear manual price</button>' : ''}<button class="reload" data-intraday="${name}">View 1D chart</button></div>`,
      'ticket',
    )
    const input = dlg.querySelector('#mark-price')
    if (!use) {
      const preview = dlg.querySelector('#mark-preview')
      input.oninput = () => {
        dlg.querySelector('#mark-error').textContent = ''
        preview.innerHTML = ''
        const candidate = manualQuote(name, input.value.trim(), Date.now())
        if (!candidate) return
        const marks = Object.fromEntries(
          [...book.holdings.keys()].map((t) => [t, t === name ? candidate : selected(t)]),
        )
        const value = valueAccount(book, marks, expectedClose())
        const position = value.positions.find((p) => p.ticker === name)
        if (position.quote !== candidate) return
        preview.innerHTML = `<div class="ticket-line">${name} value<b>${money(position.mark)}</b></div>
          <div class="ticket-line">${name} open P&amp;L<b>${pnl(position.pnl)}</b></div>
          <div class="ticket-line">Account value<b>${money(value.equity)}</b></div>`
      }
    }
    input.focus()
    const done = () => {
      repaint()
      if (use) ticket(name, use, shares)
      else {
        dlg.close()
        redraw()
      }
    }
    if (current?.kind === 'manual')
      dlg.querySelector('#clear-mark').onclick = () => {
        feed.clear(name)
        done()
      }
    dlg.querySelector('#mark-form').onsubmit = (e) => {
      e.preventDefault()
      if (!use && before !== JSON.stringify(latest())) {
        dlg.querySelector('#mark-error').textContent =
          'Your holdings changed. Reopen Set price to review the new values.'
        return
      }
      if (!feed.manual(name, input.value.trim())) {
        dlg.querySelector('#mark-error').textContent =
          'Enter a positive USD amount with up to eight decimal places.'
        return
      }
      done()
    }
  }

  function reset() {
    const before = JSON.stringify(latest())
    modal(
      `<h2 id="title">Reset practice account?</h2><p>This removes your personal practice trades and restores ${money(startingCash)} on this device. Your watchlist, alerts and the model journal stay intact.</p><div class="ticket-controls"><button class="reload" data-action="close">Cancel</button><button class="practice-button" id="erase-practice">Reset virtual balance</button></div>`,
      'ticket',
    )
    dlg.querySelector('#erase-practice').onclick = () => {
      if (commit(before, [])) {
        feed.clear()
        dlg.close()
        redraw()
      }
    }
  }
  function download(content, type, extension) {
    const requested = requestDownload('stockpulse-practice.' + extension, content, type)
    const result = dlg.open && dlg.querySelector('#backup-result')
    const error = 'Could not export practice data. Check your browser’s download settings.'
    if (result) result.textContent = requested ? 'Download requested.' : error
    else if (!requested) notify(error)
  }
  function exportLog() {
    const book = account()
    if (book) download(receiptCSV(book), 'text/csv', 'csv')
  }
  function manageBackup() {
    const current = latest()
    const before = JSON.stringify(current)
    const book = ledger(current)
    const json = practiceBackup(current)
    modal(
      `<h2 id="title">Practice backups</h2>
      <p>Keep this file private. It contains only simulated trades, with no keys or settings. StockPulse reads it on this device. <a href="privacy.html#controls" target="_blank" rel="noopener noreferrer">Privacy and data controls</a></p>
      ${json ? '<button class="reload" id="save-backup">Download JSON backup</button><span id="backup-result" role="status"></span>' : book?.trades.length ? '<p>Too many trades for a backup. Export the history as CSV for your records.</p>' : book ? '<p>No trades to back up yet.</p>' : '<p>The saved trade history is unreadable. You can restore a trusted backup below.</p>'}
      ${
        volatile
          ? '<p>Back up session-only trades before reloading. Restore is available when browser storage works again.</p>'
          : `<p><label for="restore-file">Restore a trusted StockPulse JSON backup</label></p>
      <input id="restore-file" type="file" accept=".json,application/json" aria-describedby="restore-result">
      <p id="restore-result" role="status">Up to 2 MiB and 10,000 trades. Review the account before replacing anything.</p>`
      }`,
      'ticket',
    )
    if (json)
      dlg.querySelector('#save-backup').onclick = () => download(json, 'application/json', 'json')
    if (volatile) return
    const input = dlg.querySelector('#restore-file')
    const status = dlg.querySelector('#restore-result')
    input.onchange = async () => {
      const file = input.files[0]
      if (!file) return
      status.textContent = 'Checking trades…'
      const trades = await readPracticeBackup(file)
      if (!dlg.open || !input.isConnected || input.files[0] !== file) return
      input.value = ''
      const restored = ledger(trades)
      if (!restored) {
        status.textContent = 'Choose a valid StockPulse JSON backup up to 2 MiB and 10,000 trades.'
        return
      }
      const count = (n) => n.toLocaleString('en-US') + (n === 1 ? ' trade' : ' trades')
      modal(
        `<h2 id="title">Restore practice trades?</h2>
        <p>This replaces ${book ? count(book.trades.length) : 'the unreadable trade history'} in this browser. Back up your existing trades first if you want to keep them.</p>
        <div class="ticket-line">Backup history<b id="restore-count"></b></div>
        <div class="ticket-line">Last trade<b id="restore-date"></b></div>
        <div class="ticket-line">Open positions<b id="restore-open"></b></div>
        <div class="ticket-line">Practice cash<b id="restore-cash"></b></div>
        <p>Temporary manual prices will be cleared. Watchlists and alerts stay unchanged. Enabled price services may receive restored ticker symbols.</p>
        <div class="ticket-controls"><button data-action="close" class="reload" id="cancel-restore">Cancel</button>
        <button class="practice-button" id="restore-confirm">Replace practice trades</button></div>`,
        'ticket',
      )
      // Data derived from local files never becomes markup.
      dlg.querySelector('#restore-count').textContent = count(trades.length)
      dlg.querySelector('#restore-date').textContent = dateLabel(restored.date)
      dlg.querySelector('#restore-open').textContent = String(restored.holdings.size)
      dlg.querySelector('#restore-cash').textContent = money(restored.cash)
      dlg.querySelector('#cancel-restore').focus()
      const confirm = dlg.querySelector('#restore-confirm')
      confirm.onclick = () => {
        if (!dlg.open || !confirm.isConnected || confirm.disabled) return
        confirm.disabled = true
        if (!commit(before, trades, true)) return
        feed.clear()
        dlg.close()
        redraw()
        notify('Restored ' + count(trades.length) + ' · Practice only')
      }
    }
  }

  function ticket(name, side = 'buy', amount = 1, mode = 'auto') {
    const original = quotes()[name]
    if (!original) return
    const receipts = latest()
    const before = JSON.stringify(receipts)
    const account = ledger(receipts)
    const owned = account?.holdings.get(name)?.shares || 0
    const buying = side === 'buy'
    const pick = selected(name)
    if (mode === 'auto' && feed.connected() && pick?.kind !== 'manual') {
      modal(
        `<h2 id="title">Practice trade</h2><p role="status" id="fetching-quote">Checking ${name} with Twelve Data…</p>`,
        'ticket',
      )
      const anchor = dlg.querySelector('#fetching-quote')
      feed.load(name).then(() => {
        repaint()
        if (anchor.isConnected && dlg.open) ticket(name, side, amount, 'loaded')
      })
      return
    }
    const s = pick && { ...pick }
    const sourceLabel = () =>
      s ? tag(s) + ' · ' + dateLabel(s.asof) + (s.at ? ' · ' + et(s.at) : '') : 'Price unavailable'
    const heading = `<h2 id="title">Practice trade</h2>`
    const title =
      heading +
      `<div class="ticket-symbol">${identity(original)}<div><b id="ticket-price">${s ? quotePrice(s.price) : '—'}</b><small id="ticket-source">${sourceLabel()}</small></div></div>`
    const available = () => {
      const now = selected(name)
      return (
        now &&
        s &&
        now.price === s.price &&
        now.asof === s.asof &&
        now.kind === s.kind &&
        !!now.stream === !!s.stream &&
        now.at === s.at
      )
    }
    const quantity = () => {
      const text = dlg.querySelector('#shares')?.value
      const n = Number(text)
      return /^\d+$/.test(text) && n > 0 && n <= 1_000_000_000 ? n : amount
    }
    const editMark = () => mark(name, side, quantity())
    const alternatives = `<div class="ticket-controls mark-tools"><button class="reload" id="custom-mark">${s?.kind === 'manual' ? 'Edit price' : 'Use my price'}</button><button class="reload" data-intraday="${name}">View 1D chart</button></div>`
    function blocked(message, shares = amount) {
      modal(
        `${heading}<p role="status">${message}</p><div class="ticket-controls"><button class="reload" data-action="toPractice">Practice account</button>${account ? '<button class="practice-button" id="reopen-practice">Reopen ticket</button>' : ''}</div>`,
        'ticket',
      )
      if (account) dlg.querySelector('#reopen-practice').onclick = () => ticket(name, side, shares)
    }
    if (!account)
      return blocked(
        'Your saved practice account could not be read. Open the account to restore a backup or reset it.',
      )
    const snapshot = s?.kind === 'snapshot'
    const reason =
      feed.connected() && s?.kind !== 'personal' && s?.kind !== 'manual'
        ? '<p>No current Twelve Data price for this ticket.</p>'
        : ''
    if (!s || (snapshot && mode !== 'snapshot')) {
      modal(
        `${title}${reason}<p role="status">The latest close is unconfirmed. Enter your own practice price${s ? ' or use the saved price for this simulation' : ''}.</p>
        ${s ? `<button class="practice-button saved-quote" id="use-snapshot">Use ${dateLabel(s.asof, false)} close · ${quotePrice(s.price)}</button>` : ''}
        ${alternatives}`,
        'ticket',
      )
      if (s)
        dlg.querySelector('#use-snapshot').onclick = () => {
          if (!available())
            return blocked('The price changed. Reopen the ticket to review the new price.')
          ticket(name, side, amount, 'snapshot')
        }
      dlg.querySelector('#custom-mark').onclick = editMark
      return
    }
    const explanation =
      s.kind === 'manual'
        ? 'This practice price was entered by you.'
        : s.kind === 'personal'
          ? 'Twelve Data prices can be delayed.'
          : snapshot
            ? 'This simulation uses the saved close shown above.'
            : source(original) + ' closing price.'
    let limit = buying ? maxBuy(s.price, account.cash) : Math.min(owned, 1_000_000_000)
    modal(
      `${title}${reason}<div class="switch ticket-side"><button id="ticket-buy" data-side="buy" aria-pressed="${buying}">Buy</button><button id="ticket-sell" data-side="sell" aria-pressed="${!buying}">Sell</button></div>
      <form id="order" data-order-ticker="${name}" novalidate><div class="ticket-line"><label for="shares">Shares</label>
      <small>${buying ? money(account.cash) + ' cash' : owned.toLocaleString('en-US') + ' held'}</small></div>
      <input id="shares" type="number" inputmode="numeric" min="1" step="1" max="${limit}" value="${amount}" autocomplete="off" required>
      <div class="fractions">${[25, 50, 75, 100].map((n) => `<button type="button" data-portion="${n}" ${limit ? '' : 'disabled'}>${n === 100 ? 'Max' : n + '%'}</button>`).join('')}</div>
      <div id="ticket-total" aria-live="polite"></div>
      <p>${hints}. ${explanation} No real order will be sent.</p>
      <button type="submit" class="practice-button">Review practice ${side}</button></form>${alternatives}`,
      'ticket',
    )
    dlg.querySelector('#custom-mark').onclick = editMark
    const form = dlg.querySelector('#order')
    const input = dlg.querySelector('#shares')
    // Editing an accepted saved close must not send the user back through
    // the same consent step unless the quoted date, price or source changed.
    const edit = (nextSide, shares) =>
      ticket(name, nextSide, shares, snapshot && available() ? 'snapshot' : 'auto')
    for (const next of ['buy', 'sell']) {
      dlg.querySelector('#ticket-' + next).onclick = () => {
        if (next !== side) edit(next, quantity())
        else input.select?.()
      }
    }
    function update() {
      const shares = /^\d+$/.test(input.value) ? Number(input.value) : 0
      const placed = Date.now()
      const order = {
        ticker: name,
        side,
        shares,
        price: s.price,
        date: session(placed)?.day,
        kind: s.kind,
        asof: s.asof,
        at: s.at,
        placed,
      }
      const fill = previewTrade(account, order)
      const totals = fill.error
        ? `<p class="ticket-error">${fill.error}</p>`
        : `<div class="ticket-line">Share value<b>${money(fill.gross)}</b></div>
        <div class="ticket-line">Fee<b>${money(fill.fee)}</b></div>
        <div class="ticket-line">${buying ? 'Total cost' : 'Net proceeds'}<b>${money(Math.abs(fill.net))}</b></div>
        <div class="ticket-line">Cash after trade<b>${money(fill.balance)}</b></div>
        <div class="ticket-line">Shares after trade<b>${(owned + (buying ? shares : -shares)).toLocaleString('en-US')}</b></div>
        ${buying ? '' : `<div class="ticket-line">Realized P&amp;L<b>${pnl(fill.pnl)}</b></div>`}`
      dlg.querySelector('#ticket-total').innerHTML = totals
      dlg.querySelector('button[type="submit"]').disabled = !!fill.error
      return { order, totals, fill }
    }
    // Keep editable tickets in sync. Freeze the exact simulated price only
    // for the brief confirmation step on a fast-moving streaming symbol.
    refreshTicket = () => {
      if (!form.isConnected || dlg.querySelector('#order') !== form) {
        refreshTicket = null
        return
      }
      if (s.kind !== 'personal') return
      const q = selected(name)
      if (!q || q.kind !== 'personal' || q.asof !== s.asof || available()) return
      Object.assign(s, q, { stream: !!q.stream })
      dlg.querySelector('#ticket-price').textContent = quotePrice(q.price)
      dlg.querySelector('#ticket-source').textContent = sourceLabel()
      if (buying) {
        limit = maxBuy(q.price, account.cash)
        input.max = String(limit)
        for (const button of form.querySelectorAll?.('[data-portion]') ?? [])
          button.disabled = !limit
      }
      update()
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
    if (s.kind === 'personal') monitor?.route?.()
    form.onsubmit = (e) => {
      e.preventDefault()
      if (!dlg.open || !form.isConnected || dlg.querySelector('#order') !== form) return
      refreshTicket?.()
      const { order, totals, fill } = update()
      if (fill.error) return
      if (!available())
        return blocked('Price or source changed. Please review the updated price.', order.shares)
      refreshTicket = null
      const heldAt = Date.now()
      modal(
        `<h2 id="title">Review practice ${side}</h2>
        <div class="ticket-symbol">${identity(original)}<b>${order.shares.toLocaleString('en-US')} × ${quotePrice(s.price)}</b></div>
        ${totals}<p><strong>${sourceLabel()}.</strong> ${explanation} ${s.stream ? 'This simulated quote is held for 15 seconds. ' : ''} You will ${side} ${order.shares.toLocaleString('en-US')} virtual share${order.shares === 1 ? '' : 's'} of ${name}. No order goes to a broker.</p>
        <div class="ticket-controls"><button class="reload" id="edit-practice">Edit</button><button class="practice-button" id="fill-practice">Confirm practice ${side}</button></div>`,
        'ticket',
      )
      dlg.querySelector('#edit-practice').onclick = () => edit(side, order.shares)
      dlg.querySelector('#edit-practice').focus()
      const confirm = dlg.querySelector('#fill-practice')
      confirm.disabled = false
      confirm.onclick = () => {
        if (
          !dlg.open ||
          !confirm.isConnected ||
          confirm.disabled ||
          dlg.querySelector('#fill-practice') !== confirm
        )
          return
        confirm.disabled = true
        const q = selected(name)
        const validLock =
          s.stream &&
          q?.kind === 'personal' &&
          q.stream &&
          q.asof === s.asof &&
          q.at >= s.at &&
          Date.now() >= heldAt &&
          Date.now() - heldAt <= 15000 &&
          session()?.open
        if (s.stream ? !validLock : !available())
          return blocked(
            'Price or source changed. Reopen the ticket to review the new quote.',
            order.shares,
          )
        order.placed = Date.now()
        if (session(order.placed)?.day !== order.date || previewTrade(account, order).error)
          return blocked('Trade time changed. Review a new ticket.', order.shares)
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
  return {
    dashboard,
    ticket,
    reset,
    exportLog,
    mark,
    start,
    connect,
    cancelConnection,
    leave,
    symbols,
    repaint,
  }
}
