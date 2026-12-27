import assert from 'node:assert/strict'
import test from 'node:test'
import { session } from '../v8/public/session.js'

const at = (stamp) => session(Date.parse(stamp))

test('A regular session includes the opening instant and excludes the closing instant', () => {
  const opens = Date.parse('2026-12-18T14:30Z')
  const closes = Date.parse('2026-12-18T21:00Z')
  assert.deepEqual(session(opens), {
    day: '2026-12-18',
    previous: '2026-12-17',
    tradingDay: true,
    open: true,
    opens,
    closes,
  })
  assert.equal(session(opens - 1).open, false)
  assert.equal(session(closes - 1).open, true)
  assert.equal(session(closes).open, false)
  assert.equal(at('2026-12-19T01:00Z').day, '2026-12-18')
  assert.equal(at('2026-12-19T01:00Z').open, false)
})

test('DST follows New York instead of the viewer’s time zone', () => {
  for (const [day, previous, hour] of [
    ['2027-03-12', '2027-03-11', 14],
    ['2027-03-15', '2027-03-12', 13],
    ['2027-11-05', '2027-11-04', 13],
    ['2027-11-08', '2027-11-05', 14],
    ['2035-03-09', '2035-03-08', 14],
    ['2035-03-12', '2035-03-09', 13],
    ['2035-11-05', '2035-11-02', 14],
  ]) {
    const opens = Date.parse(day + 'T' + hour + ':30Z')
    assert.equal(session(opens).opens, opens)
    assert.equal(session(opens).previous, previous)
    assert.equal(session(opens).open, true)
    assert.equal(session(opens - 1).open, false)
    assert.equal(session(opens).closes, opens + 6.5 * 3600000)
  }
})

test('Holiday closures and weekends skip back to the prior trading date', () => {
  for (const [day, previous] of [
    ['2026-01-01', '2025-12-31'],
    ['2026-07-03', '2026-07-02'],
    ['2026-12-27', '2026-12-24'],
    ['2027-03-26', '2027-03-25'],
    ['2027-06-18', '2027-06-17'],
    ['2027-07-05', '2027-07-02'],
    ['2027-12-24', '2027-12-23'],
    ['2028-01-01', '2027-12-31'],
    ['2028-12-25', '2028-12-22'],
    ['2029-01-01', '2028-12-29'],
    ['2029-03-30', '2029-03-29'],
    ['2032-12-24', '2032-12-23'],
    ['2033-01-01', '2032-12-31'],
    ['2033-06-20', '2033-06-17'],
    ['2034-01-02', '2033-12-30'],
  ]) {
    const clock = at(day + 'T16:00Z')
    assert.equal(clock.tradingDay, false)
    assert.equal(clock.open, false)
    assert.equal(clock.previous, previous)
  }
  assert.equal(at('2027-12-31T20:00Z').open, true)
  assert.equal(at('2028-01-03T16:00Z').previous, '2027-12-31')
})

test('Published 13:00 ET closes are enforced, including summer hours', () => {
  for (const stamp of [
    '2026-11-27T18:00Z',
    '2026-12-24T18:00Z',
    '2027-11-26T18:00Z',
    '2028-07-03T17:00Z',
    '2028-11-24T18:00Z',
    '2029-07-03T17:00Z',
    '2029-11-23T18:00Z',
    '2029-12-24T18:00Z',
  ]) {
    const close = Date.parse(stamp)
    assert.equal(session(close).closes, close)
    assert.equal(session(close - 1).open, true)
    assert.equal(session(close).open, false)
  }
})

test('Projected early closes only apply to trading days, including summer and winter hours', () => {
  for (const stamp of ['2030-11-29T18:00Z', '2034-07-03T17:00Z', '2035-12-24T18:00Z']) {
    const close = Date.parse(stamp)
    assert.equal(session(close).closes, close)
    assert.equal(session(close - 1).open, true)
    assert.equal(session(close).open, false)
  }
  // A weekend holiday does not imply a half-day on the prior trading day.
  assert.equal(at('2032-07-02T19:59Z').open, true)
  assert.equal(at('2032-12-23T20:59Z').open, true)
})

test('Stay offline for unsupported New York dates and invalid clocks', () => {
  assert.equal(at('2026-01-01T04:59Z'), null)
  assert.equal(at('2026-01-01T05:00Z').day, '2026-01-01')
  assert.equal(at('2036-01-01T04:59Z').day, '2035-12-31')
  assert.equal(at('2036-01-01T05:00Z'), null)
  for (const bad of [null, NaN, Infinity, -Infinity, '2026-12-18', 1e30]) {
    assert.equal(session(bad), null)
  }
})
