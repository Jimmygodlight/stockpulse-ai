import { requestDownload } from './download.js'
import { change } from './market.js'
import { scenarioRange } from './forecast.js'

// Thresholds use the same units as the form. A missing value never passes
// an active filter, including when the requested threshold is zero.
const fields = {
  low: ['Min price ($)', 'Price ≥ $', 0],
  high: ['Max price ($)', 'Price ≤ $', 0],
  cap: ['Min cap ($M)', 'Cap ≥ $', 0, 'M'],
  volume: ['Min shares traded', 'Volume ≥ ', 0],
  dayMin: ['Min day move (%)', 'Day ≥ ', -100, '%'],
  dayMax: ['Max day move (%)', 'Day ≤ ', -100, '%'],
  net: ['Min est. return (%)', 'Est. ≥ ', -100, '%'],
  win: ['Min gain chance (%)', 'Gain chance ≥ ', 0, '%', 100],
}
const modes = ['All stocks', 'Gainers', 'Losers', 'Watchlist', 'Forecasts', 'Paper picks']
const sortKeys = [
  'ticker',
  'price',
  'day',
  'month',
  'cap',
  'volume',
  'net',
  'win',
  'volatility',
  'score',
]
const key = 'screens'
const maximum = 20
const presets = [
  { name: 'Large-cap gainers', mode: 'Gainers', limits: { cap: 10000 }, sort: 'day', desc: true },
  {
    name: 'Down 3% or more',
    mode: 'Losers',
    limits: { dayMax: -3 },
    sort: 'day',
    desc: false,
  },
  {
    name: 'Positive outlook',
    mode: 'Forecasts',
    limits: { net: 1, win: 55 },
    sort: 'score',
    desc: true,
  },
].map((item) => ({ ...item, term: '', sector: '' }))

export function passesLimits(s, limits, date) {
  if (!limits) return true
  const { low, high, cap, volume, dayMin, dayMax, net, win } = limits
  if (low != null && !(s.price >= low && Number.isFinite(s.price))) return false
  if (high != null && !(s.price <= high && Number.isFinite(s.price))) return false
  if (cap != null && !(Number.isFinite(s.cap) && s.cap >= cap * 1e6)) return false
  if (volume != null && !(s.asof === date && Number.isFinite(s.volume) && s.volume >= volume))
    return false
  if (dayMin != null || dayMax != null) {
    if (s.asof !== date || !Number.isFinite(s.day)) return false
    if (dayMin != null && s.day < dayMin / 100) return false
    if (dayMax != null && s.day > dayMax / 100) return false
  }
  if (net != null || win != null) {
    if (s.eligible !== true) return false
    if (net != null && (!Number.isFinite(s.net) || s.net < net / 100)) return false
    if (win != null && (!Number.isFinite(s.win) || s.win < win / 100)) return false
  }
  return true
}

export function validLimits(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  return (
    Object.entries(raw).every(
      ([name, value]) =>
        Object.hasOwn(fields, name) &&
        Number.isFinite(value) &&
        value >= fields[name][2] &&
        value <= (fields[name][4] ?? Number.MAX_SAFE_INTEGER) &&
        (name !== 'volume' || Number.isInteger(value)),
    ) && !(raw.low > raw.high || raw.dayMin > raw.dayMax)
  )
}

// Persist the rule and sort, never the underlying quotes or a stale page.
export function readScreens(raw) {
  if (!Array.isArray(raw)) return []
  const bounded = (x, len) => typeof x === 'string' && x.length <= len
  return raw
    .filter(
      (r) =>
        r &&
        bounded(r.name, 40) &&
        r.name.trim() &&
        bounded(r.term, 128) &&
        bounded(r.sector, 128) &&
        modes.includes(r.mode) &&
        sortKeys.includes(r.sort) &&
        typeof r.desc === 'boolean' &&
        validLimits(r.limits),
    )
    .slice(0, maximum)
    .map(({ name, mode, term, sector, sort, desc, limits, columnSort }) => ({
      name,
      mode,
      term,
      sector,
      sort,
      desc,
      limits: { ...limits },
      ...(columnSort === true ? { columnSort: true } : {}),
    }))
}

