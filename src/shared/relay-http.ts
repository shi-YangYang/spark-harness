import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'

export type RelayAuthority = (url: URL) => Buffer

type RelayRequest = {
  signal: AbortSignal
  headers: HeadersInit
  method?: 'GET' | 'POST'
  body?: string
  cache?: 'no-store'
}

export function isLocalRelayHttp(url: URL) {
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

/** Direct Node connections handle blocked loopback port 6667 and relay-only
 * HTTPS trust. Neither transport follows a redirect or reuses a foreign agent. */
export async function fetchRelay(address: string, options: RelayRequest, authority?: RelayAuthority): Promise<Response> {
  const url = new URL(address)
  const ca = authority?.(url)
  if (!ca && (!isLocalRelayHttp(url) || url.port !== '6667' || url.username || url.password)) {
    return fetch(address, { ...options, credentials: 'omit', redirect: 'error' })
  }

  const headers = Object.fromEntries(new Headers(options.headers))
  if (options.cache) headers['cache-control'] = options.cache
  const reply = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = { method: options.method, signal: options.signal, headers, agent: false as const }
    const req = ca ? https.request(url, { ...request, ca, rejectUnauthorized: true }, resolve)
      : http.request(url, request, resolve)
    req.on('error', reject).end(options.body)
  })
  const status = reply.statusCode
  if (!status || status < 200 || status > 599 || [301, 302, 303, 307, 308].includes(status)) {
    reply.destroy()
    throw new TypeError('中转响应无效或发生重定向')
  }

  const responseHeaders = new Headers()
  const raw = reply.rawHeaders
  for (let i = 0; i < raw.length; i += 2) responseHeaders.append(raw[i], raw[i + 1])
  const empty = status === 204 || status === 205 || status === 304
  if (empty) reply.resume()
  // Keep the body streaming for notifications and for bounded health and update reads.
  const body = empty ? null : Readable.toWeb(reply, { strategy: { highWaterMark: 1 } }) as ReadableStream<Uint8Array>
  return new Response(body, { status, headers: responseHeaders })
}
