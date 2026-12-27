import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import test from 'node:test'
import { requestDownload } from '../v8/public/download.js'
import { createFeed } from '../v8/public/practice-feed.js'
import { ledger, practiceBackup, readPracticeBackup } from '../v8/public/practice.js'

globalThis.ResizeObserver = class {}
const { createPractice, practiceStorageKey } = await import('../v8/public/practice-view.js')
const now = Date.parse('2026-12-23T15:30:00Z')
const buy = { ticker: 'AAPL', side: 'buy', shares: 3, price: 100, date: '2026-12-21' }
const sell = {
  ...buy,
  date: '2026-12-23',
  side: 'sell',
  price: 110,
  shares: 2,
  kind: 'personal',
  asof: '2026-12-23',
  at: now - 1000,
  placed: now,
}
const file = (text) => new File([text], 'practice.json', { type: 'application/json' })

test('Only receipt inputs survive backup and ledger replay, including legacy trades', async () => {
  const receipts = [buy, sell]
  const saved = practiceBackup([
    { ...buy, note: 'private' },
    { ...sell, key: 'private', cash: 42 },
  ])
  assert.doesNotMatch(saved, /private|cash|balance|fee|key|note/)
  assert.deepEqual(await readPracticeBackup(file(saved), now), receipts)
  assert.deepEqual(ledger(await readPracticeBackup(file(saved), now)), ledger(receipts))
  assert.equal(practiceBackup([]), null)
  assert.equal(practiceBackup([sell]), null)
})

test('Only supported files, schema and chronologically valid, affordable trades can be restored', async () => {
  const valid = JSON.parse(practiceBackup([buy, sell]))
  for (const data of [
    null,
    [],
    { ...valid, version: 2 },
    { ...valid, format: 'other' },
    { ...valid, watch: [] },
    ...[
      [],
      [null],
      [sell],
      [{ ...buy, ticker: '<A>' }],
      [{ ...buy, shares: 1000 }],
      [{ ...buy, shares: '3' }],
      [{ ...buy, balance: 9 }],
      [{ ...buy, date: '2026-12-24' }],
      [buy, { ...sell, placed: now + 1 }],
      [buy, { ...sell, at: null }],
      [buy, { ...sell, shares: 4 }],
      [buy, { ...sell, asof: '2026-12-24' }],
      [buy, sell, { ...buy, date: sell.date }],
      Array(10001).fill(null),
    ].map((trades) => ({ ...valid, trades })),
  ]) {
    assert.equal(await readPracticeBackup(file(JSON.stringify(data)), now), null)
  }
  for (const f of [
    file(''),
    file('{bad'),
    file(new Uint8Array([255, 0])),
    new File([JSON.stringify(valid)], 'practice.csv'),
    { name: 'bad.json', size: 2, arrayBuffer: async () => Promise.reject(new Error('unreadable')) },
  ])
    assert.equal(await readPracticeBackup(f, now), null)

  let reads = 0
  const tooLarge = { name: 'big.json', size: 2 * 1024 * 1024 + 1, arrayBuffer: () => reads++ }
  assert.equal(await readPracticeBackup(tooLarge, now), null)
  assert.equal(reads, 0)
})

function fixture(t, saved = [buy]) {
  t.mock.method(Date, 'now', () => now)
  const state = { saved, writes: 0, canSave: true }
  const nodes = new Map()
  function el(id) {
    if (!nodes.has(id)) nodes.set(id, { isConnected: true, focus() {} })
    return nodes.get(id)
  }
  const dlg = {
    open: false,
    close() {
      this.open = false
    },
    querySelector: el,
  }
  const feed = createFeed()
  const app = createPractice({
    feed,
    dlg,
    get: () => structuredClone(state.saved),
    save(key, value) {
      assert.equal(key, practiceStorageKey)
      state.writes++
      if (state.canSave) state.saved = structuredClone(value)
      return state.canSave
    },
    modal(html) {
      dlg.open = true
      state.html = html
    },
    notify(message) {
      state.message = message
    },
    redraw() {},
    icon: () => '',
    quotes: () => ({}),
  })
  assert.match(app.dashboard(), /Back up or restore/)
  app.start({ querySelector: (id) => (id === '#practice-backup' ? el(id) : null) })
  el('#practice-backup').onclick()
  const select = (f = file(practiceBackup([buy, sell]))) => {
    el('#restore-file').files = [f]
    return el('#restore-file').onchange()
  }
  return { dlg, el, state, select, app, feed }
}

