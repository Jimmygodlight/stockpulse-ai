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
  const inspection = { hidden: true }
  const day = { style: {}, offsetWidth: 136 }
  const ticks = [0, 150].map((x) => ({ style: {}, getBBox: () => ({ x, width: 44 }) }))
  const tip = {
    style: {},
    offsetWidth: 116,
    offsetHeight: 42,
    append(row) {
      this.textContent += row.textContent
    },
  }
  return {
    clientWidth: 270,
    clientHeight: 180,
    focus() {},
    isConnected: true,
    inspection,
    cursor,
    tip,
    day,
    ticks,
    getBoundingClientRect: () => ({ left: 50, width: 270 }),
    querySelector: (selector) =>
      ({ '.tip': tip, '.cursor': cursor, '.axis-day': day, '.inspection': inspection })[selector],
    querySelectorAll: () => ticks,
    inspect(key) {
      this.onkeydown({ key, preventDefault() {} })
      return tip.textContent
    },
  }
}

globalThis.document = { createElement: () => ({ style: {} }) }
test('Pointer snaps to actual sessions across a weekend and clamps the date and price to either edge', () => {
  const el = canvas()
  chart(el, dates, [{ name: 'ABC', color: 'blue', values: stock.prices }])
  el.onpointerenter({ clientX: 50 })
  assert.equal(el.day.textContent, 'Fri, Dec 11, 2026')
  assert.match(el.tip.textContent, /ABC +\$80.00/)
  assert.equal(el.ticks[0].style.visibility, 'hidden')
  assert.equal(el.ticks[1].style.visibility, '')
  assert.ok(parseFloat(el.day.style.left) >= 0)
  el.onpointermove({ clientX: 93 })
  assert.equal(el.day.dateTime, '2026-12-14')
  assert.match(el.tip.textContent, /ABC +\$100.00/)
  el.onpointermove({ clientX: 206 + 50 })
  assert.equal(el.day.textContent, 'Fri, Dec 18, 2026')
  assert.match(el.tip.textContent, /ABC +\$200.00/)
  for (const node of [el.tip, el.day]) {
    assert.ok(parseFloat(node.style.left) >= 0)
    assert.ok(parseFloat(node.style.left) + node.offsetWidth <= el.clientWidth)
  }
  assert.equal(el.inspection.hidden, false)
  el.onpointerleave({ pointerType: 'mouse' })
  assert.equal(el.inspection.hidden, true)
  assert.ok(el.ticks.every((t) => t.style.visibility === ''))
  el.isConnected = false
  clearCharts()
})

test('Touch taps stay readable until blur or scroll cancellation, and keyboard uses the same sessions', () => {
  const el = canvas()
  chart(el, dates, [{ name: 'ABC', color: 'blue', values: stock.prices }])
  el.onpointerdown({ clientX: 135, pointerType: 'touch' })
  el.onpointerleave({ pointerType: 'touch' })
  assert.equal(el.day.dateTime, dates[2])
  assert.equal(el.inspection.hidden, false)
  el.onpointercancel()
  assert.equal(el.inspection.hidden, true)
  el.inspect('End')
  el.inspect('ArrowLeft')
  assert.equal(el.day.dateTime, dates.at(-2))
  el.inspect('Home')
  assert.equal(el.day.dateTime, dates[0])
  let dismissed = 0
  for (let n = 0; n < 2; n++)
    el.onkeydown({
      key: 'Escape',
      preventDefault() {
        dismissed++
      },
    })
  assert.equal(dismissed, 1)
  assert.equal(el.inspection.hidden, true)
  el.onpointerdown({ clientX: 135, pointerType: 'touch' })
  el.onblur()
  assert.equal(el.inspection.hidden, true)
  el.isConnected = false
  clearCharts()
})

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

test('Tabbing into a chart announces the latest price, and respects browser navigation shortcuts', () => {
  const el = canvas()
  el.matches = (selector) => selector === ':focus-visible'
  chart(el, dates, [{ name: 'ABC', color: 'blue', values: stock.prices }])
  el.onfocus()
  assert.equal(el.day.dateTime, dates.at(-1))
  assert.match(el.tip.textContent, /\$200\.00/)
  el.onkeydown({ key: 'ArrowLeft', altKey: true, preventDefault: assert.fail })
  assert.equal(el.day.dateTime, dates.at(-1))
  el.inspect('ArrowLeft')
  assert.equal(el.day.dateTime, dates.at(-2))
  el.onblur()
  assert.equal(el.inspection.hidden, true)
  el.isConnected = false
  clearCharts()
})

test('Compact axes hide colliding interior dates even after inspection closes', () => {
  const el = canvas()
  const mid = { style: {}, getBBox: () => ({ x: 110, width: 52 }) }
  el.ticks.splice(1, 0, mid)
  chart(el, dates, [{ name: 'ABC', color: 'blue', values: stock.prices }])
  assert.equal(mid.style.visibility, 'hidden')
  el.inspect('End')
  el.inspect('Escape')
  assert.deepEqual(
    el.ticks.map((tick) => tick.style.visibility),
    ['', 'hidden', ''],
  )
  el.isConnected = false
  clearCharts()
})

