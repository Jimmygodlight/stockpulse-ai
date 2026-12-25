import assert from 'node:assert/strict'
import test from 'node:test'
import { relay } from '../v8/hosting/relay.mjs'

const origin = 'https://stockpulse.test'
const key = 'fixture-key-local-only'
const quote = { symbol: 'AAPL', exchange: 'NASDAQ', mic_code: 'XNGS' }
const ack = { event: 'subscribe-status', success: [quote] }
const price = {
  symbol: 'AAPL',
  event: 'price',
  timestamp: 1780140300,
  price: '183.2',
  currency: 'USD',
}
function request({
  headers = {},
  path = '/api/quotes',
  method = 'POST',
  source = origin,
  body,
  signal,
} = {}) {
  const options = {
    method,
    signal,
    headers: {
      Origin: source,
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/json',
      'X-TD-APIKEY': key,
    },
  }
  for (const [name, value] of Object.entries(headers)) {
    if (value === null) delete options.headers[name]
    else options.headers[name] = value
  }
  if (method === 'POST') {
    options.body = body === undefined ? JSON.stringify({ symbols: ['AAPL', 'BRK.B'] }) : body
    if (body instanceof ReadableStream) options.duplex = 'half'
  }
  return new Request(source + path, options)
}

class Socket extends EventTarget {
  accepted = false
  sent = []
  closed = false
  accept() {
    this.accepted = true
  }
  send(data) {
    assert.ok(this.accepted)
    this.sent.push(JSON.parse(data))
  }
  close() {
    this.closed = true
  }
  deliver(input) {
    const data = typeof input === 'string' ? input : JSON.stringify(input)
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
}
function provider(t) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const webSocket = new Socket()
    calls.push({ url, options, webSocket })
    return { status: 101, webSocket }
  })
  t.after(() => {
    for (const { webSocket } of calls) webSocket.dispatchEvent(new Event('close'))
  })
  return calls
}

test('The relay accepts only bounded, same-origin JSON POSTs with a personal key and limited US symbols', async (t) => {
  const calls = provider(t)
  for (const options of [
    { method: 'OPTIONS' },
    { method: 'GET' },
    { path: '/api/quotes/' },
    { path: '/api/quotes?' },
    { path: '/api/quotes?data=1' },
    { source: 'http://stockpulse.test' },
    { headers: { Origin: null } },
    { headers: { Origin: 'null' } },
    { headers: { Origin: 'https://other.test' } },
    { headers: { 'Sec-Fetch-Site': 'same-site' } },
    { headers: { 'Content-Type': 'text/plain' } },
    { headers: { 'Content-Encoding': 'gzip' } },
    { headers: { 'Content-Length': '600' } },
    { headers: { 'X-TD-APIKEY': null } },
    { headers: { 'X-TD-APIKEY': 'a'.repeat(129) } },
    { headers: { 'X-TD-APIKEY': 'bad' } },
    { headers: { 'X-TD-APIKEY': key + '?' } },
    { body: null },
    { body: '{' },
    { body: 'null' },
    { body: JSON.stringify({ symbols: ['AAPL'], extra: true }) },
    ...[
      [],
      ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
      ['AAPL', 'AAPL'],
      ['AAPL', 'MSFT,GOOG'],
      ['BRK-B'],
      ['A..A'],
      ['.A'],
      ['aapl'],
      [2],
      [null],
      [['AAPL']],
      ['EXTENDED'],
      ['AAPL\n'],
    ].map((symbols) => ({ body: JSON.stringify({ symbols }) })),
    {
      body: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(128).fill(32))
          c.enqueue(new Uint8Array(129).fill(32))
        },
      }),
    },
  ]) {
    const response = await relay(request(options))
    assert.ok(response.status >= 400 && response.status < 500)
    assert.equal(await response.text(), '')
    assert.ok(!response.headers.has('Access-Control-Allow-Origin'))
    assert.match(response.headers.get('Cache-Control'), /no-store/)
  }
  assert.equal(calls.length, 0)
})

