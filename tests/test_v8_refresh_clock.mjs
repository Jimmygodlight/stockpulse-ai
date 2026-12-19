import assert from 'node:assert/strict'
import test from 'node:test'
import { startClock } from '../v8/public/refresh-clock.js'

// Advance a single browser timer deterministically, with no global mocks.
function harness(iso, { visible = true, online = true } = {}) {
  let time = Date.parse(iso)
  let pending = null
  const requests = []
  const reports = []
  const doc = new EventTarget()
  const win = new EventTarget()
  doc.visibilityState = visible ? 'visible' : 'hidden'
  win.navigator = { onLine: online }
  win.setTimeout = (fn, delay) => {
    assert.equal(pending, null, 'only one timer should run')
    assert(delay > 0)
    pending = { fn, at: time + delay }
    return pending
  }
  win.clearTimeout = (id) => {
    if (id === pending) pending = null
  }
  function advance(ms, throttled = false) {
    const target = time + ms
    while (pending && pending.at <= target) {
      const timer = pending
      pending = null
      time = throttled ? target : timer.at
      timer.fn()
    }
    time = target
  }
  const clock = startClock({
    doc,
    win,
    now: () => time,
    refresh() {
      requests.push(time)
    },
    status(report) {
      reports.push(report)
    },
  })
  return {
    ...clock,
    advance,
    requests,
    reports,
    pending: () => pending !== null,
    visibility(show) {
      doc.visibilityState = show ? 'visible' : 'hidden'
      doc.dispatchEvent(new Event('visibilitychange'))
    },
    network(up) {
      win.navigator.onLine = up
      win.dispatchEvent(new Event(up ? 'online' : 'offline'))
    },
  }
}

test('A closed initial display waits for the precise opening, then requests every minute', () => {
  const start = '2026-12-18T14:28:50Z'
  const c = harness(start)
  assert.deepEqual(c.requests, [Date.parse(start)])
  assert.equal(c.reports[0].market.open, false)
  c.advance(69_999)
  assert.equal(c.requests.length, 1)
  assert.equal(c.reports.length, 2)
  assert.equal(c.reports.at(-1).last, Date.parse(start))
  c.advance(1)
  assert.equal(c.reports.at(-1).market.open, true)
  c.advance(120_000)
  const opens = Date.parse('2026-12-18T14:30Z')
  assert.deepEqual(c.requests.slice(1), [opens, opens + 60_000, opens + 120_000])
})

test('Regular and early closes each get a close request and one delayed refresh', () => {
  for (const iso of ['2026-12-18T21:00Z', '2026-12-24T18:00Z', '2028-07-03T17:00Z']) {
    const close = Date.parse(iso)
    const c = harness(new Date(close - 25_000).toISOString())
    c.advance(25_000)
    assert.equal(c.reports.at(-1).market.open, false)
    c.advance(20 * 60_000 - 1)
    assert.deepEqual(c.requests, [close - 25_000, close])
    c.advance(1)
    c.advance(90 * 60_000)
    assert.deepEqual(c.requests, [close - 25_000, close, close + 20 * 60_000])
  }
})

test('Holiday, weekend and unsupported dates only request on load or manual refresh', () => {
  for (const day of ['2026-12-25', '2026-12-26', '2029-01-04']) {
    const c = harness(day + 'T14:00Z')
    c.advance(8 * 3600_000)
    assert.equal(c.requests.length, 1)
    if (day === '2029-01-04') assert.equal(c.reports.at(-1).market, null)
    assert.equal(c.request(), true)
    assert.equal(c.requests.length, 2)
    assert.equal(c.reports.at(-1).last, Date.parse(day + 'T22:00Z'))
  }
})

test('Hidden or offline pages stop polling, wake once and clean up on stop', () => {
  const c = harness('2026-12-18T15:03Z', { visible: false, online: false })
  assert.equal(c.reports.at(-1).last, null)
  assert.equal(c.pending(), false)
  c.network(true)
  assert.equal(c.request(), false)
  assert.equal(c.requests.length, 0)
  c.visibility(true)
  c.network(true)
  c.visibility(true)
  assert.equal(c.requests.length, 1)
  c.advance(60_000)
  assert.equal(c.requests.length, 2)
  c.network(false)
  assert.equal(c.pending(), false)
  assert.equal(c.reports.at(-1).online, false)
  c.advance(120_000)
  assert.equal(c.request(), false)
  c.network(true)
  assert.equal(c.requests.length, 3)
  c.visibility(false)
  assert.equal(c.reports.at(-1).visible, false)
  assert.equal(c.pending(), false)
  c.advance(120_000)
  c.visibility(true)
  assert.equal(c.requests.length, 4)
  c.stop()
  c.stop()
  const reports = c.reports.length
  c.network(false)
  c.network(true)
  c.visibility(false)
  c.visibility(true)
  c.advance(120_000)
  assert.equal(c.request(), false)
  assert.equal(c.pending(), false)
  assert.equal(c.requests.length, 4)
  assert.equal(c.reports.length, reports)
})

test('Manual requests reset the minute interval, and delayed timers coalesce missed polls', () => {
  const c = harness('2026-12-18T15:00:00Z')
  c.advance(59_000)
  assert.equal(c.request(), true)
  c.advance(59_999)
  assert.equal(c.requests.length, 2)
  c.advance(1)
  assert.equal(c.requests.length, 3)
  c.advance(10 * 60_000, true)
  assert.equal(c.requests.length, 4)
  c.advance(60_000)
  assert.equal(c.requests.length, 5)
  c.advance(6 * 3600_000, true)
  assert.equal(c.requests.length, 6)
  c.advance(60_000)
  assert.equal(c.requests.length, 6)
})
