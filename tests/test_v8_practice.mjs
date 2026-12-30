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
    [{ ...close, kind: 'snapshot' }, day, true],
    [{ ...close, kind: 'manual' }, day, true],
    [{ ...close, kind: 'personal' }, day, true],
    [close, later, true],
    [null, day, true],
    [close, null, true],
    [{ ...close, price: Infinity }, day, true],
    [{ ...close, price: -1 }, day, true],
    [{ ...close, asof: '2026-04-31' }, '2026-04-31', true],
  ])
    assert.equal(executable(...args), false)
})

const trade = {
  ...buy,
  kind: 'personal',
  asof: day,
  at: Date.parse(day + 'T15:00:00Z'),
  placed: Date.parse(day + 'T15:16:00Z'),
}
const snapshot = {
  ...buy,
  ticker: 'MSFT',
  date: later,
  kind: 'snapshot',
  asof: '2026-12-18',
  at: null,
  placed: Date.parse(later + 'T18:22:00Z'),
}

test('Legacy positions retain their own quote cutoff after a later trade in another stock', () => {
  const account = ledger([buy, { ...buy, ticker: 'MSFT', date: later }])
  const values = valueAccount(
    account,
    { AAPL: close, MSFT: { ...close, ticker: 'MSFT', asof: later } },
    later,
  )
  assert.equal(values.equity, startingCash - 20)
  assert.equal(values.positions[0].stale, true)
  assert.equal(values.positions[1].stale, false)
  const missing = valueAccount(account, { AAPL: { ...close, ticker: 'MSFT' } }, later)
  assert.equal(missing.positions[0].quote, null)
  assert.equal(missing.equity, null)
})

test('An intraday fill and an older snapshot for another stock keep separate quote and execution dates', () => {
  const account = ledger([trade, snapshot])
  assert.equal(account.date, later)
  const quotes = {
    AAPL: { ...close, kind: 'personal', at: trade.at + 60000, price: 105 },
    MSFT: { ...snapshot, price: 120, asof: day },
  }
  const values = valueAccount(account, quotes, day)
  assert.equal(values.open, 4980)
  assert.equal(values.equity, startingCash + 4980)
  assert.equal(values.positions[0].stale, false)
  assert.equal(values.positions[1].stale, true)
  assert.equal(values.positions[1].quote.asof, day)
  assert.equal(account.trades[1].asof, '2026-12-18')
})

test('A partial sale updates the mark floor without changing the remaining cost basis', () => {
  const partial = {
    ...trade,
    side: 'sell',
    kind: 'manual',
    shares: 1,
    price: 105,
    at: trade.placed + 1000,
    placed: trade.placed + 1000,
  }
  const account = ledger([trade, partial])
  for (const quote of [
    undefined,
    { ...close, asof: '2026-12-18' },
    { ...close, kind: 'personal', at: trade.at },
    { ...close, kind: 'manual', at: Infinity },
    { ...close, kind: 'unexpected' },
    { ...close, price: -1 },
  ]) {
    const value = valueAccount(account, { AAPL: quote }, day)
    const p = value.positions[0]
    assert.equal(p.mark, 10500)
    assert.equal(p.pnl, 495)
    assert.equal(p.stale, true)
    assert.equal(p.quote.kind, 'fill')
    assert.equal(p.quote.at, partial.at)
    assert.equal(p.quote.asof, day)
    assert.equal(value.pnl, value.open + account.realized)
  }
  const current = { ...close, price: 110, at: partial.at + 1000, kind: 'personal' }
  const marked = valueAccount(account, { AAPL: current }, '2026-12-18')
  assert.equal(marked.open, 995)
  assert.equal(marked.positions[0].stale, false)
  assert.equal(marked.positions[0].quote.kind, 'personal')
  assert.equal(
    valueAccount(account, { AAPL: { ...current, stale: true } }, day).positions[0].stale,
    true,
  )
  const end = valueAccount(account, { AAPL: { ...close, price: 115 } }, day)
  assert.equal(end.open, 1495)
})

