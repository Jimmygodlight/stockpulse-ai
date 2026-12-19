import assert from 'node:assert/strict'
import test from 'node:test'

let resize
globalThis.ResizeObserver = class {
  constructor(callback) {
    resize = callback
  }
  observe() {}
  unobserve() {}
}
const { compareSeries, chart, clearCharts } = await import('../v8/public/charts.js')

const dates = ['2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']
const stock = { dates, prices: [80, 100, 125, 150, 75, 200] }

test('Compare the requested stock window on shared dates without moving a lagging benchmark', () => {
  const spy = { dates: dates.slice(0, -1), prices: [80, 90, 100, 75, 125] }
  assert.deepEqual(compareSeries(stock, spy, 3), {
    dates: dates.slice(2, 5),
    stock: [0, 20, -40],
    benchmark: [0, -25, 25],
  })
})

test('Rebase at the first shared valid close, preserving gaps and missing sessions separately', () => {
  const gaps = { dates, prices: [null, 100, NaN, 125, 0, 75] }
  const spy = { dates: dates.filter((_, i) => i !== 3), prices: [90, 200, 150, -10, 250] }
  assert.deepEqual(compareSeries(gaps, spy, 5), {
    dates: dates.slice(1),
    stock: [0, null, 25, null, -25],
    benchmark: [0, -25, null, null, 25],
  })
})

test('Require an available stock period and at least two matching positive closes', () => {
  for (const invalid of [0, -1, 2.25, 6, NaN])
    assert.equal(compareSeries(stock, stock, invalid), null)
  assert.equal(compareSeries(stock, { dates, prices: [1] }, 3), null)
  assert.equal(compareSeries(stock, { dates: dates.slice(0, 3), prices: [60, 80, 100] }, 3), null)
  assert.equal(compareSeries(stock, { dates, prices: [90, 80, 0, -5, Infinity, NaN] }, 3), null)
})

function canvas() {
  const cursor = { replaceChildren() {} }
  const tip = {
    style: {},
    offsetWidth: 116,
    append(row) {
      this.textContent += row.textContent
    },
  }
  return {
    clientWidth: 270,
    clientHeight: 180,
    isConnected: true,
    querySelector: (selector) => (selector === '.tip' ? tip : cursor),
    inspect(key) {
      this.onkeydown({ key, preventDefault() {} })
      return tip.textContent
    },
  }
}

globalThis.document = { createElement: () => ({ style: {} }) }
test('Compact comparison axes, zero line and keyboard inspection use percentage points', () => {
  const el = canvas()
  chart(
    el,
    dates.slice(0, 3),
    [
      { name: 'ABC', color: 'blue', values: [0, null, 5.25] },
      { name: 'SPY', color: 'green', values: [0, 1, -2.5] },
    ],
    { percent: true },
  )
  assert.match(el.innerHTML, />0%<\/text>/)
  assert.match(el.innerHTML, /stroke="var\(--muted\)"/)
  assert.match(el.innerHTML, />\+[\d.]+%</)
  assert.match(el.innerHTML, />-[\d.]+%</)
  assert.match(el.inspect('End'), /ABC +\+5\.25%.*SPY +-2\.50%/)
  assert.match(el.inspect('ArrowLeft'), /ABC +—.*SPY +\+1\.00%/)
  assert.match(el.inspect('Home'), /ABC +0\.00%.*SPY +0\.00%/)
  el.clientHeight = 240
  resize([{ target: el }])
  assert.match(el.innerHTML, /height="240"/)
  el.isConnected = false
  clearCharts()
})

test('Default charts still report paper balances in dollars', () => {
  const el = canvas()
  chart(el, dates.slice(0, 2), [{ name: 'Paper', color: 'blue', values: [10000, 12001.5] }])
  assert.match(el.inspect('End'), /Paper +\$12,001\.50/)
  assert.doesNotMatch(el.innerHTML, /%<\/text>/)
  el.isConnected = false
  clearCharts()
})
