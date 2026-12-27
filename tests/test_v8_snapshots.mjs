import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { accepted, filingNotice, savedSnapshots, saveSnapshot } from '../v8/public/snapshots.js'

const read = (name) =>
  JSON.parse(readFileSync(new URL('../v8/public/' + name + '.json', import.meta.url)))
const model = read('data')
const market = read('market')
const day = model.asof

test('Only recorded, validated data through the latest completed session can displace a saved close', () => {
  assert.equal(accepted('model', model, null, day), model)
  assert.equal(accepted('model', model, null, model.dates.at(-2)), null)
  assert.equal(accepted('model', model, { asof: '2030-01-02' }, day), null)
  assert.equal(
    accepted('model', { ...model, paper: { ...model.paper, recorded: false } }, null, day),
    null,
  )
  assert.equal(accepted('model', { ...model, asof: { toString: null } }, model, day), null)
  assert.equal(accepted('market', { ...market, stocks: [] }, market, market.asof), null)
  assert.equal(accepted('unknown', model, null, day), null)
})

test('A late backup cannot displace a primary close, including on a second tab', async () => {
  const official = {
    ...market,
    provider: undefined,
    stocks: market.stocks.filter((s) => !s.asof && Number.isFinite(s.day)),
  }
  const backup = { ...official, provider: 'yahoo', metadataAsOf: market.asof }
  assert.equal(accepted('market', official, backup, market.asof), official)
  assert.equal(accepted('market', backup, official, market.asof), null)
  const data = new Map()
  let writes = 0
  globalThis.window = {
    location: new URL('https://example.org/dashboard/?q=no#practice'),
    caches: {
      open: async () => ({
        match: async (key) => (data.has(key) ? new Response(data.get(key)) : null),
        put: async (key, response) => {
          writes++
          data.set(key, await response.text())
        },
      }),
    },
  }
  for (const candidate of [backup, official, backup, official]) {
    await saveSnapshot('market', candidate, market.asof)
  }
  await saveSnapshot('model', { ...model, paper: null }, day)
  assert.equal(writes, 2)
  assert.deepEqual([...data.keys()], ['https://example.org/dashboard/market.json'])
  const [m, d] = await savedSnapshots()
  assert.equal(m, null)
  assert.equal(d.provider, undefined)
  assert.equal(d.asof, market.asof)
})

test('Disabled storage, quota errors and a stuck market read cannot block the model', async () => {
  globalThis.window = {
    location: new URL('https://example.org/'),
    get caches() {
      throw Error('Disabled')
    },
  }
  assert.deepEqual(await savedSnapshots(), [null, null])
  await saveSnapshot('model', model, day)
  let attempted = false
  globalThis.window = {
    location: new URL('https://example.org/'),
    caches: {
      open: async () => ({
        match: (key) =>
          key.endsWith('/market.json') ? new Promise(() => {}) : Response.json({ asof: day }),
        put: () => {
          attempted = true
          throw Error('Quota')
        },
      }),
    },
  }
  assert.deepEqual(await savedSnapshots(20), [{ asof: day }, null])
  await saveSnapshot('model', model, day)
  assert.equal(attempted, true)
})

test('Filing warnings start 14 days before the last usable day and do not predict a refresh', () => {
  assert.equal(filingNotice('2026-12-11', null), '')
  assert.equal(filingNotice('2026-12-11', '2027-02-24'), '')
  for (const date of ['2027-02-25', '2027-03-11'])
    assert.match(filingNotice('2026-12-11', date), /after Mar 11, 2027/)
  assert.match(filingNotice('2026-12-11', '2027-03-12'), /Showing the last available/)
})
