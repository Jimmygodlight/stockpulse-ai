import { change } from './market.js'
import { dateLabel, dollars } from './charts.js'

const spans = { '1D': 1, '1W': 5, '1M': 21 }
const fullColor = { '1D': 3, '1W': 6, '1M': 12 }
const capFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
const esc = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
let period = '1D'
let sector = ''

// Keep share classes as separate US listings. Every tile needs a cap, a
// verified close, and (for multi-session views) the same measurement window.
export function heatRows(stocks, asof, range, filter = '') {
  if (!Object.hasOwn(spans, range)) return []
  const n = spans[range]
  const rows = []
  const starts = new Map()
  for (const s of stocks) {
    if (
      s.ticker === 'SPY' ||
      !/^[A-Z][A-Z0-9-]{0,10}$/.test(s.ticker) ||
      !Number.isFinite(s.cap) ||
      s.cap <= 0 ||
      s.asof !== asof ||
      (filter && s.sector !== filter) ||
      !Number.isFinite(s.prices.at(-1)) ||
      !(s.prices.at(-1) > 0)
    )
      continue
    const start = n > 1 ? s.dates?.at(-n - 1) : ''
    if (
      n > 1 &&
      (!start ||
        s.dates.at(-1) !== asof ||
        s.dates.length !== s.prices.length ||
        !s.prices.slice(-n - 1).every((p) => Number.isFinite(p) && p > 0))
    )
      continue
    const move = change(s, n)
    if (!Number.isFinite(move)) continue
    rows.push({
      ticker: s.ticker,
      name: s.name,
      cap: s.cap,
      capAsOf: s.capAsOf,
      price: s.prices.at(-1),
      move,
      start,
    })
    starts.set(start, (starts.get(start) || 0) + 1)
  }
  const date = [...starts].sort((a, b) => b[1] - a[1])[0]?.[0]
  return rows
    .filter((r) => r.start === date)
    .sort((a, b) => b.cap - a.cap || a.ticker.localeCompare(b.ticker))
}

// Split for roughly 1.45:1 labels at the nearest half-weight boundary. Every leaf
// gets an area proportional to cap, without enlarging small holdings.
function layout(rows, left, top, width, height) {
  if (rows.length === 1) return [{ ...rows[0], left, top, width, height }]
  const total = rows.reduce((sum, r) => sum + r.cap, 0)
  let cut = 1,
    first = rows[0].cap
  while (
    cut < rows.length - 1 &&
    Math.abs(total / 2 - first - rows[cut].cap) < Math.abs(total / 2 - first)
  ) {
    first += rows[cut++].cap
  }
  const wide = width >= height * 1.45
  const w = wide ? (width * first) / total : width,
    h = wide ? height : (height * first) / total
  return layout(rows.slice(0, cut), left, top, w, h).concat(
    layout(
      rows.slice(cut),
      left + (wide ? w : 0),
      top + (wide ? 0 : h),
      wide ? width - w : width,
      wide ? height : height - h,
    ),
  )
}

export function heatTiles(rows, width, height) {
  if (!(width > 0 && height > 0)) return []
  // Test actual tile dimensions instead of relying on viewport breakpoints.
  // Fewer names fit when a sector has one dominant listing.
  for (let count = Math.min(24, rows.length); count > 0; count--) {
    const tiles = layout(rows.slice(0, count), 0, 0, width, height)
    if (
      count === 1 ||
      tiles.every(
        (t) =>
          t.width >= Math.max(57, t.ticker.length * 9 + 6, percent(t.move).length * 7.4 + 5) &&
          t.height >= 36,
      )
    )
      return tiles
  }
  return []
}

function percent(value) {
  const pct = value * 100
  if (pct !== 0 && Math.abs(pct) < 0.01) return pct > 0 ? '+<0.01%' : '−<0.01%'
  return (pct > 0 ? '+' : '') + pct.toFixed(2) + '%'
}
function tile(t, i) {
  const gain = percent(t.move)
  const intensity = t.move ? 22 + Math.min(1, (Math.abs(t.move) * 100) / fullColor[period]) * 78 : 0
  const label =
    t.ticker +
    ' · ' +
    t.name +
    ' · ' +
    dollars(t.price) +
    ' · ' +
    gain +
    ' · $' +
    capFormat.format(t.cap) +
    ' market cap'
  const roomy = t.width >= 98 && t.height >= 78
  const size = Math.min(
    roomy ? 18 : t.height < 40 ? 13 : 14,
    (t.width - 8) / Math.max(t.ticker.length * 0.73, gain.length * 0.59),
  )
  return `<button data-stock="${t.ticker}" data-tile="${i}" aria-label="${esc(label)}"
     style="left:${t.left}px;top:${t.top}px;width:${t.width}px;height:${t.height}px;--label:${size}px;--ramp:var(--tile-${t.move > 0 ? 'gain' : 'loss'});--level:${intensity}%">
     <b>${t.ticker}</b>${roomy ? '<small>' + dollars(t.price) + '</small>' : ''}<span>${esc(gain)}</span></button>`
}

