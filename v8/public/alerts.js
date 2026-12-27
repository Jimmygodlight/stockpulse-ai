import { expectedClose } from './freshness.js'
import { matches, relevance } from './market.js'
import { dateLabel } from './charts.js'

const limit = 40
const key = 'closingAlerts'
const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
})
const money = (amount) => usd.format(amount)
const validDate = (date) =>
  typeof date === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date)) &&
  new Date(date).toISOString().startsWith(date)
const sourceName = (s) => s === 'Nasdaq' || s === 'Yahoo Finance'
const validPrice = (n) => Number.isFinite(n) && n > 0
const reached = (rule, price) =>
  rule.side === 'above' ? price >= rule.target : price <= rule.target
const sideLabel = (side) => (side === 'above' ? 'At or above' : 'At or below')

export function alertPrice(input) {
  if (typeof input !== 'string' || !/^(?:\d{1,9}(?:\.\d{0,4})?|\.\d{1,4})$/.test(input.trim()))
    return null
  const value = Number(input)
  return validPrice(value) ? value : null
}

// Reconstruct just the fields we write. A corrupt browser entry must never
// turn into an active rule, injected markup or an invented hit.
export function readAlerts(value) {
  if (!Array.isArray(value)) return []
  const rules = []
  for (const item of value.slice(0, limit)) {
    if (!item || typeof item.ticker !== 'string' || !/^[A-Z][A-Z0-9-]{0,10}$/.test(item.ticker))
      continue
    const { ticker, side, target, since, hit } = item
    if (
      !['above', 'below'].includes(side) ||
      !validPrice(target) ||
      alertPrice(String(target)) !== target ||
      !validDate(since)
    )
      continue
    if (
      hit !== null &&
      (!validDate(hit?.date) ||
        hit.date <= since ||
        !validPrice(hit.price) ||
        !sourceName(hit.source) ||
        !reached(item, hit.price))
    )
      continue
    if (rules.some((r) => r.ticker === ticker && r.side === side && r.target === target)) continue
    rules.push({
      ticker,
      side,
      target,
      since,
      hit: hit && { date: hit.date, price: hit.price, source: hit.source },
    })
  }
  return rules
}

// One observation per check. A retained close, an unverified fallback, or the
// same session on which the rule was armed can never trigger it.
export function checkClose(rule, row, current, verified, source) {
  if (
    rule.hit ||
    !current ||
    !row ||
    row.ticker !== rule.ticker ||
    row.asof !== current ||
    current <= rule.since ||
    !verified ||
    !sourceName(source) ||
    !validPrice(row.price) ||
    !reached(rule, row.price)
  )
    return rule
  return { ...rule, hit: { date: current, price: row.price, source } }
}

