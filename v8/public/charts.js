// All observations are end-of-day samples. Leave genuine gaps in the paths.
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const small = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
})
export const dollars = (n) => (Number.isFinite(n) ? (Math.abs(n) < 1 ? small : usd).format(n) : '—')
export function dateLabel(day, withYear = true) {
  const format = { month: 'short', day: 'numeric', timeZone: 'UTC' }
  if (withYear) format.year = 'numeric'
  return new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', format)
}
const round = (n) => +n.toFixed(2)
function paths(data, x, y) {
  const chunks = []
  data.forEach((v, i) => {
    if (!Number.isFinite(v)) return
    if (!Number.isFinite(data[i - 1])) chunks.push({ a: x(i), line: '' })
    const chunk = chunks.at(-1)
    chunk.b = x(i)
    chunk.line += (chunk.line ? 'L' : 'M') + chunk.b + ' ' + y(v)
  })
  return chunks
}
export function spark(values) {
  const data = values.slice(-22),
    valid = data.filter(Number.isFinite)
  if (valid.length < 2) return ''
  const min = Math.min(...valid),
    span = Math.max(...valid) - min
  const trace = paths(
    data,
    (i) => round((92 * i) / (data.length - 1) + 1),
    (v) => (span ? round(29 - ((v - min) / span) * 25) : 16),
  )
  return (
    '<svg aria-hidden="true" viewBox="0 0 94 34" class="spark ' +
    (valid.at(-1) >= valid[0] ? 'up' : 'down') +
    '"><path d="' +
    trace.map((c) => c.line).join('') +
    '"/></svg>'
  )
}
let sequence = 0
const charts = new Map()
const observer = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    const model = charts.get(target)
    if (model && model.width !== target.clientWidth) draw(target, model)
  }
})
export function clearCharts() {
  charts.forEach((_, el) => {
    if (!el.isConnected) {
      observer.unobserve(el)
      charts.delete(el)
    }
  })
}
export function chart(el, dates, series) {
  clearCharts()
  if (!el || !dates.length) return
  const model = { dates, series, id: 'chart' + ++sequence }
  charts.set(el, model)
  observer.observe(el)
  draw(el, model)
}
function draw(el, m) {
  const { dates, series, id } = m
  const width = (m.width = el.clientWidth),
    height = el.clientHeight
  if (!width || !height) return
  const values = series.flatMap((s) => s.values).filter(Number.isFinite)
  if (!values.length) {
    el.textContent = 'No prices in this period.'
    return
  }
  const compact = width < 480,
    w = width - (compact ? 63 : 79),
    h = height - 34
  const min = Math.min(...values),
    max = Math.max(...values)
  const span = max - min || Math.abs(max) * 0.01 || 1
  const rough = span / 4,
    power = 10 ** Math.floor(Math.log10(rough))
  const step = power * [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => power * s >= rough)
  const lo = min - span * 0.1,
    hi = max + span * 0.1
  const x = (i) => round(3 + ((w - 4) * i) / Math.max(1, dates.length - 1))
  const y = (v) => round(4 + ((h - 6) * (hi - v)) / (hi - lo))
  const price = (v) => v.toLocaleString('en-US', { maximumFractionDigits: step < 1 ? 2 : 1 })
  const main = series[0],
    end = main.values.at(-1),
    color = main.color
  const labelY = Number.isFinite(end) ? y(end) : -100
  let grid = '',
    art = ''
  for (let v = Math.ceil(lo / step) * step; v <= hi + 0.000001; v += step) {
    grid += '<path class="grid" d="M3 ' + y(v) + 'H' + w + '"/>'
    if (series.length > 1 || Math.abs(y(v) - labelY) > 20)
      grid += '<text x="' + (w + 14) + '" y="' + (y(v) + 4) + '">' + price(v) + '</text>'
  }
  const n = Math.min(
    dates.length,
    compact ? Math.min(4, Math.max(2, Math.floor(w / 63))) : Math.max(4, Math.floor(w / 95)),
  )
  for (let i = 0; i < n; i++) {
    const j = Math.round(((dates.length - 1) * i) / (n - 1 || 1))
    const date = new Date(dates[j] + 'T00:00:00Z')
    const opts =
      dates.length > 128 ? { month: 'short', year: '2-digit' } : { month: 'short', day: 'numeric' }
    const label = date.toLocaleDateString('en-US', { timeZone: 'UTC', ...opts })
    grid +=
      '<text text-anchor="' +
      (i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle') +
      '" x="' +
      x(j) +
      '" y="' +
      (height - 5) +
      '">' +
      label +
      '</text>'
  }
  for (const s of series) {
    const segments = paths(s.values, x, y)
    for (const c of segments) {
      if (s === main)
        art +=
          '<path fill="url(#' + id + ')" d="' + c.line + 'L' + c.b + ' ' + h + 'H' + c.a + 'Z"/>'
      art += '<path stroke="' + s.color + '" class="trace" d="' + c.line + '"/>'
    }
  }
  if (series.length === 1 && labelY > 0) {
    art +=
      '<g fill="' +
      color +
      '"><path d="M3 ' +
      labelY +
      ' H' +
      (w + 5) +
      '" stroke="' +
      color +
      '" stroke-dasharray="3 4" opacity=".55"/><circle cx="' +
      w +
      '" cy="' +
      labelY +
      '" r="8" opacity=".19"/><circle cx="' +
      w +
      '" cy="' +
      labelY +
      '" r="3.8"/><rect rx="4" x="' +
      (w + 7) +
      '" y="' +
      (labelY - 11) +
      '" width="' +
      (width - w - 8) +
      '" height="22"/><text class="tag" text-anchor="middle" x="' +
      (w + (width - w + 6) / 2) +
      '" y="' +
      (labelY + 4) +
      '">' +
      (end < 1 ? end.toFixed(4) : end.toFixed(2)) +
      '</text></g>'
  }
  el.innerHTML =
    '<svg class="plot" aria-hidden="true" width="' +
    width +
    '" height="' +
    height +
    '"><defs><linearGradient x1="0" x2="0" y1="0" y2="1" id="' +
    id +
    '"><stop offset="0%" stop-color="' +
    color +
    '" stop-opacity=".27"/><stop offset="100%" stop-color="' +
    color +
    '" stop-opacity="0"/></linearGradient></defs>' +
    grid +
    '<g>' +
    art +
    '</g><g class="cursor"></g></svg><div class="tip" hidden></div>'
  const tip = el.querySelector('.tip'),
    cursor = el.querySelector('.cursor')
  let idx = dates.length - 1
  function hide() {
    tip.hidden = true
    cursor.replaceChildren()
  }
  function point(i) {
    idx = Math.max(0, Math.min(i, dates.length - 1))
    const left = x(idx)
    cursor.innerHTML =
      '<path stroke="var(--muted)" stroke-dasharray="4 4" d="M' +
      left +
      ' 4V' +
      h +
      '"/>' +
      series
        .map((s) =>
          Number.isFinite(s.values[idx])
            ? '<circle fill="' +
              s.color +
              '" stroke="var(--panel)" stroke-width="2" cx="' +
              left +
              '" cy="' +
              y(s.values[idx]) +
              '" r="5"/>'
            : '',
        )
        .join('')
    tip.textContent = dateLabel(dates[idx])
    for (const s of series) {
      const row = document.createElement('strong')
      row.style.color = s.color
      row.textContent = s.name + '   ' + dollars(s.values[idx])
      tip.append(row)
    }
    tip.hidden = false
    tip.style.left =
      Math.max(1, left + tip.offsetWidth + 16 < width ? left + 14 : left - tip.offsetWidth - 14) +
      'px'
  }
  el.onpointermove = (e) =>
    point(
      Math.round(
        ((e.clientX - el.getBoundingClientRect().left - 3) / (w - 4)) * (dates.length - 1),
      ),
    )
  el.onpointerdown = el.onpointermove
  el.onpointerleave = el.onblur = hide
  el.onkeydown = (e) => {
    if (e.key === 'Escape') hide()
    if (['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) {
      e.preventDefault()
      point(
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? dates.length - 1
            : idx + (e.key === 'ArrowRight' ? 1 : -1),
      )
    }
  }
}
