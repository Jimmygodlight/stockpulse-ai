import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { validDate, validHistory, validModel } from '../v8/public/feed-validation.js'
import { validMarket } from '../v8/public/market.js'

const read = (name) =>
  JSON.parse(readFileSync(new URL('../v8/public/' + name + '.json', import.meta.url)))

test('Calendar validation accepts leap days and rejects rollover and object coercion', () => {
  assert.equal(validDate('2028-02-29'), true)
  for (const day of [
    '2026-02-29',
    '2026-04-31',
    '2026-00-10',
    ['2026-12-18'],
    { toString: null },
    null,
    20261218,
  ]) {
    assert.equal(validDate(day), false)
  }
})

test('A model cannot set directory-only metadata or replace typed indicators with display strings', () => {
  const model = read('data')
  assert(validModel(model))
  const stock = model.stocks.find((s) => s.eligible)
  const other = model.stocks.filter((s) => s !== stock)
  for (const change of [
    { cik: [stock.cik] },
    { eligible: 'false' },
    { win: 1.2 },
    { beat: -1 },
    { roa: '1' },
    { volatility: {} },
    { note: ['test'] },
    { name: 'Issuer\u202eName' },
    { sector: 'Stock\nLabel' },
    { explanation: 'x'.repeat(513) },
    { note: 'Missing source' },
    { noteProvider: 'Unverified', note: 'Example text' },
    { noteProvider: 'Gemini', note: '<b>Example text</b>' },
    { stream: true },
    { kind: 'personal' },
    { price: 1 },
    { day: 1 },
    { benchmark: true },
    { cap: 10 },
    { listed: true },
  ]) {
    assert.equal(validModel({ ...model, stocks: [{ ...stock, ...change }, ...other] }), false)
  }
  for (const noteProvider of ['OpenAI', 'Gemini', 'Research']) {
    const noted = { ...stock, noteProvider, note: 'Annualized return on assets was 5.0%.' }
    assert(validModel({ ...model, stocks: [noted, ...other] }))
  }
  assert.equal(
    validModel({ ...model, market: { ...model.market, regime: { toString: null } } }),
    false,
  )
})

test('Require a typed publication flag, numeric ledger and known order statuses', () => {
  const model = read('data')
  const p = model.paper
  for (const change of [
    { recorded: 'false' },
    { halted: 1 },
    { nav: '10000' },
    { winRate: 1.01 },
    { curve: [{ ...p.curve[0], spy: '100' }] },
    { signals: [{ ...p.signals[0], status: 'unknown' }] },
    { signals: [{ ...p.signals[0], entryPrice: 0 }] },
    { signals: [{ ...p.signals[0], mark: -1 }] },
    { signals: [{ ...p.signals[0], entryDate: p.signals[0].date }] },
  ]) {
    assert.equal(validModel({ ...model, paper: { ...p, ...change } }), false)
  }
  // Local previews load, but the live dashboard only accepts recorded publications.
  assert(validModel({ ...model, paper: { ...p, recorded: false } }))
  assert(validModel({ ...model, picks: [] }))
})

test('Market metadata dates must parse safely on both the primary and backup paths', () => {
  const directory = read('market')
  assert(validMarket(directory))
  for (const provider of [undefined, 'yahoo']) {
    for (const metadataAsOf of [['2026-12-17'], '2026-02-29', { toString: null }, '2099-01-01']) {
      assert.equal(validMarket({ ...directory, provider, metadataAsOf }), false)
    }
  }
  assert.equal(validMarket({ ...directory, asof: { toString: null } }), false)
})

test('Backtest counts, costs and chart values have to be finite numbers on aligned dates', () => {
  const history = read('history')
  const { expanded } = history
  assert(validHistory(history))
  for (const change of [
    { equities: '503' },
    { v6: expanded.v6.slice(1) },
    { costs: [{ ...expanded.costs[0], bps: '5' }] },
    { costs: [null] },
    { costs: [] },
  ]) {
    assert.equal(validHistory({ ...history, expanded: { ...expanded, ...change } }), false)
  }
  assert.equal(validHistory(null), false)
})

test('Bounded feed reads count decoded bytes and cancel excessive or malformed streams', async () => {
  const { readJson } = await import('../v8/public/feed-validation.js')
  const bytes = new TextEncoder().encode('["Δ"]')
  let cancelled = false
  const chunked = (chunks, declared) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk)
        },
        cancel() {
          cancelled = true
        },
      }),
      { headers: { 'Content-Length': String(declared) } },
    )
  const split = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, 3))
        controller.enqueue(bytes.slice(3))
        controller.close()
      },
    }),
  )
  assert.deepEqual(await readJson(split, bytes.length), ['Δ'])
  for (const response of [
    chunked([bytes], 500),
    chunked([bytes.slice(0, 2), bytes.slice(2)], 2),
    chunked([Uint8Array.of(255)], 1),
  ]) {
    cancelled = false
    await assert.rejects(readJson(response, bytes.length - 1), /Invalid feed/)
    assert.equal(cancelled, true)
    assert.equal(response.body.locked, false)
  }
  await assert.rejects(readJson(new Response('private message')), { message: 'Invalid feed' })
})

test('A recorded forecast needs a real filing strictly before its cutoff and at most 90 days old', () => {
  const d = read('data')
  assert.equal(d.filingsAsOf, '2026-12-11')
  for (const filed of [d.asof, '2026-12-10', '2026-12-12']) {
    assert.equal(validModel({ ...d, filingsAsOf: filed }), false)
  }
  const last = d.stocks.find((s) => s.filed === d.filingsAsOf)
  last.filed = d.filingsAsOf = d.asof
  assert.equal(validModel(d), false)
  last.filed = d.filingsAsOf = '2026-12-11'
  d.asof = d.paper.asof = d.dates[252] = '2027-03-11'
  assert(validModel(d))
  d.asof = d.paper.asof = d.dates[252] = '2027-03-12'
  assert.equal(validModel(d), false)
  d.paper.recorded = false
  assert(validModel(d))
})
