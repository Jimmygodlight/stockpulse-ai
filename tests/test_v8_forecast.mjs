import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  forecastWindow,
  historicalRange,
  scenarioRange,
  signalDrivers,
} from '../v8/public/forecast.js'

const feed = JSON.parse(readFileSync(new URL('../v8/public/data.json', import.meta.url)))

test('Planned entry and exit match the paper ledger across holidays, DST and early closes', () => {
  for (const { date, entryDate, exitDate } of feed.paper.signals) {
    assert.deepEqual(forecastWindow(date), { entryDate, exitDate })
  }
  // Independently computed with v61.journal.SESSION, used by v8.paper.
  for (const [date, entryDate, exitDate] of [
    ['2026-12-21', '2026-12-22', '2027-02-19'],
    ['2026-12-24', '2026-12-28', '2027-02-24'],
    ['2027-03-12', '2027-03-15', '2027-05-10'],
    ['2027-11-24', '2027-11-26', '2028-01-24'],
    ['2028-11-01', '2028-11-02', '2028-12-29'],
    ['2028-11-02', '2028-11-03', '2029-01-02'],
    ['2028-12-29', '2029-01-02', '2029-02-28'],
    ['2029-07-03', '2029-07-05', '2029-08-29'],
    ['2029-12-24', '2029-12-26', '2030-02-22'],
    ['2032-12-31', '2033-01-03', '2033-03-01'],
    ['2033-06-17', '2033-06-21', '2033-08-16'],
    ['2035-11-01', '2035-11-02', '2035-12-31'],
  ]) {
    assert.deepEqual(forecastWindow(date), { entryDate, exitDate })
  }
})

test('An invalid cutoff or unsupported end date never produces a guessed window', () => {
  for (const date of [
    null,
    '',
    '2026-2-3',
    '2026-02-30',
    '2026-12-25',
    '2026-12-26',
    '2025-12-31',
    '2030-01-01',
    '2035-11-02',
    '2035-12-31',
    '2036-01-02',
  ]) {
    assert.equal(forecastWindow(date), null, date)
  }
})

test('Illustrative scenarios scale annualized volatility around the net estimate and cap losses at 100%', () => {
  const stock = { eligible: true, net: 0.05, volatility: 0.3 }
  const width = 0.3 * Math.sqrt(40 / 252)
  assert.deepEqual(scenarioRange(stock), { low: 0.05 - width, high: 0.05 + width })
  const extreme = scenarioRange({ ...stock, net: -0.6, volatility: 5 })
  assert.equal(extreme.low, -1)
  assert.ok(extreme.high > 1)
  for (const overrides of [
    { eligible: false },
    { eligible: 'false' },
    { net: null },
    { net: NaN },
    { net: -1.01 },
    { net: '0.02' },
    { volatility: 0 },
    { volatility: -0.1 },
    { volatility: null },
    { volatility: Infinity },
    { net: Number.MAX_VALUE, volatility: Number.MAX_VALUE },
  ]) {
    assert.equal(scenarioRange({ ...stock, ...overrides }), null)
  }
  assert.equal(scenarioRange(null), null)
})

test('Range is the middle 80% of 213 overlapping 40-session close returns, independent of the forecast', () => {
  const prices = Object.freeze(Array.from({ length: 253 }, (_, i) => 100 + i))
  const result = historicalRange({ prices, net: -0.99 })
  assert.equal(result.count, 213)
  // Sorted changes are 40/312, 40/311, …, 40/100. Interpolate at 21.2 and 190.8.
  assert.ok(Math.abs(result.low - ((0.8 * 40) / 291 + (0.2 * 40) / 290)) < 1e-12)
  assert.ok(Math.abs(result.high - ((0.2 * 40) / 122 + (0.8 * 40) / 121)) < 1e-12)
  assert.deepEqual(result, historicalRange({ prices, net: 0.99 }))
  assert.deepEqual(historicalRange({ prices: Array(253).fill(200) }), {
    low: 0,
    high: 0,
    count: 213,
  })
})

test('Suppress the range for incomplete years, extra quotes and price gaps', () => {
  const prices = Array(253).fill(100)
  for (const stock of [
    null,
    {},
    { prices: '100' },
    { prices: prices.slice(1) },
    { prices: [...prices, 90] },
  ]) {
    assert.equal(historicalRange(stock), null)
  }
  for (const bad of [0, -1, null, '100', NaN, Infinity, undefined]) {
    assert.equal(historicalRange({ prices: prices.with(60, bad) }), null)
  }
})

test('Describe only the two reported ranking factors, independent of forecast direction', () => {
  const stock = {
    eligible: true,
    growth: 0.125,
    net: -0.1,
    explanation:
      'Price trend adds 0.39 to the V6 score. Revenue growth subtracts 0.02. V7 estimates a return.',
  }
  assert.deepEqual(signalDrivers(stock), [
    'Price trend raised the ranking score.',
    'Revenue growth (+12.5% year over year) lowered the ranking score.',
  ])
  stock.explanation =
    'Financial quality subtracts 0.03 from the V6 score. Price trend has little effect on the V6 score.'
  assert.deepEqual(signalDrivers(stock), [
    'Financial quality lowered the ranking score.',
    'Price trend had little effect on the ranking score.',
  ])
  assert.deepEqual(signalDrivers({ ...stock, eligible: false }), [])
  assert.deepEqual(signalDrivers({ ...stock, explanation: '<script>V6</script>' }), [])
  assert.deepEqual(signalDrivers(undefined), [])
})

test('Every eligible bundled forecast has a complete historical window and two plain-language reasons', () => {
  for (const stock of feed.stocks) {
    const reasons = signalDrivers(stock)
    assert.equal(reasons.length, stock.eligible ? 2 : 0, stock.ticker)
    assert.doesNotMatch(reasons.join(' '), /\bV\d|<|>/)
    if (stock.eligible) assert.equal(historicalRange(stock)?.count, 213, stock.ticker)
  }
})
