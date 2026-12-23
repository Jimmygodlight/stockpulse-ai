import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mountScreens,
  passesLimits,
  readScreens,
  screenCsv,
  validLimits,
} from '../v8/public/screens.js'

const day = '2026-12-22'
const prior = '2026-12-21'
const quote = {
  ticker: 'XYZ',
  name: 'A, "quoted" stock',
  sector: 'Energy',
  prices: [95, 100],
  price: 100,
  cap: 500000000,
  capAsOf: prior,
  volume: 20000,
  day: -0.03,
  eligible: true,
  net: 0.015,
  win: 0.58,
  volatility: 0.2,
  score: 0.66,
  asof: day,
}
const limits = {
  low: 100,
  high: 100,
  cap: 500,
  volume: 20000,
  dayMin: -3,
  dayMax: -3,
  net: 1.5,
  win: 58,
}
const rule = {
  name: 'My screen',
  term: 'xy',
  mode: 'Forecasts',
  sector: 'Energy',
  sort: 'score',
  desc: true,
  limits,
}

test('Combined screen thresholds are inclusive with USD, million dollars, shares and percentage units', () => {
  assert.equal(passesLimits(quote, undefined, day), true)
  assert.equal(passesLimits(quote, limits, day), true)
  for (const [k, n] of Object.entries({
    low: 101,
    high: 99,
    cap: 501,
    volume: 20001,
    dayMin: -2,
    dayMax: -4,
    net: 2,
    win: 59,
  })) {
    assert.equal(passesLimits(quote, { ...limits, [k]: n }, day), false, k)
  }
  const stale = { ...quote, asof: prior }
  assert.equal(passesLimits(stale, { dayMax: 0 }, day), false)
  assert.equal(passesLimits(stale, { volume: 1 }, day), false)
  assert.equal(passesLimits(stale, { net: 1 }, day), true)
  assert.equal(passesLimits({ ...quote, eligible: false }, { net: 0 }, day), false)
  for (const [field, key] of [
    ['price', 'high'],
    ['day', 'dayMax'],
    ['volume', 'volume'],
    ['cap', 'cap'],
    ['net', 'net'],
    ['win', 'win'],
  ]) {
    assert.equal(passesLimits({ ...quote, [field]: null }, { [key]: 0 }, day), false, field)
  }
})

test('Saved screen rules reject corrupted values and keep only known filters and sort settings', () => {
  assert.equal(validLimits({}), true)
  for (const invalid of [
    { low: 2, high: 1 },
    { dayMin: 2, dayMax: -1 },
    { volume: 1.01 },
    { cap: -1 },
    { win: 101 },
    { low: NaN },
    { net: -Infinity },
    { high: '1' },
    { unexpected: 1 },
    null,
    [],
  ]) {
    assert.equal(validLimits(invalid), false)
  }
  const raw = [
    null,
    {},
    { ...rule, mode: 'bad' },
    { ...rule, sort: 'constructor' },
    { ...rule, limits: { win: 101 } },
    { ...rule, name: ' ' },
    { ...rule, page: 3, quotes: [quote] },
  ]
  assert.deepEqual(readScreens(raw), [rule])
  assert.equal(readScreens(Array(23).fill(rule)).length, 20)
  assert.deepEqual(readScreens('bad'), [])
})

test('CSV exports every sorted row, preserves dates and percentages, and escapes untrusted spreadsheet cells', () => {
  const rows = Array.from({ length: 61 }, (_, i) => ({ ...quote, ticker: 'A' + (61 - i) }))
  rows[1].name = '\t =danger()\r\n'
  rows[1].sector = '+999'
  rows[2].name = '@SUM()'
  rows[3].day = null
  rows[3].volume = null
  const lines = screenCsv(rows, prior).split('\r\n')
  assert.equal(lines.length, 62)
  assert.match(lines[0], /Close date.*Cap date.*Forecast cutoff/)
  assert.ok(
    lines[1].startsWith(
      '"A61","A, ""quoted"" stock","Energy","2026-12-22",100,-3,,500000000,"2026-12-21",20000,"2026-12-21",1.5,58,',
    ),
  )
  assert.match(lines[2], /"'  =danger\(\) ","'\+999"/)
  assert.match(lines[3], /"'@SUM\(\)"/)
  assert.match(lines[4], /,100,,,500000000,"2026-12-21",,/)
  assert.match(lines.at(-1), /^"A1",/)
  assert.doesNotMatch(lines.join(''), /NaN|null|undefined/)
})

