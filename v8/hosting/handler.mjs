// This module is bundled with the fixed public assets and the quote relay.
// Responses never incorporate arbitrary request URLs, cookies or credentials.
const locked = [
  "default-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "worker-src 'none'",
]
const policy = [
  ...locked,
  "frame-ancestors 'none'",
  "script-src 'self'",
  "script-src-attr 'none'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  // Provider frames retain their own origin. Never allow a scriptable
  // same-origin frame or a provider script in the dashboard document.
  'frame-src https://www.tradingview-widget.com/embed-widget/advanced-chart/ https://www.tradingview-widget.com/embed-widget/screener/ https://www.tradingview-widget.com/embed-widget/market-quotes/',
  "connect-src 'self' https://api.twelvedata.com/quote https://api.twelvedata.com/time_series https://raw.githubusercontent.com/Jimmygodlight/stockpulse-ai/v8-data/",
].join('; ')
const restrictive = [...locked, "frame-ancestors 'none'"].join('; ')

// The policy page has no script, provider frames, forms or feed requests.
const privacyPolicy = [restrictive, "style-src 'self'", "font-src 'self'", "img-src 'self'"].join(
  '; ',
)

function protect(response, path) {
  const headers = response.headers
  const csp =
    path === '/index.html' ? policy : path === '/privacy.html' ? privacyPolicy : restrictive
  headers.set('Content-Security-Policy', csp)
  headers.set('X-DNS-Prefetch-Control', 'off')
  headers.set('Referrer-Policy', 'no-referrer')
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('X-Frame-Options', 'DENY')
  headers.set('Strict-Transport-Security', 'max-age=31536000')
  headers.set(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=(), browsing-topics=()',
  )
  headers.set('Cross-Origin-Opener-Policy', 'same-origin')
  headers.set('Cross-Origin-Resource-Policy', 'same-origin')
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store')
  return response
}

export function createHandler(assets, relay) {
  return {
    async fetch(request) {
      try {
        const url = new URL(request.url)
        const path = url.pathname === '/' ? '/index.html' : url.pathname
        if (url.protocol !== 'https:') return protect(new Response(null, { status: 400 }))
        if (path === '/api/quotes') return protect(await relay(request))
        if (request.method !== 'GET' && request.method !== 'HEAD')
          return protect(new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } }))
        if (!Object.hasOwn(assets, path)) return protect(new Response(null, { status: 404 }))
        const [type, content] = assets[path]
        const body =
          request.method === 'HEAD'
            ? null
            : type === 'font/woff2'
              ? Uint8Array.from(atob(content), (c) => c.charCodeAt(0))
              : content
        return protect(
          new Response(body, {
            headers: {
              'Content-Type': type,
              'Cache-Control': type.startsWith('text/html')
                ? 'no-store'
                : 'public, max-age=0, must-revalidate',
            },
          }),
          path,
        )
      } catch {
        return protect(new Response(null, { status: 503 }))
      }
    },
  }
}
