// The provider's browser socket requires query auth. Only instantiate it after
// separate consent. Never display, store or relay a URL, payload or error.
import { session } from './session.js'
import { validKey } from './personal-quotes.js'

export function makeStream({
  feed,
  changed,
  now = Date.now,
  Socket = globalThis.WebSocket,
  win = window,
}) {
  let secret = '',
    channel,
    desired = [],
    state = 'off',
    retry,
    pulse,
    attempt = 0,
    lastEvent = 0
  const valid = (t) => /^[A-Z][A-Z0-9]{0,4}(-[A-Z])?$/.test(t)
  const wire = (t) => t.replace('-', '.')
  const open = () => secret && feed.connected() && session(now())?.open && desired.length
  function status(next) {
    if (state === next) return
    state = next
    changed()
  }
  function close() {
    win.clearTimeout(retry)
    win.clearTimeout(pulse)
    retry = pulse = null
    const old = channel
    channel = null
    if (old) {
      old.onopen = old.onmessage = old.onerror = old.onclose = null
      try {
        old.close()
      } catch {}
    }
  }
  function send(action) {
    try {
      channel.send(
        JSON.stringify(
          action === 'heartbeat'
            ? { action }
            : { action, params: { symbols: desired.map(wire).join(',') } },
        ),
      )
    } catch {
      failed()
    }
  }
  function failed() {
    close()
    if (!open()) return status(secret ? 'paused' : 'off')
    status('fallback')
    if (attempt < 4) retry = win.setTimeout(start, [3000, 12000, 45000, 120000][attempt++])
  }
  function beat() {
    if (!open()) return update([])
    if (now() - lastEvent > 35000) return failed()
    if (channel?.readyState === 1) send('heartbeat')
    if (channel) pulse = win.setTimeout(beat, 10000)
  }
  function start() {
    retry = null
    if (!open() || channel) return
    if (!Socket) return status('fallback')
    status('connecting')
    try {
      const accepted = new Map()
      function match(t, meta) {
        const q = feed.quote(t)
        return (
          q &&
          (meta.exchange == null || meta.exchange === q.exchange) &&
          (meta.mic_code == null || meta.mic_code === q.mic_code) &&
          (meta.currency == null || meta.currency === 'USD')
        )
      }
      const ws = new Socket(
        'wss://ws.twelvedata.com/v1/quotes/price?apikey=' + encodeURIComponent(secret),
      )
      channel = ws
      lastEvent = now()
      pulse = win.setTimeout(beat, 10000)
      ws.onopen = () => {
        if (ws !== channel) return
        if (!open()) return update([])
        send('subscribe')
      }
      ws.onclose = ws.onerror = () => {
        if (ws === channel) failed()
      }
      ws.onmessage = ({ data }) => {
        if (ws !== channel || !open() || typeof data !== 'string' || data.length > 16384) return
        let msg
        try {
          msg = JSON.parse(data)
        } catch {
          return
        }
        if (!msg || typeof msg !== 'object') return
        if (msg.event === 'subscribe-status') {
          accepted.clear()
          const success = Array.isArray(msg.success) ? msg.success : []
          const fails = Array.isArray(msg.fails) ? msg.fails : []
          for (const t of desired) {
            if (
              success.some((m) => m?.symbol === wire(t) && match(t, m)) &&
              !fails.some((m) => m?.symbol === wire(t))
            )
              accepted.set(
                t,
                success.find((m) => m?.symbol === wire(t) && match(t, m)),
              )
          }
          if (!accepted.size) {
            close()
            attempt = 4
            return status('fallback')
          }
          lastEvent = now()
          return status('waiting')
        }
        if (msg.event === 'heartbeat') {
          lastEvent = now()
          return
        }
        if (msg.event !== 'price') return
        const ticker = desired.find((s) => wire(s) === msg.symbol)
        if (
          !ticker ||
          !accepted.has(ticker) ||
          !match(ticker, msg) ||
          !Number.isSafeInteger(msg.timestamp)
        )
          return
        const price =
          typeof msg.price === 'string' && /^\d+(\.\d+)?$/.test(msg.price)
            ? Number(msg.price)
            : msg.price
        const meta = accepted.get(ticker)
        // Some payloads omit redundant listing fields. Infer USD only after
        // both the subscription and REST quote identify the same US venue.
        const exchange = msg.exchange ?? meta.exchange
        const currency = msg.currency ?? (meta.exchange && meta.mic_code ? 'USD' : null)
        if (!feed.ingest(ticker, { at: msg.timestamp * 1000, price, exchange, currency })) return
        attempt = 0
        lastEvent = now()
        state = 'receiving'
        changed(ticker)
      }
    } catch {
      failed()
    }
  }
  function update(symbols) {
    if (!secret) return
    const next = openAllowed()
      ? [...new Set(symbols)].filter((t) => valid(t) && feed.quote(t)).slice(0, 6)
      : []
    if (next.join(',') === desired.join(',') && (channel || retry != null || state === 'fallback'))
      return
    close()
    desired = next
    if (!next.length) {
      attempt = 0
      return status('paused')
    }
    start()
  }
  function openAllowed() {
    return feed.connected() && session(now())?.open
  }
  function stop() {
    secret = ''
    desired = []
    attempt = 0
    close()
    state = 'off'
  }
  return {
    enable(value) {
      stop()
      if (validKey(value)) secret = value
    },
    update,
    stop,
    status: () => state,
  }
}
