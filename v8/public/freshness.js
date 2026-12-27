import { session } from './session.js'

// A feed can lag after Friday's close even while the exchange is closed.
export function expectedClose(ms = Date.now()) {
  const market = session(ms)
  if (!market) return null
  return market.tradingDay && ms >= market.closes ? market.day : market.previous
}

// A closing bell is a calendar event, not a promised data publication time.
export function nextClose(ms = Date.now()) {
  const today = session(ms)
  if (!today) return null
  if (today.tradingDay && ms < today.closes) return today
  // Sample local midday, avoiding the repeated and skipped hours around DST.
  const anchor = Date.parse(today.day + 'T17:00:00Z')
  for (let i = 1; i <= 7; i++) {
    const next = session(anchor + i * 86400000)
    if (next?.tradingDay) return next
  }
  return null
}

// Start after the first fetch. Keep checking outside market hours because
// published closes, revisions and model decisions can arrive overnight.
export function watchFeeds(refresh, { win = window, doc = document } = {}) {
  const available = () => doc.visibilityState === 'visible' && win.navigator.onLine !== false
  let active = available()
  let stopped = false
  let running = false
  let retry = false
  let timer = null

  function schedule() {
    if (!stopped && active) timer = win.setTimeout(check, 5 * 60_000)
  }

  async function check() {
    timer = null
    if (stopped || !active) return
    if (running) {
      // If we reconnect during a fetch, make one catch-up check after it.
      retry = true
      return
    }
    running = true
    do {
      retry = false
      try {
        await refresh()
      } catch {
        win.console?.warn('StockPulse could not refresh daily data. It will check again.')
      }
    } while (retry && active && !stopped)
    running = false
    schedule()
  }

  function cancel() {
    if (timer !== null) win.clearTimeout(timer)
    timer = null
  }

  function update() {
    const next = available()
    if (stopped || active === next) return
    active = next
    if (active) check()
    else cancel()
  }

  doc.addEventListener('visibilitychange', update)
  win.addEventListener('online', update)
  win.addEventListener('offline', update)
  schedule()
  return () => {
    stopped = true
    cancel()
    doc.removeEventListener('visibilitychange', update)
    win.removeEventListener('online', update)
    win.removeEventListener('offline', update)
  }
}
