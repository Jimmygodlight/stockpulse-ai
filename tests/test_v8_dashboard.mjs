// Exercise the static entry point without a browser, credentials or a network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const files = new URL('../v8/public/', import.meta.url)
const read = (name) => JSON.parse(readFileSync(new URL(name, files)))
const nodes = new Map()
function element(key) {
  if (!nodes.has(key))
    nodes.set(key, {
      innerHTML: '',
      dataset: {},
      querySelector: element,
      clientWidth: 0,
      clientHeight: 0,
      isConnected: true,
    })
  return nodes.get(key)
}
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
}
globalThis.document = {
  querySelector: element,
  querySelectorAll: () => [],
  documentElement: element('html'),
  addEventListener() {},
}
globalThis.window = { scrollTo() {} }
globalThis.location = { hash: '#overview' }

async function run(id, edit) {
  nodes.clear()
  location.hash = '#overview'
  const revision = read('data.json')
  revision.stocks.find((s) => s.ticker === 'SPY').prices[252] = 999.93
  edit(revision)
  globalThis.fetch = async (url) => ({
    ok: true,
    json: () => (url.startsWith('https:') ? revision : read(url)),
  })
  await import(new URL('app.js?case=' + id, files))
  await new Promise(setImmediate)
  return element('main')
}

test('A validated same-date price revision supersedes the bundled close', async () => {
  const main = await run('corrected', () => {})
  assert.match(main.innerHTML, /\$999\.93/)
})
test('The fallback survives an incomplete remote response', async () => {
  const main = await run('incomplete', (r) => r.stocks.pop())
  assert.match(main.innerHTML, /Market overview/)
  assert.doesNotMatch(main.innerHTML, /\$999\.93/)
})
test('A draft cannot replace the published close', async () => {
  const main = await run('draft', (r) => {
    r.paper.recorded = false
  })
  assert.doesNotMatch(main.innerHTML, /\$999\.93/)
})
test('Navigation stays on known views and search text stays in the input', async () => {
  const main = await run('navigation', () => {})
  for (const [hash, title] of [
    ['#portfolio', 'Paper portfolio'],
    ['#backtests', 'Backtests'],
    ['#constructor', 'Market overview'],
    ['#unknown', 'Market overview'],
    ['#screener', 'Stock screener'],
  ]) {
    location.hash = hash
    window.onhashchange()
    assert(main.innerHTML.includes(title))
  }
  const text = 'AAPL & "special" <b>sample</b>'
  element('#query').oninput({ target: { value: text } })
  window.onhashchange()
  assert.equal(element('#query').value, text)
  assert(!main.innerHTML.includes('special'))
  assert(element('#table').innerHTML.includes('No matching stocks'))
  element('#query').oninput({ target: { value: 'Apple Inc.' } })
  assert(element('#table').innerHTML.includes('AAPL'))
})
