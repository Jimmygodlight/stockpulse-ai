import test from 'node:test'
import assert from 'node:assert/strict'

globalThis.ResizeObserver = class {}
const { alertPrice, readAlerts, checkClose, createAlerts } = await import('../v8/public/alerts.js')

const rule = { ticker: 'AAPL', side: 'above', target: 105, since: '2026-12-18', hit: null }
const date = '2026-12-21'
const close = { ticker: 'AAPL', name: 'Apple', asof: date, price: 105 }

test('Targets preserve four decimals, reject invalid dollars and cannot inject markup', () => {
  assert.equal(alertPrice(' .0001 '), 0.0001)
  assert.equal(alertPrice('15.19'), 15.19)
  for (const input of [
    '',
    '.',
    '0.0',
    '1e3',
    '-1',
    '+2',
    '0xff',
    '1,00',
    '1.23456',
    '<img>',
    '1000000000',
    '4 USD',
    4,
    null,
  ]) {
    assert.equal(alertPrice(input), null)
  }
})
test('Storage rejects malformed prices, impossible hits, duplicate rules and untrusted tickers', () => {
  const hit = { date, price: 105, source: 'Nasdaq' }
  const unsafe = [
    { ticker: '<script>' },
    { ticker: 'AAPL', target: 0 },
    { side: 'hack' },
    { target: Infinity },
    { target: '105' },
    { since: '2026-02-29' },
    { hit: { ...hit, source: '<img>' } },
    { hit: { ...hit, date: rule.since } },
    { hit: { ...hit, price: 100 } },
  ].map((patch) => ({ ...rule, ...patch }))
  assert.deepEqual(readAlerts([null, 3, {}, { ticker: 'AAPL' }]), [])
  assert.deepEqual(readAlerts('bad storage'), [])
  assert.deepEqual(readAlerts([...unsafe, { ...rule, hit }, rule]), [{ ...rule, hit }])
  assert.equal(
    readAlerts(Array.from({ length: 42 }, (_, i) => ({ ...rule, target: i + 1 }))).length,
    40,
  )
})
test('Only the current verified session after creation can fire, never stale history or a bundled fallback', () => {
  for (const [row, asof, ok, source] of [
    [close, date, false, 'Nasdaq'],
    [close, date, true, 'Saved close'],
    [close, null, true, 'Nasdaq'],
    [close, '2026-12-22', true, 'Nasdaq'],
    [{ ...close, price: 104 }, date, true, 'Nasdaq'],
    [{ ...close, asof: rule.since }, rule.since, true, 'Nasdaq'],
    [{ ...close, ticker: 'MSFT' }, date, true, 'Nasdaq'],
    [{ ...close, price: Infinity }, date, true, 'Nasdaq'],
    [null, date, true, 'Nasdaq'],
  ])
    assert.equal(checkClose(rule, row, asof, ok, source), rule)
})
test('Both thresholds are inclusive and preserve the original trigger on later polls', () => {
  for (const side of ['above', 'below']) {
    const item = { ...rule, side }
    const saved = checkClose(item, close, date, true, 'Yahoo Finance')
    assert.deepEqual(saved.hit, { date, price: 105, source: 'Yahoo Finance' })
    assert.equal(checkClose(saved, { ...close, price: 107 }, date, true, 'Nasdaq'), saved)
    assert.deepEqual(readAlerts([saved]), [saved])
  }
})

function harness(store = new Map()) {
  let day = rule.since,
    verified = false,
    html = '',
    badge,
    toast
  const quote = { ...close, asof: day, price: 100 }
  const nodes = {}
  const element = (selector) => (nodes[selector] ??= { focus() {}, querySelectorAll: () => [] })
  let viewed
  const ctl = createAlerts({
    get: (k, d) => store.get(k) ?? d,
    save: (k, v) => store.set(k, structuredClone(v)),
    notify: (s) => (toast = s),
    modal: (s) => (html = s),
    dlg: { open: true, classList: { contains: () => true }, querySelector: element },
    identity: (s) => s.ticker,
    stock: (ticker) => {
      viewed = ticker
    },
    quotes: () => ({ AAPL: quote }),
    quoteSource: () => 'Nasdaq',
    verified: () => verified,
    onCount: (n) => (badge = n),
    currentClose: () => day,
  })
  return {
    ...ctl,
    element,
    store,
    click: (el, dataset) => element(el).onclick({ target: { closest: () => ({ dataset }) } }),
    submit: () => element('.alert-edit').onsubmit({ preventDefault() {} }),
    settings: () => store.get('closingAlerts'),
    update: (newDay, price, confirmed = true) => {
      day = quote.asof = newDay
      quote.price = price
      verified = confirmed
      ctl.check()
    },
    status: () => ({ html, badge, toast, viewed }),
  }
}

