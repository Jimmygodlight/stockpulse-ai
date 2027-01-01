import assert from 'node:assert/strict'
import test from 'node:test'

globalThis.ResizeObserver = class {}
globalThis.document = new EventTarget()
globalThis.window = Object.assign(new EventTarget(), { navigator: { onLine: true } })
const { createPractice } = await import('../v8/public/practice-view.js')

const day = '2026-12-21'
const buy = { ticker: 'AAPL', shares: 2, price: 100, side: 'buy', date: day }
const other = { ...buy, ticker: 'MSFT', shares: 3, price: 200 }
const prices = () => ({
  AAPL: { ticker: 'AAPL', price: 100, asof: day },
  MSFT: { ticker: 'MSFT', price: 200, asof: day },
})
function practice(receipts, quotes = prices()) {
  return createPractice({
    dlg: {},
    get: () => receipts,
    save: () => assert.fail('A preview must never write to the account'),
    feed: {
      choose: (s) => ({ ...s, kind: 'close' }),
      connected: () => false,
      status: () => '',
    },
    verified: () => true,
    quotes: () => quotes,
    identity: (s) => s.ticker,
    icon: () => '',
  })
}

function mount(app) {
  const html = app.dashboard()
  const nodes = new Map()
  function el(id) {
    if (!nodes.has(id))
      nodes.set(id, {
        id: id.slice(1),
        querySelector: el,
        classList: { toggle() {} },
        dataset: {},
        setAttribute() {},
        focus() {
          document.activeElement = this
        },
      })
    return nodes.get(id)
  }
  const details = el('.practice-scenario')
  details.contains = (node) => node?.id?.startsWith('scenario-')
  const stop = app.start({ querySelector: el })
  const output = el('#scenario-result')
  return {
    html,
    el,
    details,
    stop,
    output,
    select(value) {
      details.onchange({ target: { id: 'scenario-ticker', value } })
    },
    move(value) {
      details.onchange({ target: { name: 'scenario-move', value: String(value) } })
    },
  }
}

test('Only accounts with open holdings have a collapsed, labelled scenario', () => {
  for (const book of [[], [buy, { ...buy, side: 'sell' }], null])
    assert.doesNotMatch(practice(book).dashboard(), /practice-scenario/)
  const html = practice([buy, other]).dashboard()
  assert.match(
    html,
    /<details class="card practice-scenario">\s*<summary[^>]*>What if prices change\?/,
  )
  assert.match(html, /All holdings[\s\S]*<option>AAPL<\/option><option>MSFT<\/option>/)
  assert.equal(html.match(/name="scenario-move"/g).length, 6)
  assert.match(html, /id="scenario-result" role="status" aria-atomic="true"/)
  assert.match(html, /Hypothetical only.*cash fixed.*practice account stays unchanged/)
})

test('A move affects only the chosen holdings and leaves cash, prices and trades intact', () => {
  const receipts = [buy, other]
  const quotes = prices()
  const view = mount(practice(receipts, quotes))
  // $9,199.60 cash after fees. The default 10% loss applies only to the $800 invested.
  assert.match(view.html, /Current value<strong>\$9,999\.60/)
  assert.match(view.html, /Scenario value<strong>\$9,919\.60/)
  assert.match(view.html, /Dollar change.*-\$80\.00/)
  assert.match(view.html, /Account impact<strong>-0\.80%/)
  view.select('AAPL')
  view.move(10)
  assert.match(view.output.innerHTML, /Scenario value<strong>\$10,019\.60/)
  assert.match(view.output.innerHTML, /Dollar change.*\+\$20\.00/)
  assert.match(view.output.innerHTML, /Account impact<strong>\+0\.20%/)
  view.select('')
  assert.match(view.output.innerHTML, /Dollar change.*\+\$80\.00/)
  assert.deepEqual(receipts, [buy, other])
  assert.deepEqual(quotes, prices())
  view.stop()
})

test('Quotes update the result in place and a new close preserves the controls and focus', () => {
  const quotes = prices()
  const app = practice([buy, other], quotes)
  const view = mount(app)
  view.details.open = true
  view.select('AAPL')
  view.move(10)
  view.el('#scenario-move-10').focus()
  quotes.AAPL.price = 150
  app.repaint()
  assert.match(view.output.innerHTML, /Scenario value<strong>\$10,129\.60/)
  assert.match(view.output.innerHTML, /Dollar change.*\+\$30\.00/)
  assert.equal(document.activeElement, view.el('#scenario-move-10'))
  delete quotes.MSFT
  app.repaint()
  assert.match(view.output.innerHTML, /Missing prices for MSFT/)
  assert.doesNotMatch(view.output.innerHTML, /\$|NaN/)
  quotes.MSFT = prices().MSFT
  view.stop()
  const next = mount(app)
  assert.match(next.html, /practice-scenario" open/)
  assert.match(next.html, /<option selected>AAPL/)
  assert.match(next.html, /value="10" checked/)
  assert.match(next.html, /Dollar change.*\+\$30\.00/)
  assert.equal(document.activeElement, next.el('#scenario-move-10'))
  next.stop()
  document.activeElement = null
})

test('Round each full position once, including half cents and decimal scientific notation', () => {
  for (const [shares, price, move, expected] of [
    [3, 0.05, -10, '-$0.01'],
    [3, 0.225, 10, '+$0.06'],
    [1_000_000, 1.45e-7, 20, '+$0.02'],
  ]) {
    const view = mount(practice([{ ...buy, shares, price }], { AAPL: { ...prices().AAPL, price } }))
    view.move(move)
    assert.ok(view.output.innerHTML.includes(expected))
    view.stop()
  }
})

test('Unsafe scenario totals never display as accurate values', () => {
  const quotes = prices()
  quotes.AAPL.price = 40_000_000_000_000
  const view = mount(practice([buy], quotes))
  view.move(20)
  assert.match(view.output.innerHTML, /too large to preview/)
  assert.doesNotMatch(view.output.innerHTML, /\$|NaN/)
  view.stop()
})
