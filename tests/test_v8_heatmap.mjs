import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { mergeQuotes } from '../v8/public/market.js'

let resize, detached
globalThis.ResizeObserver = class {
  constructor(callback) {
    resize = callback
  }
  observe() {}
  unobserve(el) {
    detached = el
  }
}
globalThis.document = { activeElement: null }
const { heatRows, heatTiles, mountHeatmap } = await import('../v8/public/heatmap.js')
const asof = '2026-12-18'
const dates = ['2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', asof]
const stock = {
  ticker: 'ABC',
  name: 'ABC Industry',
  prices: [10, 12, 11, 10, 9, 12],
  dates,
  day: 1 / 3,
  cap: 1e9,
  asof,
  sector: 'Energy',
}

test('Rank same-close listings by cap with distinct day and longer history eligibility', () => {
  const rows = [
    stock,
    { ...stock, ticker: 'XYZ', cap: 4e9, sector: 'Retail', day: -0.1 },
    { ...stock, ticker: 'IPO', cap: 2e9, dates: [asof], prices: [10], day: 0 },
    { ...stock, ticker: 'OFF', cap: 10e9, asof: dates[4] },
    { ...stock, ticker: 'NONE', cap: null },
    { ...stock, ticker: 'MISSING', day: null, prices: [10], dates: [asof] },
    { ...stock, ticker: 'HALT', prices: [11, 10, null, 8, 9, 10] },
    { ...stock, ticker: 'LATE', dates: ['2026-12-10', ...dates.slice(1)] },
    { ...stock, ticker: 'SPY' },
    { ...stock, ticker: '<svg>' },
  ]
  const get = (range, filter) => heatRows(rows, asof, range, filter)
  assert.deepEqual(
    get('1D').map((s) => s.ticker),
    ['XYZ', 'IPO', 'ABC', 'HALT', 'LATE'],
  )
  assert.deepEqual(
    get('1W').map((s) => s.ticker),
    ['XYZ', 'ABC'],
  )
  assert.deepEqual(
    get('1D', 'Retail').map((s) => s.move),
    [-0.1],
  )
  assert(Math.abs(get('1W')[0].move - 0.2) < 1e-10)
  assert.deepEqual(get('1M'), [])
  assert.deepEqual(get('bogus'), [])
})

test('Market map scales tile area to capitalization with no overlaps on compact or wide layouts', () => {
  const read = (name) =>
    JSON.parse(readFileSync(new URL('../v8/public/' + name + '.json', import.meta.url)))
  const market = read('market')
  const rows = mergeQuotes(read('data'), market)
  for (const range of ['1D', '1W', '1M']) {
    const ranked = heatRows(rows, market.asof, range)
    for (const [width, height] of [
      [800, 322],
      [586, 305],
      [290, 277],
    ]) {
      const tiles = heatTiles(ranked, width, height)
      assert(tiles.length > 1 && tiles.length <= 24)
      assert.deepEqual(
        tiles.map((t) => t.ticker),
        ranked.slice(0, tiles.length).map((t) => t.ticker),
      )
      const total = tiles.reduce((sum, t) => sum + t.cap, 0)
      for (const [i, t] of tiles.entries()) {
        assert(t.width >= 57 && t.height >= 36)
        assert(
          t.left >= 0 &&
            t.top >= 0 &&
            t.left + t.width <= width + 1e-6 &&
            t.top + t.height <= height + 1e-6,
        )
        assert(Math.abs((t.width * t.height) / (width * height) - t.cap / total) < 1e-9)
        for (const o of tiles.slice(i + 1))
          assert(
            t.left + t.width <= o.left + 1e-6 ||
              o.left + o.width <= t.left + 1e-6 ||
              t.top + t.height <= o.top + 1e-6 ||
              o.top + o.height <= t.top + 1e-6,
          )
      }
    }
  }
})

