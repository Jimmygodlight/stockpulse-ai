import assert from 'node:assert/strict'
import test from 'node:test'
import { studyControls, studySeries, toggleStudy } from '../v8/public/studies.js'

const history = (n) => ({
  prices: Array.from({ length: n }, (_, i) => i + 1),
  dates: Array.from({ length: n }, (_, i) =>
    new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10),
  ),
})
const averages = ['sma20', 'sma50', 'sma200']
const all = [...averages, 'bb20']

test('One-week views include prior observations and retain the exact full-chart study values', () => {
  const stock = history(253)
  const full = studySeries(stock, 252, all)
  const week = studySeries(stock, 5, all)
  assert.equal(full.length, 5)
  for (let i = 0; i < week.length; i++) {
    assert.equal(full[i].values.length, 253)
    assert.deepEqual(week[i].values, full[i].values.slice(-6))
  }
  assert.deepEqual(
    studySeries(stock, 5, averages).map((s) => [s.name, s.values[0], s.values.at(-1)]),
    [
      ['SMA 20', 238.5, 243.5],
      ['SMA 50', 223.5, 228.5],
      ['SMA 200', 148.5, 153.5],
    ],
  )
  stock.prices[252] = 1000
  const revision = studySeries(stock, 5, all)
  for (let i = 0; i < week.length; i++) {
    assert.deepEqual(revision[i].values.slice(0, -1), week[i].values.slice(0, -1))
    assert.notEqual(revision[i].values.at(-1), week[i].values.at(-1))
  }
})

test('Bollinger envelopes use two population standard deviations and an inclusive 20-close mean', () => {
  const stock = history(21)
  const [upper, lower] = studySeries(stock, 20, ['bb20'])
  assert.equal(upper.values[18], null)
  assert.equal(lower.values[18], null)
  assert.equal(upper.values[19], 10.5 + 2 * Math.sqrt(33.25))
  assert.equal(lower.values[20], 11.5 - 2 * Math.sqrt(33.25))
  stock.prices.fill(1.25)
  for (const line of studySeries(stock, 5, ['bb20', 'sma20']))
    assert.deepEqual(line.values, [null, null, null, null, 1.25, 1.25])
})

test('A gap clears the lookback until a complete sequence is published', () => {
  const stock = history(52)
  for (const value of [NaN, null, undefined, Infinity, -2, 0]) {
    stock.prices[30] = value
    const lines = studySeries(stock, 51, all)
    assert.equal(lines.length, 3)
    for (const { values } of lines) {
      assert(values.slice(0, 19).every((v) => v === null))
      assert(values.slice(19, 30).every(Number.isFinite))
      assert(values.slice(30, 50).every((v) => v === null))
      assert(values.slice(50).every(Number.isFinite))
    }
  }
  stock.prices[48] = null
  assert.deepEqual(studySeries(stock, 5, all), [])
  assert.match(studyControls(stock, all, 5), /20 consecutive closes/)
})

test('Toggle only known and available studies and retain selection for other symbols', () => {
  const stock = history(60)
  const active = toggleStudy(stock, [], 'sma50', 21)
  assert.deepEqual(active, ['sma50'])
  assert.deepEqual(toggleStudy(stock, active, 'sma50', 21), [])
  for (const key of ['sma200', 'sma21', 'constructor', 'bb20">']) {
    assert.equal(toggleStudy(stock, active, key, 21), active)
  }
  const html = studyControls(stock, all, 21)
  assert.match(html, /data-study="sma50" aria-pressed="true"/)
  assert.match(html, /data-study="sma200" aria-pressed="false" disabled/)
  assert.match(html, /Needs 200 consecutive closes/)
  assert.match(html, /Bollinger bands/)
  assert.doesNotMatch(studyControls(stock, [], 21), /aria-pressed="true"/)
  assert.deepEqual(studySeries(stock, 21, []), [])
  for (const n of [0, -1, 0.1, 60, NaN, undefined]) assert.deepEqual(studySeries(stock, n, all), [])
  stock.dates.pop()
  assert.deepEqual(studySeries(stock, 21, all), [])
})

// Minimal chart DOM for study-specific path, tooltip and warmup behavior.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
}
globalThis.document = { createElement: () => ({ style: {} }) }
const { chart, clearCharts } = await import('../v8/public/charts.js')
test('Inspect each study on the same dated crosshair, preserving close tags and gaps', () => {
  const stock = history(50)
  const tip = {
    style: {},
    offsetWidth: 130,
    offsetHeight: 80,
    append(row) {
      this.textContent += row.textContent
    },
  }
  const cursor = {}
  const day = { style: {}, offsetWidth: 136 }
  const nodes = {
    '.tip': tip,
    '.axis-day': day,
    '.cursor': cursor,
    '.inspection': { hidden: true },
  }
  const el = {
    clientWidth: 330,
    clientHeight: 170,
    isConnected: true,
    querySelector: (selector) => nodes[selector],
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, width: 330 }),
  }
  chart(el, stock.dates, [
    { name: 'ABC', values: stock.prices, color: 'blue' },
    ...studySeries(stock, 49, all),
  ])
  assert.match(el.innerHTML, /class="trace average"/)
  assert.equal(el.innerHTML.match(/class="trace band"/g).length, 2)
  assert.match(el.innerHTML, /circle fill="var\(--sma50\)"/)
  assert.match(el.innerHTML, /class="tag".*?>50.00</)
  assert.doesNotMatch(el.innerHTML, /NaN|Infinity/)
  el.onkeydown({ key: 'Home', preventDefault() {} })
  assert.equal(day.dateTime, stock.dates[0])
  assert.match(tip.textContent, /ABC +\$1.00.*SMA 20 +—.*BB upper +—.*SMA 50 +—/)
  assert.equal(cursor.innerHTML.match(/<circle/g).length, 1)
  el.onpointermove({ clientX: 329 })
  assert.equal(day.dateTime, stock.dates.at(-1))
  assert.match(tip.textContent, /ABC +\$50.00.*SMA 20 +\$40.50.*BB upper +\$52.03.*SMA 50 +\$25.50/)
  assert.equal(cursor.innerHTML.match(/<circle/g).length, 5)
  el.isConnected = false
  clearCharts()
})
