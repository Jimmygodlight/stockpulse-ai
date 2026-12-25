import assert from 'node:assert/strict'
import test from 'node:test'
import { dayWidget, mountWidget, pricesWidget, screenerWidget } from '../v8/public/widget.js'

const origin = 'https://www.tradingview-widget.com'
const hello = { bridge: 'tv-wc-bridge', v: 1, t: 'hello', widget: 'advanced-chart' }
const ready = { t: 'status', state: 'ready' }
const noData = { t: 'status', state: 'error', errorType: 'no-data' }

// Simulate the provider lifecycle without loading third-party scripts or requesting quotes.
function fixture(t) {
  const { document, window, MessageChannel } = globalThis
  t.after(() => Object.assign(globalThis, { document, window, MessageChannel }))
  const listeners = new Set()
  const timers = new Map()
  const events = []
  const replies = []
  const frame = {
    contentWindow: { postMessage: (...args) => replies.push(args) },
    setAttribute(key, value) {
      this[key] = value
    },
    remove() {
      this.removed = true
    },
  }
  const host = { append: (child) => assert.equal(child, frame) }
  const win = {
    location: new URL('https://stockpulse.test/?private-query#private-route'),
    addEventListener(name, fn) {
      if (name === 'message') listeners.add(fn)
    },
    removeEventListener(name, fn) {
      if (name === 'message') listeners.delete(fn)
    },
    setTimeout(fn, delay) {
      timers.set(fn, delay)
      return fn
    },
    clearTimeout(fn) {
      timers.delete(fn)
    },
  }
  const port = {
    close() {
      this.closed = true
    },
  }
  class Channel {
    port1 = port
    port2 = {}
  }
  Object.assign(globalThis, {
    window: win,
    document: { createElement: () => frame, documentElement: { dataset: { theme: 'light' } } },
    MessageChannel: Channel,
  })
  return {
    frame,
    port,
    events,
    replies,
    timers,
    listeners,
    send(data, other = {}) {
      for (const fn of listeners) fn({ origin, source: frame.contentWindow, data, ...other })
    },
    mount(config = dayWidget('NYSE:MSI')) {
      return mountWidget(host, config, {
        onReady: () => events.push('ready'),
        onError: () => events.push('error'),
      })
    },
  }
}

test('Charts require the expected TradingView frame and a ready status on its own port', (t) => {
  const { mount, frame, events, send, port, replies, timers } = fixture(t)
  const stop = mount()
  const url = new URL(frame.src)
  assert.equal(url.origin, origin)
  assert.equal(url.pathname, '/embed-widget/advanced-chart/')
  assert.equal(frame.referrerPolicy, 'no-referrer')
  const settings = JSON.parse(decodeURIComponent(url.hash.slice(1)))
  assert.equal(settings.symbol, 'NYSE:MSI')
  assert.equal(settings.wc, 1)
  assert.doesNotMatch(decodeURIComponent(frame.src), /private-query|private-route/)
  assert.match(frame.sandbox, /allow-scripts/)
  assert.match(frame.sandbox, /allow-same-origin/)
  assert.doesNotMatch(frame.sandbox, /allow-top-navigation/)
  frame.onload?.()
  send(hello, { origin: 'null' })
  send(hello, { origin: origin + '.example' })
  send(hello, { source: {} })
  for (const data of [null, ready, { ...hello, v: 2 }, { ...hello, widget: 'screener' }]) send(data)
  assert.deepEqual(replies, [])
  send(hello)
  send(hello)
  assert.equal(replies.length, 1)
  const [ack, target, ports] = replies[0]
  assert.deepEqual(ack, { bridge: hello.bridge, v: 1, t: 'ack' })
  assert.equal(target, origin)
  assert.equal(ports.length, 1)
  port.onmessage({ data: { t: 'link', state: 'ready' } })
  assert.deepEqual(events, [])
  assert.equal(frame.inert, true)
  assert.deepEqual([...timers.values()], [12000])
  port.onmessage({ data: ready })
  assert.equal(frame.inert, false)
  assert.equal(timers.size, 0)
  port.onmessage({ data: noData })
  assert.deepEqual(events, ['ready', 'error'])
  assert.ok(port.closed)
  stop()
})

test('An unresponsive chart cannot keep spinning after its frame loads', (t) => {
  const { mount, frame, send, timers, listeners, events, replies } = fixture(t)
  const stop = mount()
  frame.onload?.()
  const [timeout] = timers.keys()
  timeout()
  send(hello)
  assert.equal(replies.length, 0)
  assert.equal(listeners.size, 0)
  assert.ok(frame.removed)
  stop()
  assert.deepEqual(events, ['error'])
})

test('A handshake without a rendered chart still times out and discards late replies', (t) => {
  const { mount, send, timers, events, port } = fixture(t)
  mount()
  send(hello)
  const notify = port.onmessage
  const [timeout] = timers.keys()
  timeout()
  notify({ data: ready })
  assert.ok(port.closed)
  assert.deepEqual(events, ['error'])
})

test('Only the classic quotes table uses document load, without listening for messages', (t) => {
  const { mount, frame, timers, listeners, events } = fixture(t)
  const stop = mount(pricesWidget('Watchlist', ['NYSE:MSI']))
  assert.equal(new URL(frame.src).pathname, '/embed-widget/market-quotes/')
  assert.equal(listeners.size, 0)
  frame.onload()
  assert.equal(timers.size, 0)
  assert.deepEqual(events, ['ready'])
  stop()
})

test('Closing or refreshing a screener invalidates queued callbacks and closes its port', (t) => {
  const { mount, send, port, timers, listeners, events } = fixture(t)
  const stop = mount(screenerWidget('gainers'))
  send({ ...hello, widget: 'screener' })
  const notify = port.onmessage
  const [timeout] = timers.keys()
  stop()
  assert.ok(port.closed)
  assert.equal(timers.size, 0)
  assert.equal(listeners.size, 0)
  notify({ data: ready })
  timeout()
  assert.deepEqual(events, [])
})

test('Only supported screens and bounded groups of listed symbols can be embedded', () => {
  assert.throws(() => screenerWidget('other'))
  assert.throws(() => pricesWidget('private group', ['NYSE:MSI']))
  assert.throws(() => pricesWidget('Watchlist', []))
  assert.throws(() => pricesWidget('Watchlist', Array(9).fill('NYSE:MSI')))
  for (const symbol of ['MSI', 'NYSE:MSI?x', 'OTC:MSI', 'NASDAQ:MSI/']) {
    assert.throws(() => dayWidget(symbol))
    assert.throws(() => pricesWidget('Stocks', ['NYSE:MSI', symbol]))
  }
})

test('The scripted sandbox can only load provider frames on a different origin', (t) => {
  const { mount } = fixture(t)
  assert.throws(() => mount({ ...dayWidget('NYSE:MSI'), kind: '../other' }))
  window.location = new URL(origin)
  assert.throws(() => mount())
})
