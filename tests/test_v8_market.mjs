import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { carryBenchmark, mergeQuotes, movers, validMarket } from '../v8/public/market.js'
import { session } from '../v8/public/session.js'

const read = (name) => JSON.parse(readFileSync(new URL('../v8/public/' + name, import.meta.url)))
const research = read('data.json')
const previous = research.stocks.find((s) => s.ticker === 'SPY')
const market = read('market.json')
// Use a standalone scenario so newer snapshots won't invalidate the test.
let next = Date.parse(research.asof + 'T16:00:00Z')
do next += 86400000
while (session(next) && !session(next).tradingDay)
const dates = [...research.dates.slice(1), new Date(next).toISOString().slice(0, 10)]
const chart = {
  ticker: 'SPY',
  provider: 'yahoo',
  dates,
  asof: dates.at(-1),
  prices: [...previous.prices.slice(1, -1), 700, 707],
  volatility: 0.14,
}
const directory = { ...market, asof: chart.asof, dates, benchmark: chart }
const spy = (data) => mergeQuotes(research, data).find((s) => s.ticker === 'SPY')

test('A newer SPY chart keeps research, equity coverage and mover rankings separate', () => {
  assert(validMarket(directory))
  const original = structuredClone(previous)
  const rows = mergeQuotes(research, {
    ...directory,
    benchmark: { ...chart, net: 10, eligible: true },
  })
  const row = rows.find((s) => s.ticker === 'SPY')
  assert.equal(rows.filter((s) => s.ticker === 'SPY').length, 1)
  assert.equal(row.price, 707)
  assert.equal(row.asof, chart.asof)
  assert.deepEqual(row.dates, chart.dates)
  assert.deepEqual(row.prices, chart.prices)
  assert.equal(row.volatility, 0.14)
  assert(Math.abs(row.day - 0.01) < 1e-9)
  assert.equal(row.benchmark, true)
  assert.equal(row.listed, false)
  assert.equal(row.net, null)
  assert.equal(row.eligible, false)
  assert.deepEqual(previous, original)
  for (const forecast of [false, true]) {
    const ranked = movers(rows, forecast, 0, chart.asof)
    assert(![...ranked.highest, ...ranked.lowest].some((r) => r.stock.ticker === 'SPY'))
  }
})

test('Invalid or stale benchmark falls back to the recorded series without losing equities', () => {
  for (const benchmark of [
    undefined,
    { ...chart, asof: research.asof },
    { ...chart, prices: chart.prices.slice(1) },
    { ...chart, prices: [...chart.prices.slice(1), null] },
    { ...chart, dates: [chart.dates[1], ...chart.dates.slice(1)] },
    { ...chart, provider: 'other' },
    { ...chart, ticker: 'QQQ' },
    { ...chart, volatility: -1 },
  ]) {
    const data = { ...directory, benchmark }
    assert(validMarket(data))
    assert.equal(spy(data).price, previous.prices.at(-1))
    assert.equal(spy(data).asof, research.asof)
  }
  const sameDate = { ...chart, dates: research.dates, asof: research.asof }
  assert.equal(
    spy({ ...directory, dates: research.dates, asof: research.asof, benchmark: sameDate }).price,
    previous.prices.at(-1),
  )
})

test('A legacy same-day refresh preserves the verified chart and accepts new prices', () => {
  const candidate = { ...directory, benchmark: undefined }
  const preserved = carryBenchmark(candidate, directory)
  assert.equal(preserved.benchmark, chart)
  assert.equal(candidate.benchmark, undefined)
  assert.equal(
    carryBenchmark({ ...candidate, asof: research.asof }, directory).benchmark,
    undefined,
  )
  assert.equal(carryBenchmark(candidate, undefined), candidate)
  assert.equal(
    carryBenchmark(candidate, { ...directory, benchmark: { ...chart, ticker: 'DIA' } }),
    candidate,
  )
  const corrected = {
    ...directory,
    benchmark: { ...chart, prices: [...chart.prices.slice(0, -1), 710] },
  }
  assert.equal(spy(carryBenchmark(corrected, directory)).price, 710)
})
