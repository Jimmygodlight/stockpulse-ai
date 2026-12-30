// Daily charts use closing prices. Intraday charts use minute timestamps. Leave genuine gaps in the paths.
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
// Session labels are exchange calendar dates, independent of the viewer's time zone.
const barTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: 'numeric',
  minute: '2-digit',
})
const barDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
const sessionDate = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})
const small = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
})
// A quote can move by less than one cent even above $1. Keep the additional
// precision on its tag and crosshair, with portfolio balances in cents.
const quote = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
})
export const dollars = (n) => (Number.isFinite(n) ? (Math.abs(n) < 1 ? small : usd).format(n) : '—')
export function dateLabel(day, withYear = true) {
  const format = { month: 'short', day: 'numeric', timeZone: 'UTC' }
  if (withYear) format.year = 'numeric'
  return new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', format)
}
// Anchor the range to the selected stock. A lagging benchmark shortens the
// comparison rather than shifting its closes forward to match by array index.
export function compareSeries(stock, benchmark, sessions) {
  if (
    !Number.isInteger(sessions) ||
    sessions < 1 ||
    stock.prices.length <= sessions ||
    stock.prices.length !== stock.dates.length ||
    benchmark.prices.length !== benchmark.dates.length
  )
    return null
  const dates = stock.dates.slice(-sessions - 1)
  const prices = stock.prices.slice(-sessions - 1)
  const byDate = new Map(benchmark.dates.map((day, i) => [day, benchmark.prices[i]]))
  const reference = dates.map((day) => byDate.get(day))
  const valid = (v) => Number.isFinite(v) && v > 0
  const shared = (price, i) => valid(price) && valid(reference[i])
  const first = prices.findIndex(shared)
  const last = prices.findLastIndex(shared)
  if (last <= first) return null
  const returns = (values) =>
    values
      .slice(first, last + 1)
      .map((v) => (valid(v) ? ((v - values[first]) / values[first]) * 100 : null))
  return {
    dates: dates.slice(first, last + 1),
    stock: returns(prices),
    benchmark: returns(reference),
  }
}

