// A single tab owns one rotating REST budget and at most one optional socket.
// Publications (daily model, movers, rankings and alerts) never consume this feed.
import { startClock } from './refresh-clock.js'
import { makeStream } from './stream.js'
import { validTicker } from './personal-quotes.js'
import { session } from './session.js'
import { dateLabel, dollars } from './charts.js'

export const leaders = ['SPY', 'AAPL', 'NVDA', 'MSFT', 'AMZN', 'GOOGL', 'META', 'TSLA']
const dayTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: 'numeric',
  minute: '2-digit',
})
const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
})
const time = (ms) => clock.format(ms) + ' ET'
export function schedule(ms = Date.now()) {
  const today = session(ms)
  if (!today) return { label: 'Calendar unavailable', when: '' }
  if (today.open)
    return { label: 'US market open', when: 'Closes ' + dayTime.format(today.closes) + ' ET' }
  for (let i = 0; i <= 7; i++) {
    const next = session(ms + i * 86400000)
    if (next?.tradingDay && next.opens > ms)
      return {
        label: 'US market closed',
        when: 'Opens ' + dateLabel(next.day, false) + ' · 9:30 AM ET',
      }
  }
  return { label: 'US market closed', when: '' }
}
const priceText = (n) =>
  n < 0.01
    ? n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 8 })
    : dollars(n)
function percent(n) {
  if (!Number.isFinite(n)) return ''
  return `<span class="${n > 0 ? 'up' : n < 0 ? 'down' : 'muted'}">${n > 0 ? '+' : ''}${(n * 100).toFixed(2)}%</span>`
}
export function reading(stock, quote) {
  if (!stock) return null
  if (quote && quote.ticker === stock.ticker && quote.asof > stock.asof) {
    const ref = quote.prior
    return {
      price: quote.price,
      move: ref > 0 ? quote.price / ref - 1 : null,
      stamp: time(quote.at),
      source: quote.stream ? 'Stream' : 'Twelve Data',
      at: quote.at,
      asof: quote.asof,
    }
  }
  return {
    price: stock.price,
    move: stock.day,
    stamp: dateLabel(stock.asof, false) + ' close',
    source: 'Daily',
    at: null,
    asof: stock.asof,
  }
}

