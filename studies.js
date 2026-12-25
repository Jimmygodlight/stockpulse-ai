// The last plotted point is the quote's last published close. A one-week
// chart still needs the full history preceding the visible six observations.
const methods = [20, 50, 200].map((days) => ({
  id: 'sma' + days,
  days,
  name: 'SMA ' + days,
  description: days + '-session simple moving average of daily closes',
}))
methods.push({
  id: 'bb20',
  days: 20,
  name: 'BB 20',
  description: 'Bollinger bands at two standard deviations above and below the 20-session average',
})

const close = (v) => Number.isFinite(v) && v > 0

// The feeds are indexed by trading session. A missing close resets the
// lookback. Check the entire visible range, even if the latest window has a gap.
function maxWindow(stock, sessions) {
  const prices = stock?.prices
  if (
    !Array.isArray(prices) ||
    !Number.isInteger(sessions) ||
    sessions < 1 ||
    prices.length <= sessions ||
    stock.dates?.length !== prices.length
  )
    return 0
  let run = 0,
    max = 0
  const first = prices.length - sessions - 1
  for (let i = 0; i < prices.length; i++) {
    run = close(prices[i]) ? run + 1 : 0
    if (i >= first) max = Math.max(max, run)
  }
  return max
}

export function toggleStudy(stock, selection, key, sessions) {
  const study = methods.find((v) => v.id === key)
  if (!study || maxWindow(stock, sessions) < study.days) return selection
  return selection.includes(key) ? selection.filter((id) => id !== key) : [...selection, key]
}

export function studyControls(stock, selection, sessions) {
  const max = maxWindow(stock, sessions)
  if (max < 20) return '<div class="studies">Studies need 20 consecutive closes.</div>'
  return `<div role="group" aria-label="Chart studies" class="studies">
    <span>Studies</span>${methods
      .map(({ id, days, name, description }) => {
        const available = days <= max
        const title =
          name + ' · ' + description + (available ? '' : '. Needs ' + days + ' consecutive closes.')
        return `<button data-study="${id}" aria-pressed="${available && selection.includes(id)}" ${available ? '' : 'disabled '}title="${title}" aria-label="${title}" style="--ink:var(--${id})">${name}</button>`
      })
      .join('')}</div>`
}

// Welford's algorithm within each complete window avoids subtracting
// nearly identical squared prices when daily returns are small.
function rolling(prices, sessions, days, bands) {
  const means = [],
    high = [],
    low = []
  for (let end = prices.length - sessions - 1; end < prices.length; end++) {
    const start = end + 1 - days
    let mean = 0,
      m2 = 0
    for (let j = start; j <= end; j++) {
      const price = prices[j]
      if (!close(price)) {
        mean = null
        break
      }
      const delta = price - mean
      mean += delta / (j - start + 1)
      m2 += delta * (price - mean)
    }
    means.push(mean)
    if (bands) {
      const width = 2 * Math.sqrt(Math.max(0, m2 / days))
      const valid = mean !== null && Number.isFinite(width) && Number.isFinite(mean + width)
      high.push(valid ? mean + width : null)
      low.push(valid ? mean - width : null)
    }
  }
  return { means, high, low }
}

export function studySeries(stock, sessions, selection) {
  if (!selection.length) return []
  const max = maxWindow(stock, sessions)
  const series = []
  const bands = selection.includes('bb20')
  for (const days of [20, 50, 200]) {
    const average = selection.includes('sma' + days)
    const envelope = days === 20 && bands
    if (days > max || !(average || envelope)) continue
    const { means, high, low } = rolling(stock.prices, sessions, days, envelope)
    if (average)
      series.push({
        name: 'SMA ' + days,
        values: means,
        color: 'var(--sma' + days + ')',
        study: 'average',
      })
    if (envelope) {
      series.push(
        { name: 'BB upper', values: high, color: 'var(--bb20)', study: 'band' },
        { name: 'BB lower', values: low, color: 'var(--bb20)', study: 'band' },
      )
    }
  }
  return series
}
