import { session } from './session.js'

const minute = 60_000
const settlementDelay = 20 * minute

// A request timestamp describes when the client asked for new data. It does
// not imply that an upstream feed has already reported a newer quote.
export function startClock({ refresh, status, now = Date.now, win = window, doc = document }) {
  let active = false
  let stopped = false
  let timer = null
  let last = null

  function cancel() {
    if (timer !== null) win.clearTimeout(timer)
    timer = null
  }

  function tick(manual = false) {
    if (stopped) return false
    cancel()
    const at = now()
    const market = session(at)
    const online = win.navigator.onLine !== false
    const visible = doc.visibilityState === 'visible'
    const waking = !active
    active = online && visible

    // Check the actual time on every wake. A throttled tab may have passed
    // multiple boundaries and should issue only one catch-up request.
    const boundaries = market?.tradingDay
      ? [market.opens, market.closes, market.closes + settlementDelay]
      : []
    const crossed = boundaries.some((t) => last < t && t <= at)
    const due = market?.open && (at < last || at - last >= minute)
    const send = active && (waking || manual || crossed || due)
    if (send) last = at
    if (active) {
      // Keep status fresh after hours without requesting quotes. A session
      // boundary takes priority over a timer started partway through a minute.
      let wake = at + minute
      if (market?.open) wake = Math.min(wake, last + minute)
      for (const t of boundaries) if (t > at) wake = Math.min(wake, t)
      timer = win.setTimeout(update, wake - at)
    }
    status({ market, last, online, visible })
    if (send && !stopped) refresh()
    return send
  }

  const update = () => tick()
  function stop() {
    stopped = true
    cancel()
    doc.removeEventListener('visibilitychange', update)
    win.removeEventListener('online', update)
    win.removeEventListener('offline', update)
  }

  doc.addEventListener('visibilitychange', update)
  win.addEventListener('online', update)
  win.addEventListener('offline', update)
  try {
    update()
  } catch (error) {
    stop()
    throw error
  }
  return { stop, request: () => tick(true) }
}