test('Filtering, saving, reloading and confirming deletion do not restore cached rows or an old page', (t) => {
  const previous = globalThis.document
  globalThis.document = { querySelector: () => null }
  const NativeForm = globalThis.FormData
  globalThis.FormData = class extends Map {
    constructor(form) {
      super(Object.entries(form.fields))
    }
  }
  t.after(() => {
    globalThis.FormData = NativeForm
    globalThis.document = previous
  })
  let stored = [],
    changed,
    lastMessage
  const nodes = new Map()
  function node(k) {
    if (!nodes.has(k)) nodes.set(k, { querySelector: node, focus() {}, setAttribute() {} })
    return nodes.get(k)
  }
  const root = node('root'),
    panel = node('#screen-panel')
  const render = (screen) =>
    mountScreens(root, {
      screen,
      rows: [quote],
      cutoff: prior,
      marketDate: day,
      get: () => stored,
      save: (k, rows) => {
        stored = structuredClone(rows)
      },
      notify: (msg) => {
        lastMessage = msg
      },
      onChange: (next) => {
        changed = next
      },
    })
  function click(tool, details = {}) {
    const b = { dataset: { tool, ...details }, setAttribute() {} }
    root.onclick({ target: { closest: () => b } })
    return b
  }
  function submit(form, fields) {
    root.onsubmit({
      target: { dataset: { form }, fields, querySelector: node },
      preventDefault() {},
    })
  }
  render({ ...rule, page: 3 })
  assert.match(root.innerHTML, /1 match</)
  click('filters')
  assert.equal(panel.hidden, false)
  submit('filters', { high: '1', low: '10' })
  assert.equal(changed, undefined)
  assert.match(node('[role="alert"]').textContent, /Minimums/)
  submit('filters', { low: '10', high: '', dayMin: '0' })
  assert.deepEqual(changed.limits, { low: 10, dayMin: 0 })
  assert.equal(changed.page, 1)
  render(changed)
  click('save')
  const unsafe = '<img src=x onerror="x">'
  submit('save', { title: unsafe })
  assert.match(lastMessage, /Screen saved/)
  assert.equal(stored.length, 1)
  assert.ok(!('page' in stored[0]))
  assert.equal(stored[0].sort, 'score')
  click('save')
  submit('save', { title: unsafe })
  assert.match(node('[role="alert"]').textContent, /already in use/)
  click('library')
  assert.match(panel.innerHTML, /&lt;img/)
  assert.doesNotMatch(panel.innerHTML, /<img/)
  click('drop', { limit: 'dayMin' })
  assert.deepEqual(changed.limits, { low: 10 })
  click('load', { choice: '0' })
  assert.deepEqual(changed.limits, { low: 10, dayMin: 0 })
  assert.equal(changed.term, rule.term)
  assert.equal(changed.sector, rule.sector)
  assert.equal(changed.mode, rule.mode)
  click('preset', { choice: '2' })
  assert.deepEqual(changed.limits, { net: 1, win: 55 })
  assert.equal(changed.term, '')
  const button = click('remove', { choice: '0' })
  assert.equal(stored.length, 1)
  assert.equal(button.dataset.tool, 'delete')
  click('delete', { choice: '0' })
  assert.equal(stored.length, 0)
  click('clear')
  assert.deepEqual(changed.limits, {})
})
