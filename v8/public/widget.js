// Only embed TradingView's own HTTPS documents. Never load a provider script in
// the page that stores practice balances or a personal feed key.
const origin = 'https://www.tradingview-widget.com'
const kinds = ['advanced-chart', 'screener', 'market-quotes']
const listed = (value) =>
  typeof value === 'string' && /^(NASDAQ|NYSE|AMEX):[A-Z][A-Z0-9.]{0,10}$/.test(value)

export function dayWidget(symbol) {
  if (!listed(symbol)) throw new TypeError('Invalid listing')
  return {
    kind: 'advanced-chart',
    title: symbol + ' · delayed TradingView chart',
    settings: {
      symbol,
      range: '1D',
      interval: '1',
      timezone: 'America/New_York',
      style: '3',
      autosize: true,
      hide_top_toolbar: true,
      hide_side_toolbar: true,
      hide_volume: true,
      save_image: false,
      allow_symbol_change: false,
    },
  }
}

export function screenerWidget(side) {
  if (!['gainers', 'losers'].includes(side)) throw new TypeError('Invalid ranking')
  return {
    kind: 'screener',
    title: 'Top ' + side + ' · TradingView',
    settings: {
      market: 'america',
      defaultScreen: 'top_' + side,
      defaultColumn: 'overview',
      showToolbar: false,
      enableScrolling: true,
    },
  }
}

export function pricesWidget(sectionName, symbols) {
  if (
    !['US leaders', 'Stocks', 'Watchlist'].includes(sectionName) ||
    !Array.isArray(symbols) ||
    !symbols.length ||
    symbols.length > 8 ||
    !symbols.every(listed)
  )
    throw new TypeError('Invalid price list')
  return {
    kind: 'market-quotes',
    title: 'Delayed TradingView prices',
    settings: {
      symbolsGroups: [{ name: sectionName, symbols: symbols.map((name) => ({ name })) }],
      showSymbolLogo: true,
    },
  }
}

// TradingView charts and screeners use a versioned MessageChannel for readiness.
// The classic market quotes table only exposes document load. Neither signal
// confirms the freshness of a quote. Never consume frame prices, HTML or URLs.
export function mountWidget(host, { kind, title, settings }, { onReady, onError }) {
  if (!kinds.includes(kind) || window.location.origin === origin)
    throw new TypeError('Invalid widget origin or type')
  const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
  const bridge = kind !== 'market-quotes'
  const options = {
    ...settings,
    [kind === 'advanced-chart' ? 'theme' : 'colorTheme']: theme,
    width: '100%',
    height: '100%',
    ...(bridge ? { wc: 1 } : {}),
    utm_source: window.location.hostname,
    utm_medium: 'widget_new',
    utm_campaign: kind,
    'page-uri': window.location.host + '/',
  }
  const frame = document.createElement('iframe')
  frame.title = title
  frame.referrerPolicy = 'no-referrer'
  // This is always a different origin. An opaque sandbox breaks the provider's
  // origin checks. The app CSP also restricts frames to these three paths.
  frame.setAttribute(
    'sandbox',
    'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox',
  )
  frame.src =
    origin + '/embed-widget/' + kind + '/?locale=en#' + encodeURIComponent(JSON.stringify(options))
  frame.inert = true

  let stopped = false
  let ready = false
  let port
  const timer = window.setTimeout(fail, 12000)
  function stop() {
    if (stopped) return
    stopped = true
    window.clearTimeout(timer)
    window.removeEventListener('message', connect)
    if (port) {
      port.onmessage = null
      port.close()
    }
    frame.onload = frame.onerror = null
    frame.remove()
  }
  function fail() {
    if (stopped) return
    stop()
    onError()
  }
  function reveal() {
    if (stopped || ready) return
    ready = true
    window.clearTimeout(timer)
    frame.inert = false
    onReady(frame)
  }
  function connect({ source, origin: from, data }) {
    if (
      stopped ||
      port ||
      from !== origin ||
      !source ||
      source !== frame.contentWindow ||
      data?.bridge !== 'tv-wc-bridge' ||
      data.v !== 1 ||
      data.t !== 'hello' ||
      data.widget !== kind
    )
      return
    window.removeEventListener('message', connect)
    try {
      const channel = new MessageChannel()
      port = channel.port1
      port.onmessage = ({ data }) => {
        if (data?.t !== 'status') return
        if (data.state === 'ready') reveal()
        else if (data.state === 'error') fail()
      }
      source.postMessage({ bridge: 'tv-wc-bridge', v: 1, t: 'ack' }, origin, [channel.port2])
    } catch {
      fail()
    }
  }
  if (bridge) window.addEventListener('message', connect)
  else frame.onload = reveal
  frame.onerror = fail
  try {
    host.append(frame)
  } catch {
    fail()
  }
  return stop
}
