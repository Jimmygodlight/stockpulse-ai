// This endpoint has no shared identity, subscription, storage or cache.
// Each request owns one upstream connection and supplies its own provider key.
const relayHeaders = {
  'Cache-Control': 'no-store, no-transform',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
}
const relayFailure = (status) => new Response(null, { status, headers: relayHeaders })

const uploadTimeout = 5000
const upgradeTimeout = 8000
const streamLifetime = 15 * 60_000

// One shared budget per warm Worker isolate, independent of keys, addresses
// and request headers. This is local load shedding. Fleet-wide quotas belong
// at the hosting layer. Keep only numbers, never cross-request I/O handles.
export function createRelay() {
  const leases = new Set()
  const capacity = 24
  const refillMs = 1000
  const burstMs = 48 * refillMs
  let balance = burstMs
  let last
  function reserve() {
    const now = Date.now()
    last ??= now
    if (now > last) {
      balance = Math.min(burstMs, balance + now - last)
      last = now
    }
    if (balance < refillMs) return null
    // Reclaim stale leases if a runtime cancelled a request's timers and
    // disconnect callbacks. Object identity makes late releases harmless.
    for (const lease of leases) if (lease.until <= now) leases.delete(lease)
    if (leases.size >= capacity) return null
    balance -= refillMs
    const lease = { until: now + uploadTimeout + upgradeTimeout + streamLifetime }
    leases.add(lease)
    return () => leases.delete(lease)
  }
  return (request) => handleRelay(request, reserve)
}
export const relay = createRelay()

async function relaySymbols(request, length) {
  const reader = request.body.getReader()
  const bytes = new Uint8Array(256)
  let used = 0,
    cancelled = false
  function cancel() {
    cancelled = true
    reader.cancel().catch(() => {})
  }
  const timeout = setTimeout(cancel, uploadTimeout)
  request.signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (cancelled) return null
      if (done) break
      if (!value.byteLength || value.byteLength > bytes.length - used) {
        cancel()
        return null
      }
      bytes.set(value, used)
      used += value.byteLength
    }
  } finally {
    clearTimeout(timeout)
    request.signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
  if (length !== null && used !== Number(length)) return null
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used))
  // Only one field is permitted and ticker symbols never contain colons.
  // Reject repeated members before JSON.parse collapses them into one.
  if (text.indexOf(':') !== text.lastIndexOf(':')) return null
  const body = JSON.parse(text)
  const symbols = body?.symbols
  if (
    !Array.isArray(symbols) ||
    Object.keys(body).length !== 1 ||
    symbols.length < 1 ||
    symbols.length > 6 ||
    new Set(symbols).size !== symbols.length ||
    !symbols.every((s) => typeof s === 'string' && /^[A-Z][A-Z0-9]{0,4}(\.[A-Z])?$/.test(s))
  )
    return null
  return symbols
}

function closeRelaySocket(socket) {
  try {
    socket?.close(1000)
  } catch {}
}

async function relaySocket(key, signal) {
  const control = new AbortController()
  let stop
  const stopped = new Promise((resolve) => {
    stop = () => {
      control.abort()
      resolve(null)
    }
  })
  const timeout = setTimeout(stop, upgradeTimeout)
  signal.addEventListener('abort', stop, { once: true })
  try {
    // Explicitly construct the only permitted upstream request. Never forward
    // the incoming URL, cookies, body, authorization header or response body.
    const pending = fetch('https://ws.twelvedata.com/v1/quotes/price', {
      headers: { Upgrade: 'websocket', 'X-TD-APIKEY': key },
      redirect: 'error',
      signal: control.signal,
    }).then((response) => {
      if (
        control.signal.aborted ||
        response.redirected ||
        response.status !== 101 ||
        !response.webSocket
      ) {
        closeRelaySocket(response.webSocket)
        response.body?.cancel().catch(() => {})
        return null
      }
      return response.webSocket
    })
    return await Promise.race([pending, stopped])
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', stop)
  }
}

function relayMetadata(row) {
  const result = { symbol: row.symbol }
  if (row.currency != null) {
    if (row.currency !== 'USD') return null
    result.currency = row.currency
  }
  if (row.exchange != null) {
    if (
      !['NASDAQ', 'NYSE', 'NYSE AMERICAN', 'NYSE ARCA', 'NYSEARCA', 'AMEX'].includes(row.exchange)
    )
      return null
    result.exchange = row.exchange
  }
  if (row.mic_code != null) {
    if (!['XNAS', 'XNMS', 'XNGS', 'XNCM', 'XNYS', 'XASE', 'ARCX'].includes(row.mic_code))
      return null
    result.mic_code = row.mic_code
  }
  return result
}