// RFC 4180 quoting alone does not stop a spreadsheet from running formulas.
// Treat external text as text, including after leading whitespace.
function cell(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  if (typeof value !== 'string') return ''
  const text = value.replace(/[\u0000-\u001f]+/g, ' ')
  const unsafe = /^[\s\u200b]*[=+\-@＝＋－＠]/u.test(text)
  return '"' + (unsafe ? "'" : '') + text.replaceAll('"', '""') + '"'
}
const percent = (n) => (Number.isFinite(n) ? +(n * 100).toFixed(6) : null)
export function screenCsv(rows, cutoff) {
  const headers = [
    'Ticker',
    'Company',
    'Sector',
    'Close date',
    'Close USD',
    'Day %',
    'Month %',
    'Market cap USD',
    'Cap date',
    'Volume',
    'Forecast cutoff',
    'Estimated net %',
    'Gain chance %',
    'Illustrative low %',
    'Illustrative high %',
    'Annual volatility %',
    'Rank score',
  ]
  return [
    headers.join(','),
    ...rows.map((s) => {
      const range = scenarioRange(s)
      return [
        s.ticker,
        s.name,
        s.sector,
        s.asof,
        s.price,
        percent(change(s)),
        percent(change(s, 21)),
        s.cap,
        s.cap == null ? null : (s.capAsOf ?? s.asof),
        s.volume,
        s.eligible ? cutoff : null,
        percent(s.net),
        percent(s.win),
        percent(range?.low),
        percent(range?.high),
        percent(s.volatility),
        s.score,
      ]
        .map(cell)
        .join(',')
    }),
  ].join('\r\n')
}

const icon = (id) => `<svg class="icon" aria-hidden="true"><use href="icons.svg#${id}"/></svg>`
const esc = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
function label(k, v) {
  const [, prefix, , unit = ''] = fields[k]
  return prefix + v.toLocaleString('en-US', { maximumSignificantDigits: 15 }) + unit
}
function describe(r) {
  return [r.mode, r.sector, r.term, ...Object.entries(r.limits).map(([k, v]) => label(k, v))]
    .filter(Boolean)
    .join(' · ')
}
function limitsForm(limits) {
  return `<form data-form="filters">
    <div class="limit-grid">${Object.entries(fields)
      .map(
        ([name, [title, , min, , max]]) =>
          `<label>${title}<input name="${name}" type="number" step="${name === 'volume' ? '1' : 'any'}" min="${min}" max="${max ?? Number.MAX_SAFE_INTEGER}" value="${limits[name] ?? ''}" placeholder="Any"></label>`,
      )
      .join('')}</div>
    <div class="limits-foot"><p>Each filter requires data. Day moves and volume use the latest close. Backup quotes lack volume. Forecasts cover 40 sessions.</p>
    <div><button type="button" data-tool="clear">Clear limits</button><button class="apply-screen" type="submit">Apply filters</button></div></div>
    <p role="alert"></p>
  </form>`
}

function saveForm(screen) {
  const relevance = screen.term.trim() && !screen.columnSort
  return `<form data-form="save">
    <label>Screen name<input type="text" name="title" maxlength="40" required autocomplete="off" placeholder="e.g. Large-cap tech"></label>
    <button class="apply-screen" type="submit">Save on this device</button>
    <p>${esc(describe({ ...screen, limits: screen.limits || {} }))} · Sorted by ${relevance ? 'search relevance, then ' : ''}${esc(screen.sort)} (${screen.desc ? 'descending' : 'ascending'})</p>
    <p role="alert"></p>
  </form>`
}

function library(saved) {
  const entry = (r, i, custom) => `<div class="screen-item">
    <button data-tool="${custom ? 'load' : 'preset'}" data-choice="${i}"><b>${esc(r.name)}</b><span>${esc(describe(r))}</span></button>
    ${custom ? `<button data-tool="remove" data-choice="${i}" aria-label="Delete ${esc(r.name)}">Delete</button>` : ''}
  </div>`
  return `<div class="screen-library"><h3>Saved on this device</h3>
    ${saved.map((r, i) => entry(r, i, true)).join('') || '<p>Choose filters and select Save screen to keep them here.</p>'}
    <h3>Starter screens</h3>${presets.map((r, i) => entry(r, i, false)).join('')}</div>`
}

