// Two public closes, scoped to this installation. Never cache a Request,
// provider response headers, practice data or the result of mergeQuotes().
import { filingAgeLimit, readJson, validModel } from './feed-validation.js'
import { carryBenchmark, validMarket } from './market.js'

const files = { model: 'data.json', market: 'market.json' }
const key = (kind) => new URL(files[kind], window.location.href).href
const open = () => window.caches?.open('stockpulse-public-v1')

// Prefer a correction from the published feed, but never replace an official
// close with a same-day fallback or a newer snapshot with an older one.
export function accepted(kind, incoming, prior, target) {
  if (
    typeof incoming?.asof !== 'string' ||
    incoming.asof > (target || new Date().toISOString().slice(0, 10)) ||
    (prior && incoming.asof < prior.asof)
  )
    return null
  if (kind === 'model') return validModel(incoming) && incoming.paper.recorded ? incoming : null
  if (kind !== 'market' || !validMarket(incoming)) return null
  if (incoming.asof === prior?.asof && incoming.provider && !prior.provider) return null
  return carryBenchmark(incoming, prior)
}

async function read(cache, kind) {
  try {
    const response = await cache?.match(key(kind))
    return response ? await readJson(response) : null
  } catch {
    return null
  }
}

// Do not hold up the dashboard on a locked, disabled or unresponsive store.
export async function savedSnapshots(timeout = 1000) {
  let timer
  try {
    const cache = Promise.resolve(open())
    const load = (kind) => cache.then((store) => read(store, kind)).catch(() => null)
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), timeout)
    })
    return await Promise.all(
      ['model', 'market'].map((kind) => Promise.race([load(kind), deadline])),
    )
  } catch {
    return [null, null]
  } finally {
    clearTimeout(timer)
  }
}

// Only call with the accepted public feed. Writes are best-effort and never
// affect the in-memory verification state used by alerts or practice trades.
export async function saveSnapshot(kind, feed, target) {
  try {
    const cache = await open()
    if (!cache) return
    const current = accepted(kind, await read(cache, kind), null, target)
    const next = accepted(kind, feed, current, target)
    if (!next || JSON.stringify(current) === JSON.stringify(next)) return
    await cache.put(key(kind), Response.json(next))
  } catch {
    // Private browsing, storage eviction and quota limits are normal here.
  }
}

export function filingNotice(filed, target) {
  if (!target) return ''
  const remaining = filingAgeLimit - (Date.parse(target) - Date.parse(filed)) / 86400000
  if (remaining > 14) return ''
  if (remaining < 0)
    return 'New forecasts require fresher SEC filings. Showing the last available forecasts.'
  const until = new Date(Date.parse(filed) + filingAgeLimit * 86400000).toLocaleDateString(
    'en-US',
    {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    },
  )
  return `New forecasts will need fresher SEC filings after ${until}.`
}