function percentage(v) {
  if (!Number.isFinite(v)) return '—'
  const digits = v && Math.abs(v) < 0.005 ? 4 : 2
  return (v > 0 ? '+' : '') + v.toFixed(digits) + '%'
}
const round = (n) => +n.toFixed(2)
function paths(data, x, y) {
  const chunks = []
  data.forEach((v, i) => {
    if (!Number.isFinite(v)) return
    if (!Number.isFinite(data[i - 1])) chunks.push({ a: x(i), start: i, line: '' })
    const chunk = chunks.at(-1)
    chunk.b = x(i)
    chunk.line += (chunk.line ? 'L' : 'M') + chunk.b + ' ' + y(v)
  })
  return chunks
}
export function spark(values, sessions = 21, reference = false) {
  const data = values.slice(-sessions - 1),
    valid = data.filter(Number.isFinite)
  if (data.length <= sessions || !Number.isFinite(data[0]) || !Number.isFinite(data.at(-1)))
    return ''
  const min = Math.min(...valid),
    span = Math.max(...valid) - min
  const trace = paths(
    data,
    (i) => round((92 * i) / (data.length - 1) + 1),
    (v) => (span ? round(29 - ((v - min) / span) * 25) : 16),
  )
  return (
    '<svg aria-hidden="true" viewBox="0 0 94 34" class="spark ' +
    (reference || data.at(-1) === data[0] ? 'reference' : data.at(-1) > data[0] ? 'up' : 'down') +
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
    if (model && (model.width !== target.clientWidth || model.height !== target.clientHeight))
      draw(target, model)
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
export function chart(el, dates, series, { percent = false, minutes = false } = {}) {
  clearCharts()
  if (!el || !dates.length) return
  const model = { dates, series, percent, minutes, id: 'chart' + ++sequence }
  charts.set(el, model)
  observer.observe(el)
  draw(el, model)
}
function draw(el, m) {
  const { dates, series, id, percent } = m
  const width = (m.width = el.clientWidth),
    height = (m.height = el.clientHeight)
  if (!width || !height) return
  const values = series.flatMap((s) => s.values).filter(Number.isFinite)
  if (!values.length) {
    el.textContent = 'No prices in this period.'
    return
  }
  const min = Math.min(...values),
    max = Math.max(...values)
  const main = series[0],
    end = main.values.at(-1),
    color = main.color
  // Overlays share the price scale and leave the main quote's tag intact.
  // Two independent performance lines or comparisons do not share a tag.
  const showTag = series.length === 1 || series.slice(1).every((s) => s.study)
  const tag = !showTag || !Number.isFinite(end) ? '' : percent ? percentage(end) : quote.format(end)
  const compact = width < 480,
    gutter = compact && !percent ? 63 : 79,
    w = width - Math.max(!percent && max >= 10000 ? 90 : gutter, tag.length * 8 + 15),
    h = height - 34
  // A nearly flat moving average can differ from the quote only by binary
  // rounding. Never stretch that noise to the full height of the chart.
  const span = Math.max(max - min || Math.abs(max) * 0.01 || 1, Math.abs(max) * 1e-9, 0.000004)
  const rough = span / 4,
    power = 10 ** Math.floor(Math.log10(rough))
  const step = power * [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => power * s >= rough)
  const lo = min - span * 0.1,
    hi = max + span * 0.1
  // At the first minute of a session, anchor the only sample to the price tag.
  // Its marker, date and inspection crosshair must all share one x coordinate.
  const x = (i) => (dates.length === 1 ? w : round(3 + ((w - 4) * i) / (dates.length - 1)))
  const y = (v) => round(4 + ((h - 6) * (hi - v)) / (hi - lo))
  const axis = new Intl.NumberFormat('en-US', {
    signDisplay: percent ? 'exceptZero' : 'auto',
    maximumFractionDigits: Math.min(6, Math.max(1, 1 - Math.floor(Math.log10(step)))),
  })
  const labelY = Number.isFinite(end) ? y(end) : -100
  let grid = '',
    art = ''
  // Step is at least a quarter of the span. Bound the loop even if two
  // study values differ by just one unit of floating point precision.
  const firstTick = Math.ceil(lo / step)
  for (let i = 0; i < 8 && firstTick + i <= Math.floor(hi / step); i++) {
    const tick = firstTick + i
    const v = tick * step
    const stroke = percent && tick === 0 ? 'stroke="var(--muted)" opacity=".65"' : 'class="grid"'
    grid += '<path ' + stroke + ' d="M3 ' + y(v) + 'H' + w + '"/>'
    if (!showTag || Math.abs(y(v) - labelY) > 20)
      grid +=
        '<text x="' +
        (w + 14) +
        '" y="' +
        (y(v) + 4) +
        '">' +
        axis.format(v) +
        (percent ? '%' : '') +
        '</text>'
  }
  const n = Math.min(
    dates.length,
    compact ? Math.min(4, Math.max(2, Math.floor(w / 63))) : Math.max(4, Math.floor(w / 95)),
  )
  for (let i = 0; i < n; i++) {
    const j = Math.round(((dates.length - 1) * i) / (n - 1 || 1))
    const date = new Date(m.minutes ? dates[j] : dates[j] + 'T00:00:00Z')
    const opts =
      dates.length > 128 ? { month: 'short', year: '2-digit' } : { month: 'short', day: 'numeric' }
    const label = m.minutes
      ? barTime.format(date)
      : date.toLocaleDateString('en-US', { timeZone: 'UTC', ...opts })
    grid +=
      '<text class="date-tick" text-anchor="' +
      (i === n - 1 ? 'end' : i === 0 ? 'start' : 'middle') +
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
      if (c.a === c.b) {
        if (s === main && showTag && dates.length === 1) continue
        art +=
          '<circle fill="' +
          s.color +
          '" cx="' +
          c.a +
          '" cy="' +
          y(s.values[c.start]) +
          '" r="3"/>'
        continue
      }
      if (s === main && !percent)
        art +=
          '<path fill="url(#' + id + ')" d="' + c.line + 'L' + c.b + ' ' + h + 'H' + c.a + 'Z"/>'
      const type = s.study === 'average' ? ' average' : s.study === 'band' ? ' band' : ''
      art += '<path stroke="' + s.color + '" class="trace' + type + '" d="' + c.line + '"/>'
    }
  }
  if (showTag && labelY > 0) {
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
      tag +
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
    '</g><g class="cursor"></g></svg>' +
    '<div class="inspection" role="status" aria-atomic="true" hidden>' +
    '<time class="axis-day"></time><div class="tip"></div></div>'
  const inspection = el.querySelector('.inspection')
  const day = el.querySelector('.axis-day')
  const tip = el.querySelector('.tip'),
    cursor = el.querySelector('.cursor')
  const labels = Array.from(el.querySelectorAll('.date-tick'), (node) => {
    const { x, width } = node.getBBox()
    return { node, start: x, end: x + width }
  })
  // The first and last labels are edge aligned. On compact charts this
  // leaves less space for intermediate dates, particularly for minute bars.
  const ticks = []
  for (const label of labels) {
    const overlaps =
      (ticks.length && label.start < ticks.at(-1).end + 6) ||
      (label !== labels.at(-1) && label.end + 6 > labels.at(-1).start)
    label.node.style.visibility = overlaps ? 'hidden' : ''
    if (!overlaps) ticks.push(label)
  }
  let idx = dates.length - 1
  function hide() {
    m.selected = undefined
    inspection.hidden = true
    cursor.replaceChildren()
    for (const { node } of ticks) node.style.visibility = ''
  }
  function point(i, redraw = false) {
    const next = Math.max(0, Math.min(i, dates.length - 1))
    if (!redraw && next === idx && !inspection.hidden) return
    idx = next
    m.selected = idx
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
    day.dateTime = m.minutes ? new Date(dates[idx]).toISOString() : dates[idx]
    day.textContent = m.minutes
      ? barDate.format(new Date(dates[idx])) + ' ET'
      : sessionDate.format(new Date(dates[idx] + 'T00:00:00Z'))
    tip.textContent = ''
    for (const s of series) {
      const row = document.createElement('strong')
      row.style.color = s.color
      const value = s.values[idx]
      const price = s === main && showTag && Number.isFinite(value)
      const label = percent ? percentage(value) : price ? '$' + quote.format(value) : dollars(value)
      row.textContent = s.name + '   ' + label
      tip.append(row)
    }
    inspection.hidden = false
    // Keep the crosshair on the sample when the label reaches either edge.
    const dateWidth = day.offsetWidth
    const start = Math.max(0, Math.min(left - dateWidth / 2, width - dateWidth))
    day.style.left = start + 'px'
    for (const tick of ticks) {
      const overlap = tick.end > start - 6 && tick.start < start + dateWidth + 6
      tick.node.style.visibility = overlap ? 'hidden' : ''
    }
    const boxWidth = tip.offsetWidth,
      boxHeight = tip.offsetHeight
    const beside = left + boxWidth + 14 <= width ? left + 14 : left - boxWidth - 14
    const value = series.find((s) => Number.isFinite(s.values[idx]))?.values[idx]
    const anchor = Number.isFinite(value) ? y(value) : h / 2
    // On narrow screens there may be no room on either side of the marker.
    const top = beside < 0 ? (anchor < h / 2 ? h - boxHeight : 0) : anchor - boxHeight / 2
    tip.style.left = Math.max(0, beside) + 'px'
    tip.style.top = Math.max(0, Math.min(top, h - boxHeight)) + 'px'
  }
  function inspect(e) {
    if (e.isPrimary === false) return
    const bounds = el.getBoundingClientRect()
    if (!bounds.width || !Number.isFinite(e.clientX)) return
    const offset = (e.clientX - bounds.left) * (width / bounds.width)
    point(Math.round(((offset - 3) / Math.max(1, w - 4)) * (dates.length - 1)))
  }
  el.onpointerenter = el.onpointermove = inspect
  el.onpointerdown = (e) => {
    if (e.pointerType === 'touch') el.focus({ preventScroll: true })
    inspect(e)
  }
  // Touch browsers fire pointerleave just after a tap. Leave the selection
  // readable until another tap, focus change or a vertical scroll gesture.
  el.onpointerleave = (e) => {
    if (e.pointerType !== 'touch') hide()
  }
  el.onpointercancel = el.onblur = hide
  el.onfocus = () => {
    if (inspection.hidden && el.matches?.(':focus-visible')) point(idx)
  }
  el.onkeydown = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'Escape' && !inspection.hidden) {
      e.preventDefault()
      hide()
    }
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
  if (m.selected !== undefined) point(m.selected, true)
}