export function mountScreens(
  root,
  { screen, rows, marketDate, cutoff, get, save, notify, onChange },
) {
  const read = () => readScreens(get(key, []))
  const limits = screen.limits || {}
  const active = Object.entries(limits)
  let saved = read()
  const toggle = (name, svg, label) =>
    `<button data-tool="${name}" aria-controls="screen-panel" aria-expanded="false">${icon(svg)}${label}</button>`
  root.innerHTML = `<div class="screen-bar">
    ${toggle('filters', 'sliders-horizontal', 'Filters' + (active.length ? ' (' + active.length + ')' : ''))}
    ${toggle('library', 'bookmark', 'Saved' + (saved.length ? ' (' + saved.length + ')' : ''))}
    ${toggle('save', 'plus', 'Save screen')}
    <span role="status">${rows.length.toLocaleString('en-US')} ${rows.length === 1 ? 'match' : 'matches'}</span>
    <button data-tool="export" ${!rows.length ? 'disabled' : ''} title="Download all matching stocks in the current order">${icon('download')}Export CSV</button>
  </div>
  ${
    active.length
      ? `<div class="screen-chips">${active.map(([k, v]) => `<button data-tool="drop" data-limit="${k}" aria-label="Remove ${label(k, v)}">${label(k, v)}${icon('x')}</button>`).join('')}
  <button data-tool="clear">Clear limits</button></div>`
      : ''
  }
  <div id="screen-panel" hidden></div>`
  const panel = root.querySelector('#screen-panel')
  const control = (id) => root.querySelector(`[data-tool="${id}"]`)
  function refreshLibrary(entries) {
    saved = entries
    control('library').innerHTML =
      icon('bookmark') + 'Saved' + (saved.length ? ' (' + saved.length + ')' : '')
  }
  let open
  function show(name) {
    const previous = open
    open = name
    if (previous) control(previous).setAttribute('aria-expanded', 'false')
    panel.hidden = !open
    panel.innerHTML = ''
    control('save').disabled = false
    control('export').disabled = !rows.length
    if (!open) {
      if (previous) control(previous).focus()
      return
    }
    control(open).setAttribute('aria-expanded', 'true')
    if (open === 'filters') panel.innerHTML = limitsForm(limits)
    if (open === 'save') panel.innerHTML = saveForm(screen)
    if (open === 'library') {
      refreshLibrary(read())
      panel.innerHTML = library(saved)
    }
    panel.querySelector('input,button')?.focus()
  }
  function apply(next) {
    onChange({ ...next, page: 1 })
    document.querySelector('#screen-tools [data-tool="filters"]')?.focus({ preventScroll: true })
  }
  function persist(entries, message) {
    save(key, entries)
    const updated = read()
    if (JSON.stringify(updated) !== JSON.stringify(entries)) {
      notify('Could not save changes. Check storage permissions for this browser.')
      return
    }
    refreshLibrary(updated)
    notify(message)
    show()
  }
  // A partially edited form is not the filter set returned by the table.
  // Only export or save after the user applies or dismisses these edits.
  root.oninput = () => {
    if (open !== 'filters') return
    control('save').disabled = true
    control('export').disabled = true
  }
  root.onkeydown = (e) => {
    if (open && e.key === 'Escape') {
      e.preventDefault()
      show()
    }
  }
  root.onclick = (e) => {
    const b = e.target.closest('button[data-tool]')
    if (!b || b.disabled) return
    const { tool, limit, choice } = b.dataset
    if (['filters', 'save', 'library'].includes(tool)) show(open === tool ? '' : tool)
    if (tool === 'export' && rows.length) {
      const requested = requestDownload(
        'stockpulse-screen-' + marketDate + '.csv',
        '\uFEFF' + screenCsv(rows, cutoff),
        'text/csv;charset=utf-8',
      )
      if (!requested)
        notify('Could not export this screen. Check your browser’s download settings.')
    }
    if (tool === 'clear') apply({ ...screen, limits: {} })
    if (tool === 'drop') {
      const next = { ...limits }
      delete next[limit]
      apply({ ...screen, limits: next })
    }
    if (
      ['load', 'remove', 'delete'].includes(tool) &&
      JSON.stringify(read()) !== JSON.stringify(saved)
    ) {
      show('library')
      notify('Saved screens changed. Please check the list again.')
      return
    }
    if (tool === 'preset' || tool === 'load') {
      const item = (tool === 'preset' ? presets : saved)[+choice]
      if (!item) return
      const { name, ...next } = item
      apply(next)
      notify(name + ' applied')
    }
    if (tool === 'remove') {
      b.dataset.tool = 'delete'
      b.textContent = 'Confirm delete'
      b.setAttribute('aria-label', 'Confirm delete ' + saved[+choice].name)
    }
    if (tool === 'delete') {
      persist(
        saved.filter((_, i) => i !== +choice),
        'Screen deleted',
      )
    }
  }
  root.onsubmit = (e) => {
    e.preventDefault()
    const form = e.target
    const error = (msg) => {
      form.querySelector('[role="alert"]').textContent = msg
    }
    const input = new FormData(form)
    if (form.dataset.form === 'filters') {
      const limits = Object.fromEntries(
        [...input].filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]),
      )
      if (!validLimits(limits))
        return error('Check your limits. Minimums must be less than or equal to maximums.')
      apply({ ...screen, limits })
    } else if (form.dataset.form === 'save') {
      const name = input.get('title').trim()
      if (!name) return error('Enter a name for this screen.')
      const list = read()
      if (list.length >= maximum)
        return error('Delete one of your 20 screens before saving another.')
      if (list.some((s) => s.name.toLowerCase() === name.toLowerCase()))
        return error('That name is already in use. Choose another name.')
      const [item] = readScreens([{ ...screen, name, limits }])
      if (!item) return error('Shorten your search to 128 characters or fewer.')
      persist([item, ...list], 'Screen saved on this device')
    }
  }
}
