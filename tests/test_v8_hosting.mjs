import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { bundle } from '../v8/hosting/build.mjs'
import { QuoteChannel, canRelay } from '../v8/public/quote-channel.js'

const root = new URL('../v8/public/', import.meta.url)
const source = await bundle()
const site = (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64')))
  .default
const call = (path, options) => site.fetch(new Request('https://stockpulse.test' + path, options))

test('Worker serves only the published assets with correct types and no secret transport in URLs', async () => {
  for (const name of await readdir(root)) {
    const response = await call('/' + name)
    assert.equal(response.status, 200, name)
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.equal(response.headers.get('Cross-Origin-Resource-Policy'), 'same-origin', name)
    assert.equal(response.headers.get('X-Frame-Options'), 'DENY', name)
    const expected = await readFile(new URL(name, root))
    if (name === 'index.html') {
      assert.match(await response.text(), /name="stockpulse-stream" content="v1"/)
      assert.doesNotMatch(expected.toString(), /name="stockpulse-stream"/)
    } else assert.ok(Buffer.from(await response.arrayBuffer()).equals(expected), name)
  }
  assert.doesNotMatch(source, /[?&]apikey=/i)
  for (const path of ['/', '/data.json', '/app.js', '/widget.html', '/unpublished']) {
    const r = await call(path, { method: 'HEAD' })
    assert.equal(await r.text(), '')
    assert.equal(r.headers.get('Referrer-Policy'), 'no-referrer')
    assert.match(r.headers.get('Strict-Transport-Security'), /max-age=31536000/)
    assert.match(r.headers.get('Permissions-Policy'), /camera=\(\)/)
    assert.equal(r.headers.get('Cross-Origin-Opener-Policy'), 'same-origin')
  }
  assert.equal((await call('/unpublished')).status, 404)
  assert.equal((await call('/index.html', { method: 'POST' })).status, 405)
})

test('Static and hosted pages restrict TradingView to the three cross-origin frame paths', async () => {
  const response = await call('/')
  const policy = response.headers.get('Content-Security-Policy')
  const page = await response.text()
  const meta = page.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1]
  const shared = policy.split('; ').filter((s) => !s.startsWith('frame-ancestors'))
  assert.deepEqual(meta.split('; ').sort(), shared.sort())
  assert.ok(page.indexOf(meta) < page.indexOf('<script'))
  assert.match(policy, /frame-ancestors 'none'/)
  for (const rule of [
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "script-src 'self'",
    "script-src-attr 'none'",
    "worker-src 'none'",
  ])
    assert.ok(shared.includes(rule))
  const embeds = ['advanced-chart', 'screener', 'market-quotes'].map(
    (name) => `https://www.tradingview-widget.com/embed-widget/${name}/`,
  )
  assert.deepEqual(
    shared.filter((s) => s.startsWith('frame-src ')),
    ['frame-src ' + embeds.join(' ')],
  )
  for (const directive of shared) {
    if (!directive.startsWith('frame-src '))
      assert.doesNotMatch(directive, /tradingview|unsafe-eval|wss:/)
  }
})

test('The retired wrapper and all unpublished paths deny scripts and framing', async () => {
  for (const path of ['/widget.html', '/unpublished']) {
    const response = await call(path)
    assert.equal(response.status, 404)
    assert.equal(response.headers.get('X-Frame-Options'), 'DENY')
    assert.equal(response.headers.get('Cross-Origin-Resource-Policy'), 'same-origin')
    const policy = response.headers.get('Content-Security-Policy')
    assert.match(policy, /default-src 'none'/)
    assert.match(policy, /frame-ancestors 'none'/)
    assert.doesNotMatch(policy, /script-src|frame-src|tradingview/)
  }
})

