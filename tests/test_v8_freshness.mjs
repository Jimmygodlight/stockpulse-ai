import assert from 'node:assert/strict'
import test from 'node:test'
import { expectedClose, nextClose, watchFeeds } from '../v8/public/freshness.js'

test('Daily updates target the last completed US session at the bell, even after a DST change', () => {
  for (const [bell, previous] of [
    ['2026-12-18T21:00Z', '2026-12-17'],
    ['2026-12-24T18:00Z', '2026-12-23'],
    ['2027-03-15T20:00Z', '2027-03-12'],
    ['2027-11-08T21:00Z', '2027-11-05'],
    ['2028-07-03T17:00Z', '2028-06-30'],
    ['2029-07-03T17:00Z', '2029-07-02'],
    ['2035-12-24T18:00Z', '2035-12-21'],
  ]) {
    const at = Date.parse(bell)
    assert.equal(expectedClose(at - 1), previous)
    assert.equal(expectedClose(at), bell.slice(0, 10))
  }
})

test('Holidays and weekends keep the prior close current, with no guesses outside the calendar', () => {
  for (const at of [
    '2026-12-24T23:55Z',
    '2026-12-25T19:00Z',
    '2026-12-26T21:00Z',
    '2026-12-28T15:00Z',
  ]) {
    assert.equal(expectedClose(Date.parse(at)), '2026-12-24')
  }
  assert.equal(expectedClose(Date.parse('2026-12-20T02:00Z')), '2026-12-18')
  assert.equal(expectedClose(Date.parse('2029-01-01T05:00Z')), '2028-12-29')
  assert.equal(expectedClose(Date.parse('2036-01-01T05:00Z')), null)
  assert.equal(expectedClose(NaN), null)
})

function setup(refresh, visible = true) {
  const win = new EventTarget()
  const doc = new EventTarget()
  win.navigator = { onLine: true }
  doc.visibilityState = visible ? 'visible' : 'hidden'
  let timer = null
  win.setTimeout = (fn, delay) => {
    assert.equal(timer, null, 'only one daily check may be scheduled')
    assert.equal(delay, 300000)
    timer = fn
    return fn
  }
  win.clearTimeout = (id) => {
    if (id === timer) timer = null
  }
  const stop = watchFeeds(refresh, { win, doc })
  return {
    stop,
    pending: () => timer !== null,
    tick() {
      assert(timer)
      const fn = timer
      timer = null
      return fn()
    },
    show(visible) {
      doc.visibilityState = visible ? 'visible' : 'hidden'
      doc.dispatchEvent(new Event('visibilitychange'))
    },
    connect(online) {
      win.navigator.onLine = online
      win.dispatchEvent(new Event(online ? 'online' : 'offline'))
    },
  }
}

test('Poll every five minutes after the initial load and resume once per visible online transition', async () => {
  let calls = 0
  const ui = setup(() => ++calls)
  assert.equal(calls, 0)
  await ui.tick()
  assert.equal(calls, 1)
  ui.show(false)
  assert(!ui.pending())
  ui.connect(false)
  ui.show(true)
  assert(!ui.pending())
  ui.connect(true)
  ui.connect(true)
  ui.show(true)
  await new Promise(setImmediate)
  assert.equal(calls, 2)
  await ui.tick()
  assert.equal(calls, 3)
  ui.stop()
  ui.stop()
  ui.show(false)
  ui.show(true)
  assert.equal(calls, 3)
  assert(!ui.pending())
})

test('A hidden start stays idle, and a failed refresh can recover on the next tick', async () => {
  let calls = 0
  const ui = setup(async () => {
    if (++calls === 1) throw Error('Feed unavailable')
  }, false)
  assert(!ui.pending())
  ui.show(true)
  await new Promise(setImmediate)
  await ui.tick()
  assert.equal(calls, 2)
  ui.stop()
})

test('Network flaps coalesce while a request runs, and stopping prevents later rescheduling', async () => {
  let calls = 0
  let finish
  const ui = setup(() => {
    calls++
    return new Promise((resolve) => {
      finish = resolve
    })
  })
  ui.tick()
  ui.connect(false)
  ui.connect(true)
  ui.show(false)
  ui.show(true)
  assert(!ui.pending())
  assert.equal(calls, 1)
  finish()
  await new Promise(setImmediate)
  assert.equal(calls, 2)
  ui.show(false)
  ui.show(true)
  ui.stop()
  finish()
  await new Promise(setImmediate)
  assert.equal(calls, 2)
  assert(!ui.pending())
})

test('The next closing bell considers early closes, holidays, DST and calendar limits', () => {
  for (const [at, expected] of [
    ['2026-12-24T17:59:00Z', '2026-12-24T18:00:00Z'],
    ['2026-12-24T18:00:00Z', '2026-12-28T21:00:00Z'],
    ['2026-12-27T09:02:00Z', '2026-12-28T21:00:00Z'],
    ['2027-03-14T04:59:00Z', '2027-03-15T20:00:00Z'],
    ['2027-11-07T04:30:00Z', '2027-11-08T21:00:00Z'],
  ])
    assert.equal(nextClose(Date.parse(at))?.closes, Date.parse(expected))
  assert.equal(nextClose(Date.parse('2028-12-31T21:00:00Z')).day, '2029-01-02')
  assert.equal(nextClose(Date.parse('2035-12-31T21:00:00Z')), null)
  assert.equal(nextClose(NaN), null)
})