test('A delayed intraday quote cannot roll back the same session’s closing mark', () => {
  const eod = { ...trade, kind: 'close', at: null, placed: Date.parse(day + 'T22:30:00Z') }
  const quote = { ...close, kind: 'personal', price: 110, at: trade.at }
  const fallback = valueAccount(ledger([eod]), { AAPL: quote }, day)
  assert.equal(fallback.positions[0].quote.kind, 'fill')
  assert.equal(fallback.positions[0].mark, 20000)
  assert.equal(valueAccount(ledger([buy]), { AAPL: quote }, day).equity, null)
  const next = { ...quote, asof: later, at: Date.parse(later + 'T15:30:00Z') }
  assert.equal(valueAccount(ledger([eod]), { AAPL: next }, day).open, 1990)
})

test('A manual price after an early closing bell keeps its own timestamp', () => {
  const asof = '2026-12-24'
  const at = Date.parse(asof + 'T18:05:00Z')
  const manual = { ...trade, date: asof, asof, kind: 'manual', at, placed: at }
  const quote = { ...close, asof, price: 101 }
  const after = valueAccount(ledger([manual]), { AAPL: quote }, asof)
  assert.equal(after.positions[0].quote.kind, 'fill')
  const before = valueAccount(ledger([{ ...manual, at: at - 600000 }]), { AAPL: quote }, asof)
  assert.equal(before.positions[0].mark, 20200)
})

test('Receipt times follow New York days, reject malformed metadata and keep execution order', () => {
  const evening = Date.parse(later + 'T02:00:00Z')
  assert.ok(ledger([{ ...trade, kind: 'manual', at: evening, placed: evening }]))
  for (const fields of [
    { kind: '=BAD' },
    { asof: later },
    { at: null },
    { at: trade.placed + 1 },
    { placed: 1e22 },
    { placed: undefined },
    { at: NaN },
    { date: later },
    { asof: '2026-12-18' },
    { kind: undefined },
  ])
    assert.equal(ledger([{ ...trade, ...fields }]), null)
  assert.equal(ledger([trade, { ...trade, placed: trade.placed - 1 }]), null)
  assert.equal(ledger([{ ...snapshot, asof: '2026-12-32' }]), null)
  assert.ok(ledger([buy, snapshot]))
})

