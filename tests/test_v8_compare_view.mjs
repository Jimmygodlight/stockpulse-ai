import assert from 'node:assert/strict'
import test from 'node:test'
import { compareCloses } from '../v8/public/comparison.js'

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
}
globalThis.document = { createElement: () => ({ style: {} }) }
const { comparisonView } = await import('../v8/public/compare-view.js')

const dates = ['2025-12-31', '2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08']
const stock = (ticker, prices) => ({ ticker, name: ticker + ' Inc.', dates, asof: dates.at(-1), prices })
const spy = stock('SPY', [200, 200, 201, 202, 202, 202])
const rising = stock('BRK-B', [100, 120, 90, 95, 102, 105])
const missing = stock('NEW', [null, null, 2, 3, 4, 5])
const flat = stock('FLAT', Array(6).fill(1))
const weekly = (stocks) => comparisonView(compareCloses(stocks, spy, 5), stocks, '1W')

// Exercise the same chart renderer and keyboard inspection as the stock page.
function draw(view) {
  const tip = {
    style: {},
    offsetWidth: 115,
    offsetHeight: 75,
    append(row) {
      this.textContent += row.textContent
    },
  }
  const day = { style: {}, offsetWidth: 138 }
  const parts = { '.axis-day': day, '.inspection': { hidden: true }, '.cursor': {}, '.tip': tip }
  const el = {
    clientWidth: 280,
    clientHeight: 245,
    querySelector: (selector) => parts[selector],
    querySelectorAll: () => [],
    inspect(key) {
      this.onkeydown({ key, preventDefault() {} })
      return [day.dateTime, tip.textContent]
    },
  }
  view.plot({ querySelector: () => el })
  return el
}

test('Compare on the labeled SPY dates using the matched close, signed returns and percentage points', () => {
  const newer = { ...rising, dates: [...dates, '2026-01-09'], prices: [...rising.prices, 999], asof: '2026-01-09' }
  const view = weekly([newer, flat])
  assert.match(view.html, /Dec 31, 2025 – Jan 8, 2026/)
  assert.match(view.html, /href="#stock\/BRK-B"/)
  assert.match(view.html, /href="#stock\/SPY"/)
  assert.match(view.html, /\$105\.00[\s\S]*\+5\.00%[\s\S]*\+4\.00 pp[\s\S]*-25\.00%/)
  assert.match(view.html, /-1\.00 pp/)
  assert.doesNotMatch(view.html, /999|NaN|undefined/)
  assert.match(view.html, /tabindex="0"[^>]*arrow keys/)
  const el = draw(view)
  assert.deepEqual(el.inspect('End'), ['2026-01-08', 'BRK-B   +5.00%FLAT   0.00%SPY   +1.00%'])
  assert.deepEqual(el.inspect('Home'), ['2025-12-31', 'BRK-B   0.00%FLAT   0.00%SPY   0.00%'])
})

test('An incomplete stock stays linked and labeled in the table without acquiring a zero return', () => {
  const view = weekly([missing, flat])
  assert.match(view.html, /Missing daily closes for NEW/)
  assert.match(view.html, /href="#stock\/NEW"/)
  assert.doesNotMatch(view.html.split('</ul>')[0], /NEW/)
  const el = draw(view)
  assert.deepEqual(el.inspect('End'), ['2026-01-08', 'FLAT   0.00%SPY   +1.00%'])
  const legend = [...view.html.split('</ul>')[0].matchAll(/--cmp-ink:([^"]+)/g)]
  const traces = [...el.innerHTML.matchAll(/stroke="([^"]+)" class="trace"/g)]
  assert.equal(traces.length, 2)
  assert.deepEqual(legend.map((m) => m[1]), traces.map((m) => m[1]))
})

test('Missing SPY or no stocks with full history produces an explanation without a lone chart', () => {
  const noSpy = comparisonView(compareCloses([flat], null, 5), [flat], '1W')
  const noStock = weekly([missing])
  assert.match(noSpy.html, /SPY is missing/)
  assert.match(noStock.html, /Missing daily closes for NEW/)
  for (const view of [noSpy, noStock]) {
    assert.doesNotMatch(view.html, /cmp-chart|cmp-legend|\d\.\d+%|Invalid Date/)
    view.plot({ querySelector: assert.fail })
  }
})

test('Escape issuer names and preserve sub-basis-point values in a full six-line chart', () => {
  const tiny = { ...stock('MAXLENGTH-X', [1, 1, 1, 1, 1, 1.000003]), name: 'A & "B" <img src=x>' }
  const stocks = [rising, tiny, flat, stock('A', rising.prices), stock('B', flat.prices)]
  const view = weekly(stocks)
  assert.match(view.html, /A &amp; &quot;B&quot; &lt;img src=x&gt;/)
  assert.doesNotMatch(view.html, /<img/)
  assert.match(view.html, /\+0\.0003%/)
  const el = draw(view)
  const colors = [...el.innerHTML.matchAll(/stroke="([^"]+)" class="trace"/g)].map((m) => m[1])
  assert.equal(new Set(colors).size, 6)
  assert.match(el.inspect('End')[1], /MAXLENGTH-X +\+0\.0003%/)
})
