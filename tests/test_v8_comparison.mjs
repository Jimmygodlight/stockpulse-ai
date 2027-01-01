import assert from 'node:assert/strict'
import test from 'node:test'
import { comparisonCSV } from '../v8/public/compare-tools.js'
import { compareCloses } from '../v8/public/comparison.js'
import { mergeQuotes } from '../v8/public/market.js'

const week = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-12']
const quote = (ticker, prices, dates = week) => ({ ticker, prices, dates, asof: dates.at(-1) })
const spy = quote('SPY', [80, 80, 90, 80, 80, 85])
const stock = quote('XYZ', [80, 100, 75, 50, 80, 90])
const flat = quote('BRK-B', Array(6).fill(41))
const missing = (ticker) => ({
  ticker,
  values: [],
  change: null,
  drawdown: null,
  gap: null,
  close: null,
})

test('Rebase chart percentages, track the worst drop before recovery and subtract SPY returns', () => {
  const before = structuredClone([stock, flat, spy])
  const result = compareCloses([stock, flat], spy, 5)
  assert.deepEqual(result, {
    dates: week,
    rows: [
      {
        ticker: 'XYZ',
        values: [0, 25, -6.25, -37.5, 0, 12.5],
        change: 0.125,
        drawdown: -0.5,
        gap: 0.0625,
        close: 90,
      },
      {
        ticker: 'BRK-B',
        values: [0, 0, 0, 0, 0, 0],
        change: 0,
        drawdown: 0,
        gap: -0.0625,
        close: 41,
      },
    ],
    benchmark: {
      ticker: 'SPY',
      values: [0, 0, 12.5, 0, 0, 6.25],
      change: 0.0625,
      drawdown: -1 / 9,
      gap: 0,
      close: 85,
    },
  })
  assert.notEqual(result.dates, week)
  assert.deepEqual([stock, flat, spy], before)
})

test('Every supported horizon uses exactly the final SPY sessions and resets the peak', () => {
  const dates = Array.from({ length: 253 }, (_, i) =>
    new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10),
  )
  const prices = dates.map((_, i) => 300 - i)
  const reference = quote('SPY', prices, dates)
  for (const n of [1, 5, 21, 63, 126, 252]) {
    const result = compareCloses([quote('A', prices, dates)], reference, n)
    assert.deepEqual(result.dates, dates.slice(-n - 1))
    const [row] = result.rows
    assert.deepEqual(row, { ...result.benchmark, ticker: 'A' })
    assert.equal(row.values.length, n + 1)
    assert.equal(row.values[0], 0)
    assert.equal(row.values.at(-1), row.change * 100)
    assert.equal(row.change, -n / (48 + n))
    assert.equal(row.drawdown, row.change)
    assert.equal(row.gap, 0)
    assert.equal(row.close, 48)
  }
})

test('A newer merged quote uses the matched close, excluding prices and daily moves after SPY', () => {
  const feed = { stocks: [spy], dates: week, asof: spy.asof }
  const market = {
    dates: [...week, '2026-01-13'],
    asof: '2026-01-13',
    stocks: [{ ticker: 'A', prices: [100, 101, 202], price: 202, day: 1 }],
  }
  const [benchmark, newer] = mergeQuotes(feed, market)
  const { dates, rows } = compareCloses([newer], benchmark, 1)
  assert.deepEqual(dates, week.slice(-2))
  assert.deepEqual(rows, [
    { ticker: 'A', values: [0, 1], change: 0.01, drawdown: 0, gap: 0.01 - 0.0625, close: 101 },
  ])
  assert.deepEqual(compareCloses([newer], benchmark, 5).rows, [missing('A')])
})

test('Exports preserve the comparison dates, chart units, true zeros and missing columns', () => {
  const result = compareCloses([stock, quote('NEW', [4], week.slice(-1)), flat], spy, 1)
  assert.equal(
    comparisonCSV(result),
    'Date,XYZ (%),NEW (%),BRK-B (%),SPY (%)\r\n2026-01-09,0,,0,0\r\n2026-01-12,12.5,,0,6.25',
  )
})