test('Near-identical study values do not create a false price swing or duplicate axis values', () => {
  const el = canvas()
  chart(el, dates, [
    { name: 'ABC', color: 'blue', values: dates.map(() => 100) },
    { name: 'SMA', study: 'average', color: 'green', values: dates.map(() => 100 + 1e-14) },
  ])
  const paths = [...el.innerHTML.matchAll(/class="trace[^"]*" d="([^"]+)"/g)]
  assert.equal(paths.length, 2)
  assert.equal(paths[0][1], paths[1][1])
  const labels = [...el.innerHTML.matchAll(/<text x="[^"]+" y="[^"]+">([^<]+)</g)].map((m) => m[1])
  assert.equal(new Set(labels).size, labels.length)
  assert.doesNotMatch(el.innerHTML, /NaN|Infinity/)
  el.isConnected = false
  clearCharts()
})

test('Small sub-cent moves keep the reported precision on inspection', () => {
  const el = canvas()
  chart(el, dates.slice(0, 2), [{ name: 'ABC', color: 'blue', values: [10.001, 10.002] }])
  assert.match(el.innerHTML, /class="tag".*?>10.002</)
  assert.match(el.inspect('Home'), /\$10\.001\b/)
  assert.match(el.inspect('End'), /\$10\.002\b/)
  el.isConnected = false
  clearCharts()
})

test('A single completed minute shows one marker at the selected time', () => {
  const el = canvas()
  const stamp = Date.parse('2026-12-24T14:30:00Z')
  chart(el, [stamp], [{ name: 'ABC', color: 'blue', values: [99] }], { minutes: true })
  assert.match(el.inspect('Home'), /ABC +\$99\.00/)
  assert.equal(el.day.dateTime, '2026-12-24T14:30:00.000Z')
  const marker = el.cursor.innerHTML.match(/cx="([^"]+)"/)[1]
  const plotted = [...el.innerHTML.matchAll(/<circle [^>]*cx="([^"]+)"/g)].map((m) => m[1])
  assert.ok(plotted.length > 0)
  assert.deepEqual([...new Set(plotted)], [marker])
  assert.match(el.innerHTML, /class="date-tick" text-anchor="end"/)
  el.isConnected = false
  clearCharts()
})

test('A screen resize keeps the selected session and the next arrow advances from that session', () => {
  const el = canvas()
  chart(el, dates, [{ name: 'ABC', color: 'blue', values: stock.prices }])
  el.onpointerdown({ clientX: 135, pointerType: 'touch' })
  assert.equal(el.day.dateTime, dates[2])
  const marker = el.cursor.innerHTML
  el.clientWidth = 610
  resize([{ target: el }])
  assert.equal(el.day.dateTime, dates[2])
  assert.notEqual(el.cursor.innerHTML, marker)
  el.inspect('ArrowRight')
  assert.equal(el.day.dateTime, dates[3])
  el.inspect('Escape')
  el.clientWidth = 270
  resize([{ target: el }])
  assert.equal(el.inspection.hidden, true)
  el.isConnected = false
  clearCharts()
})

const { minuteSeries, minuteChart } = await import('../v8/public/minutes.js')
test('Plot complete minutes at their New York times, without filling a halt or including after hours', () => {
  const at = Date.parse('2026-12-24T14:30:00Z')
  const { dates, values } = minuteSeries([
    { at: at - 60000, price: 2 },
    { at, price: 173 },
    { at: at + 120000, price: 177 },
  ])
  assert.deepEqual(dates, [at, at + 60000, at + 120000])
  assert.deepEqual(values, [173, null, 177])
  assert.equal(minuteSeries([{ at: Date.parse('2026-12-24T18:00:00Z'), price: 22 }]), null)
  assert.equal(minuteSeries([]), null)
  const el = canvas()
  chart(el, dates, [{ name: 'ABC', values, color: 'blue' }], { minutes: true })
  el.inspect('Home')
  assert.equal(el.day.dateTime, '2026-12-24T14:30:00.000Z')
  assert.match(el.day.textContent, /Dec 24, 2026.*9:30 AM ET/)
  assert.match(el.inspect('ArrowRight'), /—/)
  assert.match(el.inspect('ArrowRight'), /177.00/)
  assert.match(el.day.textContent, /9:32 AM ET/)
  el.isConnected = false
  clearCharts()
})
test('Minute chart refreshes only while mounted and visible, discards late data if the trader opens a ticket', async (t) => {
  let now = Date.parse('2026-12-28T15:00:00Z'),
    wake,
    calls = 0,
    reply
  t.mock.method(Date, 'now', () => now)
  const old = { document: globalThis.document, window: globalThis.window }
  t.after(() => Object.assign(globalThis, old))
  const listeners = { addEventListener() {}, removeEventListener() {} }
  globalThis.document = { ...old.document, ...listeners, visibilityState: 'visible' }
  globalThis.window = {
    ...listeners,
    navigator: { onLine: true },
    setTimeout(fn) {
      wake = fn
      return 1
    },
    clearTimeout() {},
  }
  const feed = {
    bars: async () => {
      calls++
      if (calls === 1) return [{ at: now - 60000, price: 123 }]
      return new Promise((r) => (reply = r))
    },
    info: () => ({}),
    connected: () => true,
  }
  const el = canvas()
  const result = { isConnected: true, querySelector: () => el }
  const stop = minuteChart('ABC', {
    feed,
    modal() {},
    dlg: { open: true, querySelector: () => result },
    monitor: { route() {}, paint() {} },
  })
  await new Promise(setImmediate)
  assert.equal(calls, 1)
  assert.match(result.innerHTML, /Completed minutes/)
  assert.match(el.inspect('Home'), /123.00/)
  now += 60000
  wake()
  assert.equal(calls, 2)
  stop()
  reply([{ at: now - 60000, price: 130 }])
  await new Promise(setImmediate)
  assert.match(el.inspect('Home'), /123.00/)
  wake()
  assert.equal(calls, 2)
  el.isConnected = false
  clearCharts()
})
