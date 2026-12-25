// Only the HTTPS Worker build enables the optional streaming relay. A static
// mirror has no relay and still uses the direct, header-authenticated REST API.
export const canRelay = () =>
  globalThis.location?.protocol === 'https:' &&
  globalThis.document?.querySelector('meta[name="stockpulse-stream"]')?.content === 'v1' &&
  typeof globalThis.ReadableStream === 'function'

export class QuoteChannel {
  #controller = new AbortController()
  #request
  constructor(request = fetch) {
    this.#request = request
    queueMicrotask(() => {
      if (!this.#controller.signal.aborted) this.onopen?.()
    })
  }
  close() {
    this.#controller.abort()
  }
  async subscribe(key, symbols) {
    const { signal } = this.#controller
    if (signal.aborted) return
    let reader
    try {
      const response = await this.#request('/api/quotes', {
        method: 'POST',
        credentials: 'omit',
        mode: 'same-origin',
        referrerPolicy: 'strict-origin',
        cache: 'no-store',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', 'X-TD-APIKEY': key },
        body: JSON.stringify({ symbols }),
      })
      if (
        !response.ok ||
        response.headers.get('content-type')?.split(';')[0] !== 'application/x-ndjson' ||
        !response.body
      )
        throw Error()
      reader = response.body.getReader()
      const decoder = new TextDecoder('utf-8', { fatal: true })
      let pending = ''
      while (!signal.aborted) {
        const { value, done } = await reader.read()
        if (signal.aborted) return
        if (done) break
        const lines = (pending + decoder.decode(value, { stream: true })).split('\n')
        pending = lines.pop()
        if (pending.length > 16384) throw Error()
        for (const data of lines) {
          if (signal.aborted) return
          if (data.length > 16384) throw Error()
          if (data) this.onmessage?.({ data })
        }
      }
      if (!signal.aborted) this.onclose?.()
    } catch {
      if (!signal.aborted) this.onerror?.()
    } finally {
      this.close()
      reader?.releaseLock()
    }
  }
}