test('Map links stock details, exposes stale metadata dates, handles sparse sectors and keeps range after resize or remount', () => {
  const grid = { clientWidth: 684, clientHeight: 300 }
  const info = {},
    key = {},
    filter = {}
  const buttons = ['1D', '1W', '1M'].map((heatPeriod) => ({
    dataset: { heatPeriod },
    setAttribute() {},
  }))
  const nodes = {
    '.map-cells': grid,
    '.map-info span': info,
    '.map-scale': key,
    '.map-top select': filter,
  }
  const root = { querySelector: (q) => nodes[q], querySelectorAll: () => buttons }
  const rows = [
    { ...stock, name: 'A&B <ScRiPt>"', capAsOf: dates[4] },
    { ...stock, ticker: 'ZZ', sector: 'Other', day: -0.1 },
  ]
  const stop = mountHeatmap(root, rows, asof)
  assert.match(grid.innerHTML, /data-stock="ABC"/)
  assert.ok(grid.innerHTML.includes('aria-label="ABC · A&amp;B &lt;ScRiPt&gt;&quot; · $12.00 · '))
  assert.match(grid.innerHTML, /\+33.33%/)
  assert.match(key.innerHTML, /Dec 17/)
  grid.onpointerover({ target: { closest: () => ({ dataset: { tile: 0 } }) } })
  assert.match(info.textContent, /ABC · \$12.00/)
  grid.onpointerleave()
  assert.match(info.textContent, /Top 2 of 2/)
  filter.onchange({ target: { value: '0' } })
  assert.doesNotMatch(grid.innerHTML, /data-stock="ZZ"/)
  buttons[1].onclick()
  grid.clientWidth = 318
  resize()
  assert.match(grid.innerHTML, /\+20.00%/)
  buttons[2].onclick()
  assert.match(grid.innerHTML, /enough price history/)
  stop()
  assert.equal(detached, grid)
  mountHeatmap(root, rows, asof)()
  assert.match(root.innerHTML, /data-heat-period="1M" aria-pressed="true"/)
})

test('Navigate by visible tile position, preserve focus on resize and leave browser shortcuts alone', () => {
  let current
  const rows = ['ABC', 'DEF', 'GHI', 'JKL'].map((ticker) => ({ ...stock, ticker }))
  const buttons = rows.map(({ ticker }, i) => ({
    dataset: { stock: ticker, tile: String(i) },
    focus() {
      current = document.activeElement = this
      grid.onpointerover({ target: this })
    },
    closest() {
      return this
    },
  }))
  const grid = {
    clientWidth: 400,
    clientHeight: 200,
    contains: (el) => buttons.includes(el),
    querySelectorAll: () => buttons.slice(0, grid.innerHTML.match(/data-tile=/g).length),
  }
  const period = { dataset: { heatPeriod: '1D' }, setAttribute() {} }
  const info = {}
  const nodes = {
    '.map-cells': grid,
    '.map-info span': info,
    '.map-top select': {},
    '.map-scale': {},
  }
  const root = { querySelector: (sel) => nodes[sel], querySelectorAll: () => [period] }
  const stop = mountHeatmap(root, rows, asof)
  period.onclick()
  buttons[0].focus()
  const move = (key) => {
    let handled = false
    grid.onkeydown({
      target: current,
      key,
      preventDefault() {
        handled = true
      },
    })
    assert(handled)
    return current.dataset.stock
  }
  assert.equal(move('ArrowRight'), 'GHI')
  assert.match(info.textContent, /GHI.*\+33.33%/)
  assert.equal(move('ArrowDown'), 'JKL')
  assert.equal(move('ArrowDown'), 'JKL')
  assert.equal(move('ArrowLeft'), 'DEF')
  assert.equal(move('ArrowUp'), 'ABC')
  assert.equal(move('End'), 'JKL')
  assert.equal(move('Home'), 'ABC')
  grid.onkeydown({ target: current, key: 'ArrowLeft', altKey: true, preventDefault: assert.fail })
  grid.onkeydown({ target: current, key: 'Tab', preventDefault: assert.fail })
  buttons[3].focus()
  grid.clientWidth = 98
  grid.clientHeight = 64
  resize()
  assert.equal(current.dataset.stock, 'ABC')
  stop()
  document.activeElement = null
})
