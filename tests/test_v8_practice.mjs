import test from 'node:test'
import assert from 'node:assert/strict'
import {
  startingCash,
  cost,
  maxBuy,
  previewTrade,
  ledger,
  valueAccount,
  executable,
  receiptCSV,
} from '../v8/public/practice.js'

globalThis.ResizeObserver = class {}
const { createPractice } = await import('../v8/public/practice-view.js')
const day = '2026-12-21'
const later = '2026-12-22'
const buy = { side: 'buy', ticker: 'AAPL', shares: 2, price: 100, date: day }
const sell = { ...buy, side: 'sell', shares: 1, price: 120, date: later }
const close = { ticker: 'AAPL', asof: day, price: 100 }

test('A preview includes fees without changing the practice account', () => {
  const account = ledger([])
  assert.equal(startingCash, 1_000_000)
  assert.deepEqual(previewTrade(account, buy), {
    gross: 20000,
    fee: 10,
    net: -20010,
    balance: 979990,
    basis: 0,
    pnl: null,
  })
  assert.deepEqual(account, ledger([]))
  const replay = ledger([{ ...buy, fee: 0, balance: 9000000, net: 111 }])
  assert.equal(replay.cash, 979990)
  assert.deepEqual(replay.holdings.get('AAPL'), { shares: 2, basis: 20010 })
})

test('Weighted basis survives partial sales and fees reconcile on closing the holding', () => {
  const receipts = [buy, { ...buy, shares: 1, price: 130, date: later }, sell]
  const partial = ledger(receipts)
  assert.deepEqual(partial.holdings.get('AAPL'), { shares: 2, basis: 22011 })
  assert.equal(partial.realized, 988)
  const values = valueAccount(partial, { AAPL: { ...close, price: 125, asof: later } }, later)
  assert.equal(values.open, 2989)
  assert.equal(values.pnl, partial.realized + values.open)
  const closed = ledger([...receipts, { ...sell, shares: 2, price: 100 }])
  assert.equal(closed.fees, 33)
  assert.equal(closed.holdings.size, 0)
  assert.equal(closed.cash, 998967)
  assert.equal(closed.realized, -1033)
  assert.equal(closed.cash - startingCash, closed.realized)
})

test('Decimal half cents round consistently for fills and marks', () => {
  assert.deepEqual(cost(0.145, 1), { gross: 15, fee: 0 })
  assert.deepEqual(cost(1.005, 1), { gross: 101, fee: 0 })
  assert.deepEqual(cost(0.0001, 50), { gross: 1, fee: 0 })
  assert.equal(cost(0.0001, 49), null)
  const account = ledger([{ ...buy, price: 0.145, shares: 1 }])
  const values = valueAccount(account, { AAPL: { ...close, price: 0.145 } }, day)
  assert.equal(values.invested, 15)
  assert.equal(values.pnl, 0)
})

test('Max buy returns an affordable whole quantity and cannot ignore the fee', () => {
  assert.equal(maxBuy(100, startingCash), 99)
  assert.equal(maxBuy(10, 1000), 0)
  assert.equal(maxBuy(10, 1001), 1)
  for (const price of [0, -1, Infinity, NaN]) assert.equal(maxBuy(price, startingCash), 0)
  for (const price of [0.0001, 0.145, 0.4421, 1.005, 10, 104.23, 4456, 10000]) {
    const n = maxBuy(price, startingCash)
    if (n) assert.ok(previewTrade(ledger([]), { ...buy, price, shares: n }).balance >= 0)
    assert.ok(previewTrade(ledger([]), { ...buy, price, shares: n + 1 }).error)
  }
})

test('An invalid saved receipt invalidates the account without allowing overdrafts or shorts', () => {
  for (const bad of [
    null,
    {},
    'bad',
    [null],
    [sell],
    [buy, { ...sell, shares: 3 }],
    [buy, { ...buy, date: '2026-12-18' }],
    ...[
      { price: 0 },
      { price: NaN },
      { price: Infinity },
      { price: 1e24 },
      { shares: 100 },
      { shares: -1 },
      { shares: 1.2 },
      { shares: 0 },
      { shares: '1' },
      { shares: 1_000_000_001, price: 0.00001 },
      { side: 'short' },
      { ticker: '=RUN()' },
      { ticker: 'A,1' },
      { date: '2026-02-29' },
    ].map((fields) => [{ ...buy, ...fields }]),
  ])
    assert.equal(ledger(bad), null)
})