test('Insufficient, stale or misaligned histories leave the window and other rows intact', () => {
  const incomplete = [
    quote('LATE', stock.prices.slice(1), week.slice(1)),
    quote('STALE', stock.prices, ['2026-01-02', ...week.slice(0, -1)]),
    quote('GAP', stock.prices, ['2026-01-02', ...week.slice(0, 2), ...week.slice(3)]),
    quote('SHORT', stock.prices.slice(1)),
  ]
  const expected = compareCloses([stock], spy, 5)
  assert.deepEqual(compareCloses([...incomplete, stock], spy, 5), {
    ...expected,
    rows: [...incomplete.map((s) => missing(s.ticker)), ...expected.rows],
  })
})

test('Invalid closes anywhere in the selected range invalidate only that series', () => {
  for (const bad of [null, undefined, NaN, Infinity, -1, 0, '10', [], {}]) {
    for (const index of [0, 3, 5]) {
      const prices = stock.prices.with(index, bad)
      const result = compareCloses([quote('A', prices)], spy, 5)
      assert.deepEqual(result.rows, [missing('A')])
      assert.deepEqual(result.dates, week)
      assert.deepEqual(compareCloses([stock], quote('SPY', prices), 5), {
        dates: [],
        rows: [missing('XYZ')],
        benchmark: null,
      })
    }
  }
  const earlierGap = stock.prices.with(3, null)
  assert.deepEqual(
    compareCloses([quote('XYZ', earlierGap)], spy, 1),
    compareCloses([stock], spy, 1),
  )
})

test('Ambiguous dates, mismatched metadata and overflowing return series fail closed', () => {
  for (const bad of [
    { dates: null },
    { dates: week.with(2, '2026-02-30') },
    { dates: week.with(2, '2026-01-07T00:00Z') },
    { dates: week.with(2, week[1]) },
    { dates: week.with(2, week[4]) },
    { asof: week[4] },
    { prices: null },
    { prices: Array(6) },
    { prices: stock.prices.with(0, Number.MIN_VALUE) },
    { prices: stock.prices.with(0, 1).with(3, Number.MAX_VALUE) },
  ]) {
    assert.deepEqual(compareCloses([{ ...stock, ...bad }], spy, 5).rows, [missing('XYZ')])
    assert.deepEqual(compareCloses([stock], { ...spy, ...bad }, 5), {
      dates: [],
      rows: [missing('XYZ')],
      benchmark: null,
    })
  }
})

test('An absent or short benchmark and invalid horizons never fall back to a different window', () => {
  const empty = { dates: [], rows: [missing('XYZ'), missing('BRK-B')], benchmark: null }
  for (const reference of [undefined, null, stock, quote('SPY', [80, 85], week.slice(-2))])
    assert.deepEqual(compareCloses([stock, flat], reference, 5), empty)
  for (const n of [0, -1, 2, 1.5, '1', null, undefined, NaN, Infinity])
    assert.deepEqual(compareCloses([stock, flat], spy, n), empty)
})

test('Keep at most five unique stock tickers in selection order and reserve SPY for the benchmark', () => {
  const invalid = ['a', '1', 'ABC"', '<img>', 'TOOLONGTICKER', ['ABC'], null]
  const extra = ['C', 'A', 'B', 'D'].map((ticker) => ({ ...stock, ticker }))
  const stocks = [
    null,
    {},
    ...invalid.map((ticker) => ({ ticker })),
    spy,
    stock,
    stock,
    flat,
    ...extra,
  ]
  const { rows } = compareCloses(stocks, spy, 5)
  assert.deepEqual(
    rows.map((r) => r.ticker),
    ['XYZ', 'BRK-B', 'C', 'A', 'B'],
  )
  assert.deepEqual(compareCloses(null, null, 1), { dates: [], rows: [], benchmark: null })
})