test('Mixed CSV exports include fill provenance, two separate dates and UTC timestamps', () => {
  const csv = receiptCSV(ledger([buy, trade, snapshot])).split('\r\n')
  assert.match(csv[0], /,kind,asof,quote_time_utc,placed_utc$/)
  assert.match(csv[1], /,close,2026-12-21,,$/)
  assert.ok(
    csv[2].endsWith(',personal,2026-12-21,2026-12-21T15:00:00.000Z,2026-12-21T15:16:00.000Z'),
  )
  assert.ok(csv[3].endsWith(',snapshot,2026-12-18,,2026-12-22T18:22:00.000Z'))
  assert.ok(csv.every((row) => row.split(',').length === 13))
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
  const el = (key) => (nodes[key] ??= { isConnected: true, focus() {} })
  const dlg = {
    open: false,
    querySelector: el,
    close() {
      this.open = false
    },
  }
  const app = createPractice({
    get: () => structuredClone(state.saved),
    save: (key, receipts) => {
      if (state.persist) state.saved = structuredClone(receipts)
      return state.persist
    },
    modal(html) {
      state.html = html
      dlg.open = true
      for (const id of ['#order', '#fill-practice']) {
        if (nodes[id]) nodes[id].isConnected = false
        delete nodes[id]
      }
    },
    dlg,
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
    dlg,
    confirm: () => el('#fill-practice').onclick(),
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

test('A session-only account cannot overwrite a different saved account when storage returns', (t) => {
  const { app, state, review, confirm } = practice(t)
  state.persist = false
  review()
  confirm()
  state.saved = [{ ...buy, ticker: 'NVDA' }]
  state.persist = true
  review()
  confirm()
  assert.deepEqual(state.saved, [{ ...buy, ticker: 'NVDA' }])
  assert.match(app.dashboard(), /Session only/)
  assert.match(app.dashboard(), /Back up.*before reloading/)
  assert.match(app.dashboard(), /\$9,599\.80/)
})

test('A session-only account can save its full history when storage returns unchanged', (t) => {
  const { app, state, review, confirm } = practice(t)
  state.saved = [buy]
  state.persist = false
  review()
  confirm()
  state.persist = true
  review()
  confirm()
  assert.equal(state.saved.length, 3)
  assert.deepEqual(state.saved[0], buy)
  assert.doesNotMatch(app.dashboard(), /Session only/)
})

test('Reviewing a saved close, editing and switching sides preserve a deliberate quantity', (t) => {
  const { app, state, el } = practice(t)
  state.verified = false
  state.saved = [{ ...buy, shares: 5 }]
  app.ticket('AAPL')
  el('#use-snapshot').onclick()
  el('#order').onclick({ target: { dataset: { portion: '50' } } })
  assert.equal(el('#shares').value, '47')
  el('#shares').value = '3'
  el('#order').onsubmit({ preventDefault() {} })
  assert.match(state.html, /Confirm practice buy/)
  el('#edit-practice').onclick()
  assert.match(state.html, /id="order"/)
  assert.match(state.html, /value="3"/)
  el('#shares').value = '3'
  el('#ticket-sell').onclick()
  assert.match(state.html, /Review practice sell/)
  assert.match(state.html, /max="5" value="3"/)
  el('#order').onclick({ target: { dataset: { portion: '100' } } })
  assert.equal(el('#shares').value, '5')
  el('#order').onsubmit({ preventDefault() {} })
  state.AAPL.price = 150
  el('#edit-practice').onclick()
  assert.doesNotMatch(state.html, /id="order"/)
  assert.match(state.html, /id="use-snapshot"/)
  el('#use-snapshot').onclick()
  assert.match(state.html, /max="5" value="5"/)
  assert.equal(state.saved.length, 1)
})

test('A changed price reopens the correct order for review, while an unreadable account offers recovery', (t) => {
  const { app, state, el, review, confirm } = practice(t)
  review()
  state.AAPL.price = 112
  confirm()
  assert.equal(state.saved.length, 0)
  el('#reopen-practice').onclick()
  assert.match(state.html, /Review practice buy/)
  assert.match(state.html, /value="2"/)
  assert.match(state.html, /\$112\.00/)
  state.saved = null
  app.ticket('AAPL')
  assert.doesNotMatch(state.html, /Reopen ticket/)
  assert.match(state.html, /restore a backup or reset/)
})

test('Closing a pending quote connection aborts the request and ignores a late result', async (t) => {
  const { createFeed } = await import('../v8/public/practice-feed.js')
  const previous = globalThis.window
  globalThis.window = {}
  t.after(() => {
    globalThis.window = previous
  })
  const at = Date.parse('2026-12-23T15:00Z')
  const slow = Promise.withResolvers()
  let signal,
    calls = 0
  const feed = createFeed({
    now: () => at,
    request: async (ticker, unused, options) => {
      signal = options.signal
      calls++
      return slow.promise
    },
  })
  const nodes = {}
  const el = (id) => (nodes[id] ??= { isConnected: true, focus() {}, querySelector: el })
  const app = createPractice({
    get: () => [],
    feed,
    modal() {},
    dlg: { open: true, querySelector: el },
    monitor: {
      begin() {
        assert.fail('dismissed key cannot activate')
      },
    },
  })
  app.connect()
  const submit = () => el('#feed-form').onsubmit({ preventDefault() {} })
  el('#feed-key').value = 'not valid'
  await submit()
  assert.match(el('#feed-result').textContent, /valid personal/)
  assert.equal(calls, 0)
  el('#feed-key').value = 'only-a-test-fixture'
  const request = submit()
  await submit()
  assert.equal(calls, 1)
  assert.equal(el('#feed-key').value, '')
  app.cancelConnection()
  assert(signal.aborted)
  slow.resolve({ ticker: 'AAPL', price: 130, asof: '2026-12-23', at })
  await request
  assert.equal(feed.connected(), false)
  assert.equal(feed.quote('AAPL'), null)
})

test('A streamed ticket shows the latest price before review, holds it for 15 seconds, then expires', async (t) => {
  const { createFeed } = await import('../v8/public/practice-feed.js')
  let now = Date.parse('2026-12-23T15:00Z')
  t.mock.method(Date, 'now', () => now)
  const feed = createFeed({
    request: async () => ({
      ticker: 'AAPL',
      at: now,
      asof: '2026-12-23',
      price: 120,
      prior: 119,
      exchange: 'NASDAQ',
      mic_code: 'XNGS',
    }),
  })
  feed.connect('fixture-key-for-ticket')
  await feed.load('AAPL')
  let saved = [],
    html = ''
  const nodes = {}
  const el = (id) => (nodes[id] ??= { isConnected: true, focus() {} })
  const app = createPractice({
    get: () => saved,
    save: (_, items) => {
      saved = items
      return true
    },
    feed,
    modal: (s) => (html = s),
    dlg: { open: true, querySelector: el, close() {} },
    identity: (s) => s.ticker,
    quotes: () => ({ AAPL: { ticker: 'AAPL', price: 119, asof: '2026-12-22' } }),
    verified: () => true,
    source: () => '',
    redraw() {},
    notify() {},
  })
  function tick(price) {
    now += 1000
    assert(feed.ingest('AAPL', { price, at: now, currency: 'USD', exchange: 'NASDAQ' }))
    app.repaint()
  }
  async function order() {
    app.ticket('AAPL')
    await new Promise(setImmediate)
    el('#shares').value = '3'
    tick(125.11)
    assert.equal(el('#ticket-price').textContent, '$125.11')
    el('#order').onsubmit({ preventDefault() {} })
    assert.match(html, /held for 15 seconds/)
    assert.match(html, /3 × \$125.11/)
    tick(125.26)
  }
  await order()
  el('#fill-practice').onclick({ currentTarget: {} })
  assert.equal(saved[0].price, 125.11)
  assert.equal(saved[0].shares, 3)
  await order()
  now += 15000
  el('#fill-practice').onclick({ currentTarget: {} })
  assert.match(html, /Reopen the ticket/)
  assert.equal(saved.length, 1)
  await order()
  const choose = feed.choose
  feed.choose = (...args) => ({ ...choose(...args), stream: false })
  el('#fill-practice').onclick()
  assert.match(html, /Price or source changed/)
  assert.equal(saved.length, 1)
})

test('The order preview and confirmation show the resulting position without mutating it', (t) => {
  const { app, state, el } = practice(t)
  state.saved = [buy]
  for (const [side, quantity, expected] of [
    ['buy', 3, 5],
    ['sell', 1, 1],
    ['sell', 2, 0],
  ]) {
    app.ticket('AAPL', side)
    el('#shares').value = String(quantity)
    el('#shares').oninput()
    const text = 'Shares after trade<b>' + expected + '</b>'
    assert.ok(el('#ticket-total').innerHTML.includes(text))
    el('#order').onsubmit({ preventDefault() {} })
    assert.ok(state.html.includes(text))
    assert.deepEqual(state.saved, [buy])
  }
})

test('History pages show the newest trades first and preserve the complete ledger for exports', (t) => {
  const { app, state, el } = practice(t)
  state.saved = Array.from({ length: 52 }, (_, i) => ({
    ...buy,
    shares: 1,
    side: i % 2 ? 'sell' : 'buy',
    price: 100 + i,
  }))
  const original = structuredClone(state.saved)
  const html = app.dashboard()
  assert.match(html, /1–25 of 52/)
  assert.match(html, /\$151\.00[\s\S]*\$127\.00/)
  assert.doesNotMatch(html, /\$126\.00/)
  const stop = app.start({ querySelector: el })
  const older = el('#trades-older'),
    newer = el('#trades-newer')
  assert.equal(newer.disabled, true)
  older.onclick()
  assert.equal(el('#trade-range').textContent, '26–50 of 52')
  assert.match(el('#trade-rows').innerHTML, /\$126\.00[\s\S]*\$102\.00/)
  older.onclick()
  assert.equal(el('#trade-range').textContent, '51–52 of 52')
  assert.equal(older.disabled, true)
  assert.match(el('#trade-rows').innerHTML, /\$101\.00[\s\S]*\$100\.00/)
  assert.equal(el('#trade-rows').innerHTML.match(/<tr>/g).length, 2)
  newer.onclick()
  assert.equal(older.disabled, false)
  assert.equal(el('#trade-range').textContent, '26–50 of 52')
  assert.deepEqual(state.saved, original)
  assert.equal(receiptCSV(ledger(state.saved)).split('\r\n').length, 53)
  stop()
  state.saved = state.saved.slice(0, 24)
  assert.doesNotMatch(app.dashboard(), /id="trades-older"/)
})

test('Set price previews the selected holding and whole account without changing them', (t) => {
  const { app, state, el } = practice(t)
  const other = { ...buy, ticker: 'MSFT', shares: 1 }
  state.saved = [buy, other]
  state.MSFT = { ...close, ticker: 'MSFT', price: 110 }
  const before = app.dashboard()
  app.mark('AAPL')
  assert.match(state.html, /id="mark-preview" role="status"/)
  assert.match(state.html, /Preview only/)
  const price = el('#mark-price')
  const preview = el('#mark-preview')
  price.value = '110.0025'
  price.oninput()
  // Round the full position once and include both holdings' purchase fees.
  assert.match(preview.innerHTML, /AAPL value.*\$220\.01/)
  assert.match(preview.innerHTML, /AAPL open P&amp;L.*\+\$19\.91/)
  assert.match(preview.innerHTML, /Account value.*\$10,029\.86/)
  assert.equal(app.dashboard(), before)
  for (const bad of ['', '0', '1e6', '10.123456789', '<b>bad</b>']) {
    price.value = bad
    price.oninput()
    assert.equal(preview.innerHTML, '')
  }
  assert.equal(app.dashboard(), before)
  price.value = '90'
  price.oninput()
  assert.match(preview.innerHTML, /-\$20\.10/)
  assert.match(preview.innerHTML, /\$9,989\.85/)
  assert.equal(app.dashboard(), before)
  el('#mark-form').onsubmit({ preventDefault() {} })
  assert.match(app.dashboard(), /\$9,989\.85/)
  assert.deepEqual(state.saved, [buy, other])
})

test('Set price preserves an existing mark on cancel and skips totals with missing prices', (t) => {
  const { app, state, el } = practice(t)
  state.saved = [buy, { ...buy, ticker: 'MSFT' }]
  app.mark('AAPL')
  el('#mark-price').value = '115'
  el('#mark-form').onsubmit({ preventDefault() {} })
  const prior = app.dashboard()
  assert.match(prior, /\$230\.00/)
  app.mark('AAPL')
  el('#mark-price').value = '110'
  el('#mark-price').oninput()
  assert.match(el('#mark-preview').innerHTML, /AAPL value.*\$220\.00/)
  assert.match(el('#mark-preview').innerHTML, /Account value.*—/)
  for (const side of ['buy', 'sell']) {
    app.mark('AAPL', side)
    assert.doesNotMatch(state.html, /mark-preview/)
  }
  assert.equal(app.dashboard(), prior)
})

test('A price preview cannot be applied to holdings that changed in another tab', (t) => {
  const { app, state, el } = practice(t)
  state.saved = [buy]
  app.mark('AAPL')
  el('#mark-price').value = '125'
  el('#mark-price').oninput()
  assert.match(el('#mark-preview').innerHTML, /\$250\.00/)
  state.saved = [{ ...buy, shares: 3 }]
  el('#mark-form').onsubmit({ preventDefault() {} })
  assert.match(el('#mark-error').textContent, /holdings changed/)
  assert.doesNotMatch(app.dashboard(), /Manual · /)
})

test('Trade math rejects invalid order sizes, unsafe prices and malformed cash amounts', () => {
  for (const price of [-1, 0, '1', Number.MAX_VALUE, Infinity, NaN]) {
    assert.equal(cost(price, 1), null)
    assert.equal(maxBuy(price, startingCash), 0)
    assert.equal(executable({ ...close, price }, day, true), false)
    assert.equal(ledger([{ ...buy, price }]), null)
  }
  for (const shares of [-1, 0, 0.5, '1', 1_000_000_001, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(cost(0.000001, shares), null)
    assert.ok(previewTrade(ledger([]), { ...buy, shares, price: 0.000001 }).error)
  }
  for (const cash of ['100000', -1, 20.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(maxBuy(1, cash), 0)
  }
  assert.equal(ledger([Object.create(buy)]), null)
  assert.equal(maxBuy(0.000001, startingCash), 1_000_000_000)
  assert.equal(ledger([{ ...buy, shares: 1_000_000_000, price: 0.000001 }]).cash, 899950)
})

test('An unsafe total is suppressed even when individual marks are representable', () => {
  const account = ledger([buy, { ...buy, ticker: 'MSFT' }])
  const price = 25_000_000_000_000
  const values = valueAccount(
    account,
    { AAPL: { ...close, price }, MSFT: { ...close, ticker: 'MSFT', price } },
    day,
  )
  assert.ok(values.positions.every(({ mark }) => Number.isSafeInteger(mark)))
  for (const field of ['invested', 'equity', 'pnl', 'open']) assert.equal(values[field], null)
})

test('The ledger refuses gains beyond safe cent precision even when the cash balance still fits', () => {
  const first = { ...buy, ticker: 'MSFT', shares: 1, price: 1 }
  const firstSale = { ...first, side: 'sell', price: 60_000_000_000_000 }
  const reinvest = { ...first, ticker: 'TSLA', price: 50_000_000_000_000 }
  const secondSale = { ...buy, side: 'sell', shares: 1, price: 40_000_000_000_000 }
  const history = [buy, first, firstSale, reinvest]
  const book = ledger(history)
  const { gross, fee } = cost(secondSale.price, secondSale.shares)
  assert.ok(Number.isSafeInteger(book.cash + gross - fee))
  assert.ok(previewTrade(book, secondSale).error)
  assert.equal(ledger([...history, secondSale]), null)
})

test('Legacy receipts remain valid before timed fills and cannot reset the placement clock', () => {
  assert.ok(ledger([buy, buy, trade]))
  assert.equal(ledger([trade, buy]), null)
  assert.equal(ledger([trade, buy, { ...trade, placed: trade.placed - 1 }]), null)
})

test('CSV exports replay typed receipts and discard untrusted computed fields', () => {
  const book = ledger([buy, sell])
  const original = receiptCSV(book)
  book.trades[1].fee = 'bad fee'
  book.trades[1].pnl = 'bad profit'
  book.trades[1].balance = -1
  assert.equal(receiptCSV(book), original)
  book.trades[1].ticker = 'Bad,Header'
  assert.equal(receiptCSV(book), null)
})

test('Closed, superseded and repeated tickets cannot submit a simulated trade', (t) => {
  const { app, dlg, el, review, state } = practice(t)
  app.ticket('AAPL')
  const firstForm = el('#order')
  el('#shares').value = '2'
  dlg.close()
  firstForm.onsubmit({ preventDefault() {} })
  assert.doesNotMatch(state.html, /Confirm practice buy/)
  review()
  const before = state.html
  firstForm.onsubmit({ preventDefault() {} })
  assert.equal(state.html, before)
  const old = el('#fill-practice')
  dlg.close()
  old.onclick()
  assert.deepEqual(state.saved, [])
  review()
  old.onclick()
  assert.deepEqual(state.saved, [])
  const active = el('#fill-practice')
  active.onclick()
  assert.equal(active.disabled, true)
  assert.equal(state.saved.length, 1)
  const notice = state.message
  active.onclick()
  assert.equal(state.saved.length, 1)
  assert.equal(state.message, notice)
  review()
  el('#fill-practice').onclick()
  assert.equal(state.saved.length, 2)
})