test('Downloading a backup creates a local JSON blob, revokes it and keeps browser state', async (t) => {
  const { el, state } = fixture(t)
  const prior = globalThis.document
  t.after(() => {
    if (prior) globalThis.document = prior
    else delete globalThis.document
  })
  let blob, href
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'a')
      return {
        click() {
          assert.equal(this.download, 'stockpulse-practice.json')
          href = this.href
          blob = resolveObjectURL(href)
        },
      }
    },
  }
  t.mock.method(globalThis, 'setTimeout', (callback) => callback())
  el('#save-backup').onclick()
  assert.equal(resolveObjectURL(href), undefined)
  assert.equal(blob.type, 'application/json')
  assert.deepEqual(await readPracticeBackup(file(blob)), [buy])
  assert.equal(state.writes, 0)
})

test('The preview cannot write to the account until confirmed, and cancellation preserves it', async (t) => {
  const { state, select, dlg, el } = fixture(t)
  await select()
  assert.match(state.html, /Restore practice trades/)
  assert.doesNotMatch(state.html, /2 trades|9,919.74/)
  assert.equal(el('#restore-count').textContent, '2 trades')
  assert.equal(el('#restore-cash').textContent, '$9,919.74')
  assert.equal(el('#restore-open').textContent, '1')
  assert.match(el('#restore-date').textContent, /Dec/)
  assert.equal(state.writes, 0)
  dlg.close()
  el('#restore-confirm').onclick()
  assert.equal(state.writes, 0)
  assert.deepEqual(state.saved, [buy])
})

test('Restoration applies once and clears temporary prices from the previous account', async (t) => {
  const { state, select, dlg, el, feed } = fixture(t)
  const close = { ticker: 'AAPL', asof: '2026-12-22', price: 100 }
  feed.manual('AAPL', '150')
  assert.equal(feed.choose(close, true).kind, 'manual')
  await select()
  el('#restore-confirm').onclick()
  el('#restore-confirm').onclick()
  assert.equal(state.writes, 1)
  assert.equal(dlg.open, false)
  assert.deepEqual(state.saved, [buy, sell])
  assert.equal(feed.choose(close, true).kind, 'close')
})

test('An unreadable account can be restored only while the original is unchanged', async (t) => {
  const { state, select, el, app } = fixture(t, null)
  assert.match(app.dashboard(), /could not be read/)
  await select()
  assert.match(state.html, /unreadable trade history/)
  assert.equal(state.writes, 0)
  state.saved = [buy]
  el('#restore-confirm').onclick()
  assert.equal(state.writes, 0)
  assert.deepEqual(state.saved, [buy])
})

test('A cross-tab change prevents replacement', async (t) => {
  const { state, select, el } = fixture(t)
  await select()
  state.saved = []
  el('#restore-confirm').onclick()
  assert.equal(state.writes, 0)
  assert.match(state.message, /another tab/)
  assert.deepEqual(state.saved, [])
})

test('A failed write leaves the original book and manual prices in the tab', async (t) => {
  const { state, select, el, app, feed } = fixture(t)
  feed.manual('AAPL', '150')
  state.canSave = false
  await select()
  el('#restore-confirm').onclick()
  assert.equal(state.writes, 1)
  assert.deepEqual(state.saved, [buy])
  assert.doesNotMatch(app.dashboard(), /Session only|\$9,919.74/)
  assert.match(state.message, /unchanged/)
  assert.equal(feed.choose({ ticker: 'AAPL' }, true).kind, 'manual')
})