export function createAlerts({
  get,
  save,
  notify,
  modal,
  dlg,
  identity,
  stock,
  quoteSource,
  quotes,
  verified,
  onCount,
  currentClose = expectedClose,
}) {
  let rules = readAlerts(get(key, []))
  let temporary = false
  const $ = (selector) => dlg.querySelector(selector)
  const count = () => onCount(rules.filter((r) => r.hit).length)
  count()

  // Another open tab may edit or remove a rule. Refresh our local list
  // before acting so a background poll cannot resurrect the old rule.
  function sync() {
    if (temporary) return false
    const latest = readAlerts(get(key, rules))
    if (JSON.stringify(latest) === JSON.stringify(rules)) return false
    rules = latest
    count()
    return true
  }
  function persist(next) {
    rules = next
    save(key, next)
    temporary = JSON.stringify(get(key, null)) !== JSON.stringify(next)
    count()
  }
  function quoteText(row) {
    if (!row) return 'Price unavailable'
    return `${money(row.price)} · ${dateLabel(row.asof)} · ${verified(row) ? quoteSource(row) : 'Saved close'}`
  }
  function notice() {
    return `<p class="alert-note">This browser checks the latest confirmed close when StockPulse refreshes. It skips missed sessions. No intraday or push notifications.</p>`
  }
  function alertRows() {
    if (!rules.length)
      return '<div class="alert-empty"><strong>No alerts yet</strong><p>Search for a stock to track a closing price.</p></div>'
    return rules
      .map((rule, i) => ({ rule, i }))
      .sort((a, b) => Number(!!b.rule.hit) - Number(!!a.rule.hit))
      .map(({ rule, i }) => {
        const { ticker, side, target, hit } = rule
        const row = quotes()[ticker]
        const detail = hit
          ? `${money(hit.price)} · ${dateLabel(hit.date)} · ${hit.source}`
          : quoteText(row)
        return `<article class="alert-item" aria-label="${ticker} · ${sideLabel(side)} ${money(target)}">
        <div class="alert-line">
          <button data-view="${i}" ${row ? '' : 'disabled'} aria-label="View ${ticker} details">${ticker}</button>
          <b>${sideLabel(side)} ${money(target)}</b>
          <span class="alert-badge${hit ? ' hit' : ''}">${hit ? 'Triggered' : 'Active'}</span>
        </div>
        <p>${hit ? 'Triggered at' : 'Last close'} · ${detail}</p>
        <div class="alert-buttons">
          ${hit ? `<button data-rearm="${i}">Rearm</button>` : ''}
          <button data-edit="${i}" ${row ? '' : 'disabled'}>Edit</button>
          <button data-remove="${i}">Remove</button>
        </div>
      </article>`
      })
      .join('')
  }
  function center(message = '') {
    modal(
      `<div class="alerts-center">
      <h2 id="title">Closing price alerts</h2>
      ${notice()}
      <label class="input"><svg class="icon" aria-hidden="true"><use href="icons.svg#search"/></svg>
      <input type="search" id="alert-search" placeholder="Add an alert by ticker or company" aria-label="Find stock for an alert" autocomplete="off"></label>
      <div class="alert-results"></div>
      <div class="alert-message" role="status">${message}${temporary ? ' Browser storage is unavailable. Changes last until reload.' : ''}</div>
      <div class="alert-list">${alertRows()}</div>
    </div>`,
      'alerts',
    )
    const input = $('#alert-search'),
      results = $('.alert-results')
    input.oninput = () => {
      const term = input.value.trim()
      if (!term) {
        results.innerHTML = ''
        return
      }
      const found = Object.values(quotes())
        .filter((s) => matches(s, term))
        .sort((a, b) => relevance(a, term) - relevance(b, term) || (b.cap || 0) - (a.cap || 0))
        .slice(0, 7)
      results.innerHTML =
        found
          .map(
            (s) =>
              `<button data-create="${s.ticker}">${identity(s)}<span>${money(s.price)}<small>${dateLabel(s.asof)}</small></span></button>`,
          )
          .join('') || '<p role="status">No matches. Try another ticker or company.</p>'
    }
    input.onkeydown = (e) => {
      if (e.isComposing || !['Enter', 'ArrowDown'].includes(e.key)) return
      const first = results.querySelector('button')
      if (!first) return
      e.preventDefault()
      if (e.key === 'Enter') first.click()
      else first.focus()
    }
    results.onkeydown = (e) => {
      if (e.isComposing || !['ArrowUp', 'ArrowDown'].includes(e.key)) return
      e.preventDefault()
      const button = e.target
      if (e.key === 'ArrowDown') button.nextElementSibling?.focus()
      else (button.previousElementSibling || input).focus()
    }
    $('.alerts-center').onclick = (e) => {
      const d = e.target.closest('button')?.dataset
      if (!d) return
      if (sync()) return center('Alerts changed in another tab. Please try again.')
      if (d.create) return editor(d.create)
      if (d.view) return stock(rules[d.view].ticker)
      if (d.edit) return editor(rules[d.edit].ticker, Number(d.edit))
      if (d.remove) {
        const removed = rules[d.remove]
        persist(rules.filter((r) => r !== removed))
        center(removed.ticker + ' alert removed.')
      }
      if (d.rearm) {
        const rule = rules[d.rearm]
        const since = currentClose()
        if (!since || since < rule.hit.date)
          return center('Could not verify the trading calendar. Try again later.')
        persist(rules.map((r) => (r === rule ? { ...rule, since, hit: null } : r)))
        center(rule.ticker + ' rearmed for a future close.')
      }
    }
    input.focus()
  }
  function editor(ticker, index = -1) {
    const row = quotes()[ticker],
      original = rules[index]
    const before = JSON.stringify(rules)
    if (!row) return center('That stock is unavailable.')
    if (!original && rules.length >= limit)
      return center(`Remove an alert before adding more. The limit is ${limit}.`)
    let side = original?.side || 'above'
    modal(
      `<form class="alert-edit">
      <h2 id="title">${original ? 'Edit' : 'Create'} alert</h2>
      <div class="alert-quote">${identity(row)}<p>Close · ${quoteText(row)}</p></div>
      <div class="switch" role="group" aria-label="Closing price condition">
        <button type="button" data-side="above" aria-pressed="${side === 'above'}">At or above</button>
        <button type="button" data-side="below" aria-pressed="${side === 'below'}">At or below</button>
      </div>
      <label for="alert-target">Closing price in USD</label>
      <div class="input"><span aria-hidden="true">$</span><input id="alert-target" inputmode="decimal" autocomplete="off" maxlength="20" aria-describedby="alert-guide" placeholder="Enter a price"></div>
      <div class="alert-buttons alert-steps">${[-10, -5, 5, 10]
        .map((n) => `<button type="button" data-step="${n}">${n > 0 ? '+' : ''}${n}%</button>`)
        .join('')}</div>
      <p id="alert-guide" aria-live="polite"></p>
      <div role="alert" class="alert-error"></div>
      <div class="alert-buttons alert-submit">
        <button type="button" data-center="1">All alerts</button>
        <button type="submit">${original ? 'Save and rearm' : 'Create alert'}</button>
      </div>
      ${notice()}
    </form>`,
      'alerts',
    )
    const form = $('.alert-edit'),
      input = $('#alert-target'),
      error = $('.alert-error')
    const hint = () => {
      const target = alertPrice(input.value)
      const met = target && reached({ side, target }, row.price)
      const move = target ? (target / row.price - 1) * 100 : 0
      const gap = target ? (move > 0 ? '+' : '') + move.toFixed(2) + '% from this close. ' : ''
      $('#alert-guide').textContent =
        gap + (met ? 'Already met at this close. ' : '') + 'Checks start with the next close.'
      error.textContent = ''
    }
    const offset = (n) => {
      const price = row.price * (1 + n / 100)
      return Math.max(0.0001, price).toFixed(price < 1 ? 4 : 2)
    }
    input.value = original ? String(original.target) : offset(5)
    input.oninput = hint
    hint()
    form.onclick = (e) => {
      const d = e.target.closest('button')?.dataset
      if (!d) return
      if (d.center) {
        sync()
        return center()
      }
      if (!d.side && !d.step) return
      if (d.step) input.value = offset(Number(d.step))
      side = d.side || (Number(d.step) > 0 ? 'above' : 'below')
      form
        .querySelectorAll('[data-side]')
        .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.side === side)))
      hint()
    }
    form.onsubmit = (e) => {
      e.preventDefault()
      sync()
      if (before !== JSON.stringify(rules))
        return center('Alerts changed. Check the latest list and try again.')
      const target = alertPrice(input.value),
        since = currentClose()
      if (!target) {
        error.textContent = 'Enter a positive price with up to 9 digits and 4 decimal places.'
        input.focus()
        return
      }
      if (
        !since ||
        since < row.asof ||
        (original && since < (original.hit?.date || original.since))
      ) {
        error.textContent = 'Could not verify the trading calendar. Try again later.'
        return
      }
      if (
        rules.some(
          (r, i) => i !== index && r.ticker === ticker && r.side === side && r.target === target,
        )
      ) {
        error.textContent = 'This alert already exists. Open All alerts to manage it.'
        return
      }
      persist([{ ticker, side, target, since, hit: null }, ...rules.filter((_, i) => i !== index)])
      center(ticker + ' alert saved for a future close.')
    }
    input.focus()
    input.select?.()
  }

  function check() {
    const changed = sync()
    if (!changed && !rules.length) return
    const current = currentClose()
    const hits = []
    const next = rules.map((rule) => {
      const row = quotes()[rule.ticker]
      if (rule.hit || !row) return rule
      const update = checkClose(rule, row, current, verified(row), quoteSource(row))
      if (update !== rule) hits.push(rule.ticker)
      return update
    })
    if (hits.length) {
      persist(next)
      notify(
        hits.length === 1
          ? hits[0] + ' closing price alert triggered.'
          : hits.length + ' closing price alerts triggered.',
      )
    }
    if (dlg.open && dlg.classList.contains('alerts')) {
      const list = $('.alert-list')

      if (list) {
        const content = alertRows()
        if (list.innerHTML !== content) list.innerHTML = content
      }
    }
  }
  return {
    open(ticker) {
      sync()
      return ticker ? editor(ticker) : center()
    },
    check,
  }
}
