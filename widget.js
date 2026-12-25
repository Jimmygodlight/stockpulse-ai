// The parent only supplies verified symbols, appearance and a dated fallback.
// Never run third-party scripts from a direct visit or a same-origin frame.
const loaders = {
  'tv-market-data': () => import('https://widgets.tradingview-widget.com/w/en/tv-market-data.js'),
  'tv-advanced-chart': () =>
    import('https://widgets.tradingview-widget.com/w/en/tv-advanced-chart.js'),
  'tv-screener': () => import('https://widgets.tradingview-widget.com/w/en/tv-screener.js'),
}
const listing = /^(NASDAQ|NYSE|AMEX):[A-Z][A-Z0-9.]{0,10}$/
function options(tag, settings) {
  switch (tag) {
    case 'tv-advanced-chart':
      if (!listing.test(settings.symbol)) return
      document.querySelector('#loading a').href =
        'https://www.tradingview.com/chart/?symbol=' + encodeURIComponent(settings.symbol)
      return {
        symbol: settings.symbol,
        'time-frame': '1D',
        interval: '1',
        timezone: 'America/New_York',
        'chart-type': 'area',
        'hide-top-toolbar': '',
        'hide-volume': '',
        'hide-snapshot-button': '',
      }
    case 'tv-market-data': {
      const [group] = JSON.parse(settings['symbol-sectors'])
      if (
        !['US leaders', 'Stocks', 'Watchlist'].includes(group.sectionName) ||
        !Array.isArray(group.symbols) ||
        group.symbols.length < 1 ||
        group.symbols.length > 8 ||
        !group.symbols.every((s) => typeof s === 'string' && listing.test(s))
      )
        return
      return {
        'symbol-sectors': JSON.stringify([
          { sectionName: group.sectionName, symbols: group.symbols },
        ]),
      }
    }
    case 'tv-screener':
      if (!['top_gainers', 'top_losers'].includes(settings.screen)) return
      return {
        'screener-type': 'stock',
        market: 'america',
        screen: settings.screen,
        columns: 'overview',
        'hide-toolbar': '',
      }
  }
}

async function mount() {
  let timeout
  let backup = ''
  try {
    if (window.parent === window || window.origin !== 'null') throw Error()
    const { tag, settings, theme, fallback } = JSON.parse(
      decodeURIComponent(location.hash.slice(1)),
    )
    if (!['light', 'dark'].includes(theme) || !Object.hasOwn(loaders, tag)) throw Error()
    document.body.dataset.theme = theme
    if (typeof fallback === 'string') backup = fallback
    const attributes = options(tag, settings)
    if (!attributes) throw Error()
    await Promise.race([
      loaders[tag](),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error('Timeout')), 15000)
      }),
    ])
    if (!customElements.get(tag)) throw Error()
    const widget = document.createElement(tag)
    widget.setAttribute('theme', theme)
    for (const [key, value] of Object.entries(attributes)) widget.setAttribute(key, value)
    document.body.replaceChildren(widget)
  } catch {
    document.querySelector('#loading p').textContent = [
      'Delayed quotes unavailable. Try Refresh or use the closing price.',
      backup,
    ]
      .filter(Boolean)
      .join('\n')
  } finally {
    clearTimeout(timeout)
  }
}
mount()