test('Search, create, reload, verified hit, rearm and removal work end to end', () => {
  const app = harness()
  app.open()
  const find = app.element('#alert-search')
  find.value = 'apple'
  find.oninput()
  assert.match(app.element('.alert-results').innerHTML, /data-create="AAPL"/)
  app.click('.alerts-center', { create: 'AAPL' })
  assert.equal(app.element('#alert-target').value, '105.00')
  app.submit()
  assert.deepEqual(app.settings(), [rule])
  const reload = harness(app.store)
  reload.update(date, 107, false)
  assert.equal(reload.status().badge, 0)
  reload.update(date, 107)
  assert.equal(reload.status().badge, 1)
  assert.match(reload.status().toast, /AAPL/)
  reload.open()
  assert.match(reload.status().html, /Triggered at · \$107\.00 · Dec 21, 2026 · Nasdaq/)
  reload.click('.alerts-center', { rearm: '0' })
  reload.update(date, 108)
  assert.equal(reload.status().badge, 0)
  reload.update('2026-12-22', 108)
  assert.equal(reload.status().badge, 1)
  reload.click('.alerts-center', { remove: '0' })
  assert.equal(reload.status().badge, 0)
  assert.deepEqual(reload.settings(), [])
})
test('Invalid input, duplicates, quick steps, editing and cross-tab changes are handled', () => {
  const app = harness()
  app.open('AAPL')
  app.element('#alert-target').value = '1e4'
  app.submit()
  assert.match(app.element('.alert-error').textContent, /positive price/)
  app.click('.alert-edit', { step: '-5' })
  app.submit()
  assert.deepEqual(app.settings(), [{ ...rule, side: 'below', target: 95 }])
  app.open('AAPL')
  app.click('.alert-edit', { step: '-5' })
  app.submit()
  assert.match(app.element('.alert-error').textContent, /already exists/)
  app.open()
  app.click('.alerts-center', { edit: '0' })
  app.click('.alert-edit', { step: '10' })
  app.submit()
  assert.deepEqual(app.settings(), [{ ...rule, target: 110 }])
  const other = harness(app.store)
  app.click('.alerts-center', { remove: '0' })
  other.update(date, 125)
  assert.deepEqual(other.settings(), [])
  assert.equal(other.status().badge, 0)
})

test('Alert search supports both arrow directions and ignores Enter during text composition', () => {
  const app = harness()
  app.open()
  const input = app.element('#alert-search')
  const results = app.element('.alert-results')
  const actions = []
  const first = { focus: () => actions.push('first'), click: () => actions.push('open') }
  const last = { focus: () => actions.push('last'), previousElementSibling: first }
  first.nextElementSibling = last
  input.focus = () => actions.push('search')
  results.querySelector = () => first
  const press = (key, button, isComposing = false) => {
    const event = { key, target: button || input, isComposing, preventDefault() {} }
    if (button) results.onkeydown(event)
    else input.onkeydown(event)
  }
  press('Enter', null, true)
  press('ArrowDown')
  press('ArrowDown', first)
  press('ArrowDown', last)
  press('ArrowUp', last)
  press('ArrowUp', first)
  press('Enter')
  assert.deepEqual(actions, ['first', 'last', 'first', 'search', 'open'])
})

test('All alerts refreshes changed rules and the ticker opens the corresponding stock', () => {
  const app = harness()
  app.open('AAPL')
  app.store.set('closingAlerts', [rule])
  app.click('.alert-edit', { center: '1' })
  assert.match(app.status().html, /At or above \$105\.00/)
  app.click('.alerts-center', { view: '0' })
  assert.equal(app.status().viewed, 'AAPL')
  app.click('.alerts-center', { edit: '0' })
  app.click('.alert-edit', { side: 'below' })
  app.element('#alert-target').value = '97.3412'
  app.submit()
  assert.deepEqual(app.settings(), [{ ...rule, side: 'below', target: 97.3412 }])
})