test('One connection per caller, fixed upstream request, header auth and a small, redacted event schema', async (t) => {
  const calls = provider(t)
  const headers = {
    'Sec-Fetch-Site': null,
    'Content-Type': 'application/json; charset=utf-8',
    'X-Other': 'ignored',
    Cookie: 'ignored',
  }
  const res = await relay(request({ headers }))
  const other = await relay(request({ headers: { 'X-TD-APIKEY': 'separate-local-fixture' } }))
  assert.equal(res.status, 200)
  assert.match(res.headers.get('Content-Type'), /^application\/x-ndjson/)
  assert.match(res.headers.get('Cache-Control'), /no-store/)
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.ok(!res.headers.has('Access-Control-Allow-Origin'))
  assert.equal(calls.length, 2)
  const { url, options, webSocket: socket } = calls[0]
  assert.equal(url, 'https://ws.twelvedata.com/v1/quotes/price')
  assert.equal(options.redirect, 'error')
  assert.deepEqual(options.headers, { Upgrade: 'websocket', 'X-TD-APIKEY': key })
  assert.equal(options.body, undefined)
  assert.ok(socket.accepted)
  assert.deepEqual(socket.sent, [{ action: 'subscribe', params: { symbols: 'AAPL,BRK.B' } }])
  await other.body.cancel()
  assert.ok(calls[1].webSocket.closed)
  assert.ok(!socket.closed)
  socket.deliver(price)
  socket.deliver({ event: 'other', message: key })
  socket.deliver('invalid')
  socket.deliver({
    ...ack,
    success: [{ ...quote, token: key }, { symbol: 'MSFT' }],
    fails: [{ symbol: 'BRK.B', message: key }],
  })
  socket.deliver({ ...price, symbol: 'BRK.B' })
  socket.deliver({ ...price, symbol: 'MSFT' })
  socket.deliver({ ...price, currency: 'AUD' })
  socket.deliver({ ...price, mic_code: 'OTHER' })
  socket.deliver({ ...price, timestamp: 0 })
  socket.deliver({ ...price, price: key })
  socket.deliver({ ...price, price: 0 })
  socket.deliver({ ...price, exchange: key })
  socket.deliver({ ...price, other: ' '.repeat(17000) })
  socket.deliver({ ...price, other: key })
  socket.deliver({ event: 'heartbeat', other: key })
  socket.dispatchEvent(new Event('close'))
  const text = await res.text()
  assert.ok(!text.includes(key))
  assert.deepEqual(
    text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
    [{ ...ack, fails: [{ symbol: 'BRK.B' }] }, { ...price, price: 183.2 }, { event: 'heartbeat' }],
  )
  assert.ok(socket.closed)
})

test('Handshake exceptions, refused upgrades and unsupported servers fail closed without returning provider text', async (t) => {
  const stub = t.mock.method(globalThis, 'fetch', async () => {
    throw Error(key)
  })
  for (const connect of [
    async () => {
      throw Error(key)
    },
    async () => new Response(key, { status: 401 }),
    async () => new Response(key),
    async () => ({ status: 101 }),
    async () => ({
      status: 101,
      webSocket: Object.assign(new Socket(), {
        accept() {
          throw Error(key)
        },
      }),
    }),
    async () => ({
      status: 101,
      webSocket: Object.assign(new Socket(), {
        send() {
          throw Error(key)
        },
      }),
    }),
  ]) {
    stub.mock.mockImplementation(connect)
    const response = await relay(request())
    assert.equal(response.status, 502)
    assert.equal(await response.text(), '')
  }
})

test('Aborted handshakes and upstream timeouts close any late-arriving socket', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let finish
  t.mock.method(
    globalThis,
    'fetch',
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  for (const abort of [true, false]) {
    const control = new AbortController()
    const result = relay(request({ signal: control.signal }))
    await new Promise(setImmediate)
    if (abort) control.abort()
    else t.mock.timers.tick(8000)
    assert.equal((await result).status, 502)
    const webSocket = new Socket()
    finish({ status: 101, webSocket })
    await new Promise(setImmediate)
    assert.ok(webSocket.closed)
  }
})

test('Disconnect, error, empty subscriptions and stalled consumers release the upstream channel', async (t) => {
  const calls = provider(t)
  for (const type of ['abort', 'error', 'empty', 'backpressure']) {
    const control = new AbortController()
    const res = await relay(request({ signal: control.signal }))
    const socket = calls.at(-1).webSocket
    if (type === 'abort') control.abort()
    if (type === 'error') socket.dispatchEvent(new Event('error'))
    if (type === 'empty') socket.deliver({ event: 'subscribe-status', success: [], message: key })
    if (type === 'backpressure') for (let i = 0; i < 70; i++) socket.deliver({ event: 'heartbeat' })
    assert.ok(socket.closed, type)
    assert.ok(!(await res.text()).includes(key))
  }
})

test('Heartbeat is fixed, idle channels close, active channels have a hard deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1 })
  const calls = provider(t)
  const res = await relay(request())
  const socket = calls[0].webSocket
  t.mock.timers.tick(10000)
  assert.deepEqual(socket.sent[1], { action: 'heartbeat' })
  t.mock.timers.tick(30000)
  assert.ok(socket.closed)
  assert.equal(await res.text(), '')
  const active = await relay(request())
  const second = calls[1].webSocket
  for (let i = 0; i < 45; i++) {
    assert.ok(!second.closed)
    second.deliver({ event: 'heartbeat' })
    t.mock.timers.tick(20000)
  }
  assert.ok(second.closed)
  const sent = second.sent.length
  t.mock.timers.tick(50000)
  assert.equal(second.sent.length, sent)
  await active.body.cancel()
})

test('Bodies that are aborted or stop sending bytes fail before the provider call', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = provider(t)
  for (const abort of [false, true]) {
    let cancelled = false
    const control = new AbortController()
    const body = new ReadableStream({
      cancel() {
        cancelled = true
      },
    })
    const result = relay(request({ body, signal: control.signal }))
    if (abort) control.abort()
    else t.mock.timers.tick(5000)
    assert.equal((await result).status, 400)
    assert.ok(cancelled)
  }
  assert.equal(calls.length, 0)
})

test('A provider error event cannot forward diagnostic details', async (t) => {
  const calls = provider(t)
  const res = await relay(request())
  const { webSocket } = calls[0]
  webSocket.deliver({ event: 'error', message: key })
  assert.ok(webSocket.closed)
  assert.equal(await res.text(), '')
})
