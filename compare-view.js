import { chart, clearCharts, dateLabel, dollars } from './charts.js'

const colors = ['var(--purple)', 'var(--sma20)', 'var(--sma50)', 'var(--green)', 'var(--bb20)']
const escape = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

function change(value, unit = '%') {
  if (!Number.isFinite(value)) return '—'
  const points = value * 100
  const digits = points && Math.abs(points) < 0.005 ? 4 : 2
  return (points > 0 ? '+' : '') + points.toFixed(digits) + unit
}
const tone = (value) => (value > 0 ? 'up' : value < 0 ? 'down' : '')
const marker = (color) =>
  `<i aria-hidden="true" class="cmp-marker" style="--cmp-ink:${color}"></i>`

function legend(rows) {
  return `<ul class="cmp-legend" aria-label="Period returns">${rows
    .map(
      (row) =>
        `<li${row.ticker.length > 5 ? ' class="cmp-wide"' : ''}>${marker(row.color)}
          <span>${escape(row.ticker)}</span><b>${change(row.change)}</b></li>`,
    )
    .join('')}</ul>`
}

function metrics(row) {
  const link = `<a href="#stock/${encodeURIComponent(row.ticker)}">${escape(row.ticker)}</a>`
  const heading = `<th scope="row"><div class="cmp-stock">${marker(row.values.length ? row.color : 'transparent')}
    <div>${link}<small>${escape(row.name)}</small></div></div></th>`
  if (!row.values.length)
    return `<tr>${heading}<td class="cmp-incomplete" colspan="4">Missing daily closes for this period</td></tr>`
  return `<tr>${heading}
    <td><span aria-hidden="true">Close</span>${dollars(row.close)}</td>
    <td class="${tone(row.change)}"><span aria-hidden="true">Return</span>${change(row.change)}</td>
    <td><span aria-hidden="true">Gap vs. SPY</span>${
      row.ticker === 'SPY'
        ? 'Benchmark'
        : `<b class="cmp-gap ${tone(row.gap)}">${change(row.gap, ' pp')}</b>`
    }</td>
    <td><span aria-hidden="true">Drawdown</span>${change(row.drawdown)}</td></tr>`
}

// Pin colors to the selection order even when some stocks lack a full history.
export function comparisonView(result, stocks, period) {
  const { dates, benchmark } = result
  const rows = result.rows.map((row, i) => ({
    ...row,
    name: stocks.find((s) => s.ticker === row.ticker)?.name,
    color: colors[i],
  }))
  const available = rows.filter((row) => row.values.length)
  const missing = rows.filter((row) => !row.values.length).map((row) => escape(row.ticker))
  const range = benchmark ? `${dateLabel(dates[0])} – ${dateLabel(dates.at(-1))}` : ''
  const title = `<div class="cmp-title"><h2>${escape(period)} returns</h2><span>${range}</span></div>`
  const incomplete = `Missing daily closes for ${missing.join(', ')}. Only stocks with a close on every SPY date appear on the chart.`
  if (!benchmark || !available.length) {
    let reason = 'SPY is missing closing prices for this period, so there is no common date range.'
    if (benchmark)
      reason = missing.length
        ? `${incomplete} Try ${period === '1D' ? '' : 'a shorter period or '}another stock.`
        : 'Add a stock to compare its returns with SPY.'
    return {
      html: `<section class="card cmp-results">${title}
        <p class="cmp-message" role="status">${reason}</p></section>`,
      plot: clearCharts,
    }
  }
  const spy = { ...benchmark, name: 'S&P 500 ETF', color: 'var(--muted)' }
  const plotted = [...available, spy]
  const note = missing.length
    ? `<p class="cmp-message" role="status">${incomplete}</p>`
    : ''
  return {
    html: `<section class="card cmp-results">
      ${title}${legend(plotted)}${note}
      <div class="chart cmp-chart" role="group" tabindex="0"
        aria-label="Cumulative returns, ${range}. Hover, tap or use the arrow keys to inspect each close."></div>
      <table class="cmp-table" aria-label="Performance against SPY, ${range}">
        <thead><tr><th scope="col">Stock</th><th scope="col">Close (USD)</th>
          <th scope="col">Return</th><th scope="col">Gap vs. SPY</th>
          <th scope="col">Worst drawdown</th></tr></thead>
        <tbody>${[...rows, spy].map(metrics).join('')}</tbody>
      </table>
      <p class="cmp-note">Returns start at 0% on the first closing date. The gap is the stock’s return minus SPY’s return in percentage points (pp). Worst drawdown is the largest drop from a prior closing high during this period.</p>
    </section>`,
    plot(root) {
      const series = plotted.map(({ ticker, color, values }) => ({ name: ticker, color, values }))
      chart(root.querySelector('.cmp-chart'), dates, series, { percent: true })
    },
  }
}
