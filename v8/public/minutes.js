import { chart, dateLabel } from './charts.js'
import { session } from './session.js'
import { startClock } from './refresh-clock.js'

const minute = 60000
const local = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: 'numeric',
  minute: '2-digit',
})

// Preserve elapsed minutes through halts. Empty slots have no price. A
// time-stamped observation is never substituted for a completed minute bar.
export function minuteSeries(points) {
  const market = session(points.at(-1)?.at ?? NaN)
  if (!market?.tradingDay) return null
  const values = [],
    dates = []
  for (const { at, price } of points) {
    if (
      !Number.isFinite(at) ||
      at < market.opens ||
      at >= market.closes ||
      !Number.isFinite(price) ||
      price <= 0
    )
      continue
    const slot = Math.floor(at / minute) * minute
    if (!dates.length) dates.push(slot)
    const index = (slot - dates[0]) / minute
    if (index < 0) continue
    while (index >= dates.length) dates.push(dates[0] + dates.length * minute)
    while (index >= values.length) values.push(null)
    values[index] = price
  }
  if (!values.length) return null
  return { day: market.day, dates, values }
}

export function minuteChart(ticker, { feed, modal, dlg, monitor }) {
  modal(
    `<h2 id="title">${ticker} <span class="meta">1D · My feed</span></h2>
  <div class="tracked-price"><div data-spot="${ticker}" data-format="detail"></div></div>
  <div id="minute-result"><p class="meta" role="status">Requesting one-minute prices…</p></div>
  <div class="intraday-actions order-links">
    <button class="practice-button" data-practice="${ticker}">Buy</button>
    <button class="practice-button subtle" data-practice="${ticker}" data-side="sell">Sell</button>
    <button class="reload" data-minutes="${ticker}">Refresh bars</button>
    <button class="reload" data-intraday="${ticker}">TradingView</button>
  </div>
  <p class="order-note">Twelve Data · US Eastern time · May be delayed. The chart checks once a minute during market hours while open. Practice orders use a separate quote.</p>`,
    'minute-chart',
  )
  const result = dlg.querySelector('#minute-result')
  let stopped = false,
    busy = false,
    signature = ''
  async function refresh() {
    if (busy || stopped) return
    busy = true
    const bars = await feed.bars(ticker)
    busy = false
    if (stopped || !dlg.open || !result.isConnected) return
    monitor.paint()
    const connected = feed.connected()
    const info = feed.info()
    const series = connected && minuteSeries(bars.length ? bars : feed.history(ticker))
    const unavailable = !connected
      ? 'Reconnect your personal quotes to load prices.'
      : info.retryAt
        ? 'Request limit reached. Try again after ' + local.format(info.retryAt) + ' ET.'
        : 'No completed minutes available for this stock. Check coverage or try TradingView.'
    if (!series) {
      result.textContent = unavailable
      signature = ''
      return
    }
    const { day, dates, values } = series
    const label = bars.length
      ? 'Completed minutes · Start times'
      : 'Observed quotes only · One sample per minute'
    const next = JSON.stringify([series, label, bars.length ? '' : unavailable])
    if (next === signature) return
    signature = next
    result.innerHTML = `<p class="meta">${dateLabel(day)} · ${local.format(dates[0])} – ${local.format(dates.at(-1))} ET</p>
      <div class="chart" tabindex="0" role="group" aria-label="${ticker} intraday prices. Hover, tap or use arrow keys to inspect each minute."></div>
      <p class="chart-source">${label} · Gaps indicate missing prices.</p>
      ${bars.length ? '' : `<p class="order-note">${unavailable}</p>`}`
    chart(
      result.querySelector('.chart'),
      dates,
      [{ name: ticker, values, color: values.at(-1) >= values[0] ? 'var(--green)' : 'var(--red)' }],
      { minutes: true },
    )
  }
  const clock = startClock({
    refresh,
    status({ online }) {
      if (!online && !signature) result.textContent = 'Offline. Chart checks resume on reconnect.'
    },
  })
  monitor.route()
  return () => {
    stopped = true
    clock.stop()
  }
}