test('Unauthenticated local fixture does not reach the provider or get cached', async () => {
  const response = await call('/api/quotes', {
    method: 'POST',
    headers: { Origin: 'https://stockpulse.test', 'Content-Type': 'application/json' },
    body: '{}',
  })
  assert.equal(response.status, 400)
  assert.match(response.headers.get('Cache-Control'), /no-store/)
  assert.equal(response.headers.has('Access-Control-Allow-Origin'), false)
})
test('The bundled Worker limits the relay across requests without blocking dashboard files', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1 })
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }))
  const connect = () =>
    call('/api/quotes', {
      method: 'POST',
      headers: {
        Origin: 'https://stockpulse.test',
        'Content-Type': 'application/json',
        'X-TD-APIKEY': 'fixture-key-local-only',
      },
      body: JSON.stringify({ symbols: ['AAPL'] }),
    })
  for (let i = 0; i < 48; i++) assert.equal((await connect()).status, 502)
  const busy = await connect()
  assert.equal(fetch.mock.callCount(), 48)
  assert.equal(busy.status, 429)
  assert.equal(busy.headers.get('Retry-After'), '3')
  assert.match(busy.headers.get('Cache-Control'), /no-store/)
  assert.equal(busy.headers.get('X-Frame-Options'), 'DENY')
  assert.equal(await busy.text(), '')
  assert.equal((await call('/')).status, 200)
  assert.equal((await call('/app.js')).status, 200)
})
test('Only an HTTPS relay-enabled build can show the optional streaming control', (t) => {
  const old = { document: globalThis.document, location: globalThis.location }
  t.after(() => Object.assign(globalThis, old))
  globalThis.location = { protocol: 'https:' }
  globalThis.document = { querySelector: () => null }
  assert.ok(!canRelay())
  document.querySelector = () => ({ content: 'v1' })
  assert.ok(canRelay())
  globalThis.location = { protocol: 'http:' }
  assert.ok(!canRelay())
})
test('Client sends the credential only by same-origin header and cancels the stream on disconnect', async () => {
  const key = 'private-local-test-value'
  const calls = [],
    events = []
  let controller
  const channel = new QuoteChannel(async (url, options) => {
    calls.push({ url, options })
    return new Response(
      new ReadableStream({
        start(c) {
          controller = c
        },
      }),
      { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } },
    )
  })
  channel.onmessage = ({ data }) => events.push(JSON.parse(data))
  const pending = channel.subscribe(key, ['AAPL'])
  const { url, options } = calls[0]
  assert.equal(url, '/api/quotes')
  assert.equal(options.headers['X-TD-APIKEY'], key)
  assert.deepEqual(JSON.parse(options.body), { symbols: ['AAPL'] })
  assert.equal(options.redirect, 'error')
  assert.equal(options.mode, 'same-origin')
  assert.equal(options.referrerPolicy, 'strict-origin')
  assert.equal(options.credentials, 'omit')
  assert.equal(options.cache, 'no-store')
  const encode = (s) => new TextEncoder().encode(s)
  controller.enqueue(encode('{"event":"heart'))
  controller.enqueue(encode('beat"}\n{"event":"price"}\n'))
  await new Promise(setImmediate)
  assert.deepEqual(events, [{ event: 'heartbeat' }, { event: 'price' }])
  channel.close()
  assert.ok(options.signal.aborted)
  controller.close()
  await pending
})
test('Relay errors never display provider messages or headers', async () => {
  for (const request of [
    async () => new Response('provider detail', { status: 403 }),
    async () => new Response('unexpected', { headers: { 'content-type': 'text/html' } }),
    async () =>
      new Response('a'.repeat(17000), { headers: { 'content-type': 'application/x-ndjson' } }),
    async () => {
      throw Error('provider detail')
    },
  ]) {
    const events = []
    const channel = new QuoteChannel(request)
    channel.onerror = (...args) => events.push(args)
    channel.onmessage = (...args) => events.push(args)
    await channel.subscribe('local-fixture-secret', ['ABC'])
    assert.deepEqual(events, [[]])
  }
})