// Project known fields into new objects. A provider error can contain request
// details and must never be rendered, logged or copied into the response.
function relayEvent(input, symbols, accepted) {
  // A heartbeat cannot keep a connection awaiting subscription open.
  if (input?.event === 'heartbeat') return accepted.size ? { event: 'heartbeat' } : null
  if (input?.event === 'subscribe-status') {
    accepted.clear()
    const success = [],
      fails = []
    const listings = Array.isArray(input.success) ? input.success : []
    const errors = input.fails ?? []
    for (const symbol of symbols) {
      const rows = listings.filter((m) => m?.symbol === symbol)
      const failed = !Array.isArray(errors) || errors.some((m) => m?.symbol === symbol)
      const meta = rows.length === 1 && !failed && relayMetadata(rows[0])
      if (meta) {
        success.push(meta)
        accepted.set(symbol, meta)
      } else fails.push({ symbol })
    }
    return { event: 'subscribe-status', success, fails }
  }
  if (input?.event !== 'price' || !accepted.has(input.symbol)) return null
  const meta = relayMetadata(input)
  const listing = accepted.get(input.symbol)
  const { timestamp } = input
  let { price } = input
  if (typeof price === 'string' && /^\d{1,9}(\.\d{1,12})?$/.test(price)) price = Number(price)
  if (
    !meta ||
    (meta.exchange && listing.exchange && meta.exchange !== listing.exchange) ||
    (meta.mic_code && listing.mic_code && meta.mic_code !== listing.mic_code) ||
    !Number.isSafeInteger(timestamp) ||
    timestamp <= 0 ||
    timestamp >= 1e10 ||
    !Number.isFinite(price) ||
    price <= 0 ||
    price >= 1e9
  )
    return null
  return { event: 'price', ...meta, timestamp, price }
}

function relayStream(socket, symbols, signal, release) {
  let end
  return new ReadableStream(
    {
      start(controller) {
        const encoder = new TextEncoder()
        const accepted = new Map()
        let closed = false,
          timer,
          deadline,
          lastEvent = Date.now()
        function message({ data }) {
          if (closed || typeof data !== 'string' || data.length > 16384) return
          let input
          try {
            input = JSON.parse(data)
          } catch {
            return
          }
          if (input?.event === 'error') return end()
          const event = relayEvent(input, symbols, accepted)
          if (!event) return
          if (controller.desiredSize <= 0) return end()
          lastEvent = Date.now()
          try {
            controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'))
          } catch {
            return end()
          }
          if (event.event === 'subscribe-status' && !accepted.size) end()
        }
        function beat() {
          if (closed) return
          if (Date.now() - lastEvent >= 35000) return end()
          try {
            socket.send('{"action":"heartbeat"}')
          } catch {
            end()
          }
        }
        end = () => {
          if (closed) return
          closed = true
          release()
          clearTimeout(deadline)
          clearInterval(timer)
          signal.removeEventListener('abort', end)
          socket.removeEventListener('message', message)
          socket.removeEventListener('close', end)
          socket.removeEventListener('error', end)
          closeRelaySocket(socket)
          try {
            controller.close()
          } catch {}
        }
        try {
          socket.addEventListener('message', message)
          socket.addEventListener('close', end)
          socket.addEventListener('error', end)
          signal.addEventListener('abort', end, { once: true })
          deadline = setTimeout(end, streamLifetime)
          timer = setInterval(beat, 10000)
          socket.accept()
          socket.send(
            JSON.stringify({ action: 'subscribe', params: { symbols: symbols.join(',') } }),
          )
        } catch {
          end()
          throw new Error('Stream unavailable')
        }
      },
      cancel() {
        end()
      },
    },
    { highWaterMark: 64 },
  )
}

async function handleRelay(request, reserve) {
  const url = new URL(request.url)
  const headers = request.headers
  if (url.pathname !== '/api/quotes' || /[?#]/.test(request.url)) return relayFailure(404)
  if (request.method !== 'POST') return relayFailure(405)
  if (
    url.protocol !== 'https:' ||
    headers.get('Origin') !== url.origin ||
    (headers.has('Sec-Fetch-Site') && headers.get('Sec-Fetch-Site') !== 'same-origin') ||
    (headers.has('Sec-Fetch-Mode') &&
      !['same-origin', 'cors'].includes(headers.get('Sec-Fetch-Mode'))) ||
    (headers.has('Sec-Fetch-Dest') && headers.get('Sec-Fetch-Dest') !== 'empty')
  )
    return relayFailure(403)
  if (
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers.get('Content-Type') || '') ||
    headers.has('Content-Encoding')
  )
    return relayFailure(415)
  const length = headers.get('Content-Length')
  if (length !== null && (!/^\d{1,3}$/.test(length) || Number(length) > 256))
    return relayFailure(413)
  if (!request.signal || typeof ReadableStream !== 'function') return relayFailure(503)
  const key = headers.get('X-TD-APIKEY') || ''
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(key) || !request.body || request.signal.aborted)
    return relayFailure(400)
  // Reserve synchronously before reading a body or opening a connection.
  const release = reserve()
  if (!release)
    return new Response(null, { status: 429, headers: { ...relayHeaders, 'Retry-After': '3' } })
  let socket,
    body,
    streaming = false
  try {
    const symbols = await relaySymbols(request, length).catch(() => null)
    if (!symbols || request.signal.aborted) return relayFailure(400)
    socket = await relaySocket(key, request.signal)
    if (
      request.signal.aborted ||
      ['accept', 'addEventListener', 'removeEventListener', 'send', 'close'].some(
        (name) => typeof socket?.[name] !== 'function',
      )
    )
      return relayFailure(502)
    body = relayStream(socket, symbols, request.signal, release)
    const response = new Response(body, {
      headers: { ...relayHeaders, 'Content-Type': 'application/x-ndjson; charset=utf-8' },
    })
    streaming = true
    return response
  } catch {
    return relayFailure(502)
  } finally {
    // Once handed off, only the stream's end/cancel path releases the lease.
    if (!streaming) {
      release()
      if (body) body.cancel().catch(() => {})
      else closeRelaySocket(socket)
    }
  }
}