test('Invalid files and delayed reads cannot open an unwanted confirmation', async (t) => {
  const { state, select, el, dlg } = fixture(t)
  await select(file('[]'))
  assert.match(el('#restore-result').textContent, /valid/)
  assert.doesNotMatch(state.html, /restore-confirm/)
  const read = select()
  dlg.close()
  await read
  assert.doesNotMatch(state.html, /restore-confirm/)
  assert.equal(state.writes, 0)
})

test('Backup download errors stay visible in the dialog and leave trades intact', (t) => {
  const { el, state } = fixture(t)
  t.mock.method(URL, 'createObjectURL', () => {
    throw Error('blocked')
  })
  el('#save-backup').onclick()
  assert.match(el('#backup-result').textContent, /download/i)
  assert.deepEqual(state.saved, [buy])
  assert.equal(state.writes, 0)
})

test('Only the supported report names and output formats can create a download', (t) => {
  const prior = globalThis.document
  t.after(() => {
    if (prior) globalThis.document = prior
    else delete globalThis.document
  })
  let created = 0
  globalThis.document = {
    createElement: () => {
      created++
      return { click() {} }
    },
  }
  t.mock.method(globalThis, 'setTimeout', (callback) => callback())
  for (const args of [
    ['stockpulse-practice.json', '{}', 'text/csv'],
    ['stockpulse-practice.csv', 42, 'text/csv'],
    ['stockpulse-practice.csv', null, 'text/csv'],
    ['stockpulse-practice.csv', '', 'text/csv'],
    ['stockpulse-practice.html', 'x', 'text/html'],
    ['folder/stockpulse-practice.csv', 'x', 'text/csv'],
    ['stockpulse-practice.json', '{}', 'text/html'],
  ])
    assert.equal(requestDownload(...args), false)
  assert.equal(created, 0)
  for (const args of [
    ['stockpulse-practice.json', '{}', 'application/json'],
    ['stockpulse-practice.csv', 'date,ticker', 'text/csv'],
    ['stockpulse-screen-2026-12-23.csv', 'date,ticker', 'text/csv;charset=utf-8'],
    ['stockpulse-journal-2026-12-23.csv', 'date,ticker', 'text/csv'],
  ])
    assert.equal(requestDownload(...args), true)
  assert.equal(created, 4)
})

test('Restore validates actual byte length, the exact size boundary and count before applying anything', async (t) => {
  const { state, select } = fixture(t)
  const saved = practiceBackup([buy, sell])
  const limit = 2 * 1024 * 1024
  assert.deepEqual(await readPracticeBackup(file(saved.padEnd(limit)), now), [buy, sell])
  const atCapacity = Array(10_000).fill({ ...buy, shares: 1, price: 0.01 })
  const restored = await readPracticeBackup(file(practiceBackup(atCapacity)), now)
  assert.equal(restored.length, atCapacity.length)
  const bytes = new TextEncoder().encode(saved)
  for (const bad of [
    file(saved.padEnd(limit + 1)),
    { name: 'practice.json', size: bytes.length - 1, arrayBuffer: async () => bytes.buffer },
    { name: 'practice.json', size: bytes.length, arrayBuffer: async () => bytes },
    file(
      JSON.stringify({
        ...JSON.parse(saved),
        trades: Array(10001).fill({ ...buy, shares: 1, price: 0.01 }),
      }),
    ),
    file(JSON.stringify({ ...JSON.parse(saved), trades: [{ ...buy, shares: -1 }] })),
    file(JSON.stringify({ ...JSON.parse(saved), trades: [{ ...buy, price: -1 }] })),
    file(JSON.stringify({ ...JSON.parse(saved), trades: [{ ...buy, preferences: {} }] })),
  ]) {
    await select(bad)
    assert.doesNotMatch(state.html, /Restore practice trades\?/)
    assert.deepEqual(state.saved, [buy])
    assert.equal(state.writes, 0)
  }
  assert.equal(practiceBackup([buy, sell, { ...buy, date: sell.date }]), null)
})