// Cap order is not visual order. Step one pixel past the midpoint of a
// shared edge, so a key follows the visible geometry on any screen size.
function nextTile(tiles, index, key) {
  if (key === 'Home') return 0
  if (key === 'End') return tiles.length - 1
  const { left, top, width, height } = tiles[index]
  let x = left + width / 2,
    y = top + height / 2
  if (key === 'ArrowLeft') x = left - 1
  else if (key === 'ArrowRight') x = left + width + 1
  else if (key === 'ArrowUp') y = top - 1
  else if (key === 'ArrowDown') y = top + height + 1
  else return null
  return tiles.findIndex(
    (t) => x >= t.left && x < t.left + t.width && y >= t.top && y < t.top + t.height,
  )
}

export function mountHeatmap(root, stocks, asof) {
  const sectors = [...new Set(stocks.filter((s) => s.cap && s.sector).map((s) => s.sector))].sort()
  if (!sectors.includes(sector)) sector = ''
  root.innerHTML = `<section class="market-map" aria-label="Market capitalization heatmap">
    <div class="map-top"><h2>Market map</h2>
      <label class="select"><select aria-label="Map sector"><option value="">All sectors</option>
        ${sectors.map((s, i) => `<option value="${i}" ${sector === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
        <svg class="icon" aria-hidden="true"><use href="icons.svg#chevron-down"/></svg></label>
      <div class="switch" role="group" aria-label="Map period">${Object.keys(spans)
        .map((k) => `<button data-heat-period="${k}" aria-pressed="${period === k}">${k}</button>`)
        .join('')}</div>
    </div>
    <div class="map-info"><span></span><time datetime="${asof}">${dateLabel(asof)} close</time></div>
    <div class="map-cells" role="group" aria-label="Stocks by market cap. Use arrow keys to move between tiles."></div><div class="map-scale"></div></section>`
  const grid = root.querySelector('.map-cells')
  const info = root.querySelector('.map-info span')
  const key = root.querySelector('.map-scale')
  let rows, tiles, summary
  function draw() {
    if (!grid.clientWidth || !grid.clientHeight) return
    tiles = heatTiles(rows, grid.clientWidth, grid.clientHeight)
    summary = tiles.length
      ? 'Top ' + tiles.length + ' of ' + rows.length.toLocaleString('en-US') + ' eligible listings'
      : 'No eligible listings'
    info.textContent = summary
    const focused =
      document.activeElement && grid.contains(document.activeElement)
        ? document.activeElement.dataset.stock
        : ''
    grid.innerHTML = tiles.length
      ? tiles.map(tile).join('')
      : '<p class="empty">No current closes with market cap and enough price history. Try another period or sector.</p>'
    if (focused) {
      const cells = [...grid.querySelectorAll('button')]
      const selected = cells.find((b) => b.dataset.stock === focused) ?? cells.at(-1)
      selected?.focus({ preventScroll: true })
    }
    const capDate = tiles
      .map((t) => t.capAsOf)
      .filter(Boolean)
      .sort()[0]
    const scale = fullColor[period]
    key.innerHTML = `<span>Size by market cap${capDate && capDate < asof ? ' · ' + dateLabel(capDate, false) : ''}</span>
      <span aria-label="${period} price change, color saturates at plus or minus ${scale} percent">−${scale}%<i></i>+${scale}%</span>`
  }
  function render() {
    rows = heatRows(stocks, asof, period, sector)
    draw()
  }
  function inspect(e) {
    const button = e.target.closest('button[data-tile]')
    const t = button && tiles[button.dataset.tile]
    if (t)
      info.textContent =
        t.ticker +
        ' · ' +
        dollars(t.price) +
        ' · ' +
        percent(t.move) +
        ' · $' +
        capFormat.format(t.cap) +
        ' · ' +
        t.name
  }
  const reset = () => {
    info.textContent = summary
  }
  grid.onpointerover = inspect
  grid.onpointerleave = reset
  grid.onkeydown = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const index = Number(e.target.closest('button[data-tile]')?.dataset.tile)
    if (!tiles?.[index]) return
    const next = nextTile(tiles, index, e.key)
    if (next === null) return
    e.preventDefault()
    if (next >= 0) grid.querySelectorAll('button')[next]?.focus({ preventScroll: true })
  }
  grid.addEventListener?.('focusin', inspect)
  grid.addEventListener?.('focusout', reset)
  root.querySelector('.map-top select').onchange = (e) => {
    sector = e.target.value === '' ? '' : sectors[Number(e.target.value)]
    render()
  }
  const buttons = root.querySelectorAll('[data-heat-period]')
  buttons.forEach((button) => {
    button.onclick = () => {
      period = button.dataset.heatPeriod
      buttons.forEach((b) => b.setAttribute('aria-pressed', String(b === button)))
      render()
    }
  })
  render()
  const observer = new ResizeObserver(draw)
  observer.observe(grid)
  return () => observer.unobserve(grid)
}