// Positions are actual, timestamped observations, never interpolated ticks.
export function trace(points) {
  if (points.length < 2) return ''
  const low = Math.min(...points.map((p) => p.price)),
    high = Math.max(...points.map((p) => p.price))
  const duration = points.at(-1).at - points[0].at
  if (!(duration > 0)) return ''
  const path = points
    .map((p) =>
      [
        Math.round((396 * (p.at - points[0].at)) / duration) + 2,
        high === low ? 35 : Math.round((62 * (high - p.price)) / (high - low)) + 4,
      ].join(','),
    )
    .join(' ')
  return `<svg aria-hidden="true" viewBox="0 0 400 70" preserveAspectRatio="none"><polyline points="${path}" fill="none" vector-effect="non-scaling-stroke" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
}

export function createMonitor({
  feed,
  getStock,
  selection,
  positions,
  redraw,
  modal,
  dialog,
  notify,
  doc = document,
  win = window,
}) {
  let timer,
    paintTimer,
    revision = 0,
    subscriptions = [],
    socketRequested = false,
    previousDay = '',
    paused = false
  const strip = doc.querySelector('#quote-strip')
  const stream = makeStream({ feed, changed: queue, win })
  const observed = (t) => reading(getStock(t), feed.quote(t))
  const online = () => doc.visibilityState === 'visible' && win.navigator.onLine !== false
  function queue() {
    if (paintTimer != null) return
    paintTimer = win.setTimeout(() => {
      paintTimer = null
      paint()
    }, 330)
  }
  function scope() {
    const { focus, extras = [] } = selection()
    const owned = positions()
    const symbols = [...new Set([focus, ...owned, ...extras])].filter((t) => t && getStock(t))
    // On an empty practice account keep the same sample symbol used to
    // validate coverage. Avoid spending the budget on unrelated stocks.
    if (!symbols.length && getStock('AAPL')) symbols.push('AAPL')
    return symbols
  }
  function displayed() {
    const tracked = scope()
    // Each quote on a connected strip must be in the actual refresh rotation.
    return (
      feed.connected() ? tracked : [...new Set([...tracked, ...leaders])].filter((t) => getStock(t))
    ).slice(0, 10)
  }
  function state() {
    const info = feed.info()
    if (!online()) return win.navigator.onLine === false ? 'Offline' : 'Paused'
    if (info.status === 'auth') return 'Key rejected'
    if (!info.connected) return 'Closing prices'
    if (!session()?.open) return 'Market closed'
    const socket = stream.status()
    if (socket === 'receiving') {
      const now = Date.now()
      const active = subscriptions
        .map((t) => feed.quote(t))
        .filter((q) => q?.stream && now - q.checked < 90000)
      // A stream may deliver older trades. Receipt time only proves the
      // connection is active, not that the quoted trade happened recently.
      if (active.length)
        return active.some((q) => now - q.at >= 90000) ? 'Delayed stream' : 'Streaming'
    }
    if (socket === 'fallback') return 'Stream unavailable · polling'
    if (info.status === 'limit') return 'Quote limit reached'
    if (info.status === 'unavailable') return 'Partial coverage'
    if (info.pending) return 'Checking quotes'
    return socketRequested ? 'Waiting for ticks' : 'Minute updates'
  }
  function content(t, mode, r = observed(t)) {
    if (!r) return ''
    const price = priceText(r.price)
    const move = percent(r.move)
    const label = r.at ? dateLabel(r.asof, false) + ' · ' + r.stamp : r.stamp
    const stamp = r.at && r.asof !== session()?.day ? label : r.stamp
    switch (mode) {
      case 'strip':
        return `<b>${t}</b><strong>${price}</strong>${move}<small>${stamp}</small>`
      case 'watch':
        return `<strong>${price}</strong>${move}<small>${stamp}</small>`
      case 'card':
        return `<b>${t}</b>${move}<span>${price}</span><small class="card-date">${stamp}</small>`
      case 'search':
        return `${price}<small class="prior-date">${stamp}</small>`
      case 'screen':
        return r.at ? `<small class="market-extra">${r.source} · ${price} · ${stamp}</small>` : ''
      case 'detail':
        return `<strong>${price}</strong> ${move} <small>${r.at ? r.source + ' · ' : ''}${label}</small>`
      case 'observed': {
        const points = feed.history(t)
        if (!r.at || points.length < 2) return ''
        const latest = points.at(-1)
        return `<div class="minute-plot ${latest.price >= points[0].price ? 'up' : 'down'}">${trace(points)}
        <div><span>${time(points[0].at)}</span><span>${points.length} observed minutes</span><span>${time(latest.at)}</span></div></div>`
      }
    }
    return ''
  }
  function fill(node, html) {
    if (node && node.innerHTML !== html) node.innerHTML = html
  }
  function rail() {
    if (!strip) return
    const { label, when } = schedule()
    const onlineFeed = feed.connected()
    const symbols = displayed()
    const id = symbols.join(',') + onlineFeed
    if (strip.dataset.items !== id) {
      strip.dataset.items = id
      strip.innerHTML = `<button class="session-chip" data-action="quoteStatus"><b></b><small></small></button>
        <div class="ticker-list">${symbols.map((t) => `<button data-intraday="${t}" data-spot="${t}" data-format="strip" title="Inspect ${t} and practice trading"></button>`).join('')}</div>
        <button class="quote-toggle" data-action="${onlineFeed ? 'quoteStatus' : 'connectQuotes'}">${onlineFeed ? 'Quote status' : 'Connect quotes'}</button>`
    }
    const chip = strip.querySelector('.session-chip')
    if (chip) {
      chip.querySelector('b').textContent = onlineFeed && session()?.open ? state() : label
      chip.querySelector('small').textContent = !online() ? 'Offline' : when
      chip.dataset.open = String(!!session()?.open && online())
    }
  }
  function diagnostics() {
    const info = feed.info()
    const { label, when } = schedule()
    const symbols = info.connected ? scope() : displayed()
    const summary = info.connected
      ? `Last provider check · ${info.checked ? time(info.checked) : 'Pending'}. ${info.available} requests available this minute.`
      : 'Prices use dated closes. TradingView charts show delayed quotes separately.'
    let personal = 0
    const now = Date.now()
    const open = session(now)?.open
    const lines = symbols
      .map((t) => {
        const r = observed(t)
        if (r.at) personal++
        const age = open && r.at ? Math.floor((now - r.at) / 60000) : 0
        const coverage = info.connected && !validTicker(t) ? ' · Unsupported symbol' : ''
        const error = info.errors[t]
        return `<button data-intraday="${t}"><b>${t}</b><span>${priceText(r.price)} ${percent(r.move)}</span><small>${r.source} · ${r.at ? dateLabel(r.asof, false) + ' · ' : ''}${r.stamp}${age ? ' · ' + age + ' min ago' : ''}${coverage}${error ? ' · ' + (error === 'limit' ? 'rate limited' : error === 'stale' ? 'stale quote' : 'no quote') : ''}</small></button>`
      })
      .join('')
    const daily = symbols.length - personal
    return `<p><b>${label}</b> · ${when}</p><p>${state()} · ${summary}</p>
    ${
      info.connected
        ? `<p><b>Personal quotes · ${personal} of ${symbols.length}</b>${daily ? ' · ' + daily + (daily === 1 ? ' daily close' : ' daily closes') : ''}</p>
    <p>Updates rotate across supported symbols during regular trading. Quotes may be delayed. Manual practice prices take priority in Holdings.</p>`
        : ''
    }
    <div class="source-list">${lines}</div>`
  }
  function statusDialog() {
    modal(
      `<h2 id="title">Quote status</h2><div id="quote-report" data-connected="${feed.connected()}">${diagnostics()}</div>
    <p id="quote-result" role="status"></p>
    <div class="ticket-controls">${feed.connected() ? '<button class="reload" data-action="disconnectQuotes">Disconnect</button><button class="practice-button" data-action="refreshPractice">Refresh prices</button>' : '<button data-action="sync" class="reload">Check closes</button><button class="practice-button" data-action="connectQuotes">Connect quotes</button>'}</div>`,
      'ticket monitor-report',
    )
  }
  function paint() {
    if (timer && !feed.connected()) end()
    rail()
    for (const bars of doc.querySelectorAll('[data-minutes]')) bars.hidden = !feed.connected()
    const readings = new Map()
    for (const node of doc.querySelectorAll('[data-spot]')) {
      const { spot: t, format } = node.dataset
      if (!readings.has(t)) readings.set(t, observed(t))
      const r = readings.get(t)
      if (!r) continue
      const previous = Number(node.dataset.last)
      if (
        previous &&
        previous !== r.price &&
        r.at &&
        node.animate &&
        !win.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ) {
        node.animate(
          [
            { backgroundColor: r.price > previous ? '#10b98136' : '#ef476f36' },
            { backgroundColor: 'transparent' },
          ],
          { duration: 720 },
        )
      }
      node.dataset.last = String(r.price)
      const label = t + ' · ' + r.source + ' · ' + r.stamp
      if (node.dataset.format !== 'observed') node.title = label
      fill(node, content(t, format, r))
    }
    if (
      dialog.open &&
      dialog.classList.contains('monitor-report') &&
      !feed.connected() &&
      doc.querySelector('#quote-report')?.dataset.connected === 'true'
    )
      statusDialog()
    if (dialog.open && dialog.classList.contains('monitor-report')) {
      const report = doc.querySelector('#quote-report')
      // A stream can repaint several times a second. Preserve the row a
      // keyboard user is reading and the list's independent scroll position.
      const list = report?.querySelector?.('.source-list')
      const offset = list?.scrollTop
      const focused = report?.contains?.(doc.activeElement) && doc.activeElement?.dataset.intraday
      fill(report, diagnostics())
      if (offset) report.querySelector('.source-list').scrollTop = offset
      if (focused && !report.contains(doc.activeElement)) {
        const rows = report.querySelectorAll('[data-intraday]')
        Array.from(rows)
          .find((row) => row.dataset.intraday === focused)
          ?.focus({ preventScroll: true })
      }
    }
    redraw()
  }
  function end() {
    revision++
    timer?.stop()
    timer = null
    win.clearTimeout(paintTimer)
    paintTimer = null
    stream.stop()
    socketRequested = false
    subscriptions = []
    paused = false
  }
  function disconnect() {
    end()
    feed.disconnect()
    if (dialog.open && dialog.classList.contains('monitor-report')) dialog.close()
    paint()
    notify('Personal quotes disconnected')
  }
  function feedback(message) {
    // A modal covers the global toast. Keep the response beside its controls.
    const result = dialog.open && doc.querySelector('#quote-result')
    if (result) result.textContent = message
    else notify(message)
  }
  async function refresh(force = false, manual = false) {
    const id = revision
    if (!feed.connected() || !online()) {
      paint()
      if (manual)
        feedback(
          feed.connected()
            ? 'Offline. Reconnect to update prices.'
            : 'Connect your personal quotes first.',
        )
      return
    }
    const tickers = scope()
    if (manual) feedback('Checking personal quotes…')
    // Reserve one request for charts during automatic polling. A deliberate
    // refresh can use that last credit, still within the shared rolling cap.
    const count = await feed.cycle(tickers, force, manual ? 0 : 1, {
      focus: selection().focus,
      holdings: positions(),
    })
    if (id !== revision) return
    if (!feed.connected()) end()
    else if (online()) {
      subscriptions = scope()
      stream.update(subscriptions)
    }
    paint()
    if (manual) {
      const { connected, retryAt } = feed.info()
      if (!connected) feedback('Quote key rejected. Reconnect to update prices.')
      else if (count)
        feedback(`Checked ${count} of ${tickers.length} tracked prices. Quotes may be delayed.`)
      else if (retryAt) feedback('Request limit reached. Try after ' + time(retryAt) + '.')
      else feedback('No current provider quotes. Check coverage or use closing prices.')
    }
  }
  function begin(key) {
    end()
    socketRequested = !!key
    if (key) stream.enable(key)
    timer = startClock({
      win,
      doc,
      status({ visible, online, market }) {
        if (!visible || !online || !market?.open) stream.update([])
        if (previousDay !== market?.day || paused !== (!visible || !online)) {
          previousDay = market?.day
          paused = !visible || !online
          paint()
        }
      },
      refresh: () => refresh(),
    })
    paint()
  }
  // Navigation may reveal a new symbol. Never force another full cycle on
  // every keystroke or redraw, and do not send text typed into the search box.
  function route() {
    paint()
    if (!timer || !online() || !feed.connected()) return
    const next = scope()
    if (next.join(',') === subscriptions.join(',')) return
    subscriptions = next
    stream.update(next)
    if (feed.info().available > 1 && next.some((t) => !feed.quote(t))) refresh()
  }
  return { route, paint, begin, disconnect, refresh, statusDialog, content, scope }
}