test('Missing quotes suppress totals without dropping holdings or valuing them at zero', () => {
  const account = ledger([buy, { ...buy, ticker: 'NVDA' }])
  for (const AAPL of [
    undefined,
    { ...close, price: null },
    { ...close, price: 0 },
    { ...close, asof: '2026-12-18' },
  ]) {
    const values = valueAccount(account, { AAPL, NVDA: { ...close, ticker: 'NVDA' } }, day)
    assert.equal(values.positions.length, 2)
    assert.equal(values.positions[0].mark, null)
    assert.equal(values.positions[0].pnl, null)
    assert.equal(values.positions[0].stale, true)
    assert.equal(values.positions[1].mark, 20000)
    for (const key of ['equity', 'invested', 'pnl', 'open']) assert.equal(values[key], null)
  }
  const stale = valueAccount(ledger([buy]), { AAPL: close }, later)
  assert.equal(stale.positions[0].stale, true)
  assert.equal(stale.pnl, -10)
})

test('Only positive verified prices for the current close are executable', () => {
  assert.equal(executable(close, day, true), true)
  for (const args of [
    [close, day, false],
    [close, day, 1],
    [close, later, true],
    [null, day, true],
    [close, null, true],
    [{ ...close, price: Infinity }, day, true],
    [{ ...close, price: -1 }, day, true],
    [{ ...close, asof: '2026-04-31' }, '2026-04-31', true],
  ])
    assert.equal(executable(...args), false)
})

test('Receipt CSV uses chronological USD values including fees and net realized P&L', () => {
  assert.deepEqual(receiptCSV(ledger([buy, sell])).split('\r\n'), [
    'date,ticker,side,shares,price_usd,fee_usd,cash_change_usd,realized_pnl_usd,balance_usd',
    '2026-12-21,AAPL,buy,2,100,0.10,-200.10,,9799.90',
    '2026-12-22,AAPL,sell,1,120,0.06,119.94,19.89,9919.84',
  ])
})

function practice(t) {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-21T23:00:00Z'))
  const state = { AAPL: { ...close }, saved: [], verified: true, persist: true }
  const nodes = {}
  const el = (key) => (nodes[key] ??= { focus() {} })
  const app = createPractice({
    get: () => structuredClone(state.saved),
    save: (key, receipts) => {
      if (state.persist) state.saved = structuredClone(receipts)
      return state.persist
    },
    modal: (html) => (state.html = html),
    dlg: { querySelector: el, close() {} },
    identity: (s) => s.ticker,
    source: () => 'Nasdaq',
    quotes: () => state,
    verified: () => state.verified,
    icon: () => '',
    redraw() {},
    notify: (message) => (state.message = message),
  })
  const review = () => {
    app.ticket('AAPL')
    el('#shares').value = '2'
    el('#order').onsubmit({ preventDefault() {} })
    assert.match(state.html, /Confirm practice buy/)
  }
  return {
    app,
    state,
    review,
    confirm: () => el('#fill-practice').onclick({ currentTarget: {} }),
    el,
  }
}

test('Practice tickets require confirmation, recheck quotes and protect cross-tab updates', (t) => {
  const { app, state, review, confirm } = practice(t)
  state.verified = false
  app.ticket('AAPL')
  assert.doesNotMatch(state.html, /id="order"/)
  state.verified = true
  review()
  assert.deepEqual(state.saved, [])
  state.AAPL = { ...close, price: 110 }
  confirm()
  assert.deepEqual(state.saved, [])
  review()
  state.verified = false
  confirm()
  assert.deepEqual(state.saved, [])
  state.verified = true
  review()
  state.saved = [{ ...buy, ticker: 'NVDA' }]
  confirm()
  assert.equal(state.saved.length, 1)
  assert.match(state.message, /another tab/)
  review()
  confirm()
  assert.equal(state.saved.length, 2)
  assert.equal(state.saved[1].price, 110)
  assert.match(app.dashboard(), /Unavailable/)
})

test('Storage failures use session memory and reset waits for explicit confirmation', (t) => {
  const { app, state, review, confirm, el } = practice(t)
  state.persist = false
  review()
  confirm()
  assert.deepEqual(state.saved, [])
  assert.match(app.dashboard(), /Storage unavailable/)
  assert.match(app.dashboard(), /Trade history/)
  app.reset()
  assert.match(app.dashboard(), /Trade history/)
  el('#erase-practice').onclick()
  assert.doesNotMatch(app.dashboard(), /Trade history/)
})
