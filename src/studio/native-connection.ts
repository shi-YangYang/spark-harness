import { get, request, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { StudioState, UpdateState } from '../shared/studio.ts'
import { json } from './http.ts'
import type { startNativeStudio } from './index.ts'

type Host = Awaited<ReturnType<typeof startNativeStudio>>
export type NativeConnection = Awaited<ReturnType<typeof connectNative>>

// The host-signed credential, including its audience and launch URL, never
// enters Chromium. Renew it separately from the team's rolling session.
function exchange(url: string, agent: string, signal: AbortSignal, cookie?: string) {
  return new Promise<string>((resolve, reject) => {
    const headers = { 'user-agent': agent, ...(cookie && { cookie }) }
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    get(url, { agent: false, headers, signal: timeout }, reply => {
      reply.resume()
      const value = reply.headers['set-cookie']?.[0]?.split(';', 1)[0]
      if (reply.statusCode !== 303 || reply.headers.location !== './' || !value?.startsWith('dsh-auth-')) {
        reject(new Error('工作台未能建立本机连接'))
      } else resolve(value)
    }).on('error', reject)
  })
}

// Transform only the two small envelopes we own. Logs and media stream through.
async function envelope(reply: IncomingMessage, res: ServerResponse, index: boolean,
  updates: () => UpdateState, expired: () => void) {
  const chunks = []
  for await (const chunk of reply) chunks.push(chunk)
  if (res.destroyed) return
  const body = Buffer.concat(chunks).toString()
  if (index) {
    // Also cover a previously signed workbench that predates desktop login.
    const html = body.replace('<head>', '<head><script src="/entry/monitor.js"></script>')
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html)
  } else {
    const state = JSON.parse(body) as StudioState
    if (!state.team.user || state.team.status === 'expired') return expired()
    json(res, 200, { ...state, updates: updates() })
  }
}

export function connectNative(app: Host, agent: string, signal: AbortSignal,
  updates: () => UpdateState, expired: () => void, failed: () => void, legacy = false) {
  return connect(app, agent, signal, failed, { updates, expired, legacy })
}

// The standalone workbench owns its team session. A team 401 is a normal
// response for the sign-in page, not a reason to lock the personal workspace.
export function connectDevelopment(app: Host, signal: AbortSignal, failed: () => void) {
  return connect(app, 'Spark Harness Development', signal, failed)
}

async function connect(app: Host, agent: string, signal: AbortSignal, failed: () => void,
  gate?: { updates: () => UpdateState; expired: () => void; legacy: boolean }) {
  const legacy = gate?.legacy
  const target = new URL(app.url)
  const stop = new AbortController()
  const observers = new Set<ServerResponse>()
  const events = new Set<ServerResponse>()
  const peers = new Set<Duplex>()
  const requests = new Set<ServerResponse>()
  let cookie = await exchange(app.url, agent, signal)
  const renew = setInterval(() => {
    void exchange(app.url, agent, stop.signal, cookie).then(next => { cookie = next }, failed)
  }, 12 * 3600_000)

  // A pre-desktop client listens only to StudioHttp's /spark/events. Keep
  // complete LF-delimited frames intact even when TCP splits one across reads.
  function legacyEvents(reply: IncomingMessage, res: ServerResponse) {
    events.add(res)
    res.once('close', () => events.delete(res))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    let partial = ''
    reply.setEncoding('utf8').on('data', chunk => {
      partial += chunk
      const boundary = partial.lastIndexOf('\n\n')
      if (boundary >= 0) {
        if (!res.write(partial.slice(0, boundary + 2))) res.destroy()
        partial = partial.slice(boundary + 2)
      }
      if (partial.length > 4096) res.destroy()
    })
    reply.once('end', () => res.end())
  }

  function upstream(req: IncomingMessage, upgrade: boolean, modify = false) {
    const headers = { ...req.headers, host: target.host, cookie, connection: upgrade ? 'Upgrade' : 'close' }
    if (headers.origin) headers.origin = target.origin
    delete headers.authorization
    delete headers.referer
    if (modify) {
      headers['accept-encoding'] = 'identity'
      delete headers['if-none-match']
      delete headers['if-modified-since']
    }
    return request({
      hostname: '127.0.0.1', port: target.port, method: req.method, path: req.url, agent: false, headers,
    })
  }

  function forward(req: IncomingMessage, res: ServerResponse, path: string) {
    const index = !!gate && req.method === 'GET' && (path === '/' || path === '/index.html')
    const state = !!gate && req.method === 'POST' && path === '/spark/state'
    const stream = legacy && req.method === 'GET' && path === '/spark/events'
    const remote = upstream(req, false, index || state || stream)
    requests.add(res)
    res.once('close', () => {
      requests.delete(res)
      remote.destroy()
    })
    req.on('error', () => remote.destroy())
    remote.on('error', () => res.destroy())
    remote.on('response', reply => {
      reply.on('error', () => res.destroy())
      if (gate && reply.statusCode === 401 && path.startsWith('/spark/')) {
        reply.resume()
        return gate.expired()
      }
      if (gate && reply.statusCode === 200 && (index || state)) {
        void envelope(reply, res, index, gate.updates, gate.expired).catch(() => res.destroy())
        return
      }
      if (stream && reply.statusCode === 200) return legacyEvents(reply, res)
      delete reply.headers['set-cookie']
      reply.headers['cache-control'] = 'no-store'
      res.writeHead(reply.statusCode!, reply.headers)
      reply.pipe(res)
    })
    req.pipe(remote)
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const remote = upstream(req, true)
    peers.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => {
      peers.delete(socket)
      remote.destroy()
    })
    remote.on('error', () => socket.destroy())
    remote.on('response', reply => {
      reply.resume()
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    })
    remote.on('upgrade', (reply, peer, first) => {
      if (socket.destroyed || reply.statusCode !== 101) return peer.destroy()
      peer.on('error', () => peer.destroy())
      peer.once('close', () => socket.destroy())
      socket.once('close', () => peer.destroy())
      socket.write('HTTP/1.1 101 Switching Protocols\r\n')
      const headers = reply.rawHeaders
      for (let i = 0; i < headers.length; i += 2) {
        if (headers[i].toLowerCase() !== 'set-cookie') socket.write(headers[i] + ': ' + headers[i + 1] + '\r\n')
      }
      socket.write('\r\n')
      if (first.length) socket.write(first)
      if (head.length) peer.write(head)
      peer.pipe(socket).pipe(peer)
    })
    remote.end()
  }

  return {
    forward, upgrade,
    observe(res: ServerResponse) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(': connected\n\n')
      observers.add(res)
      res.once('close', () => observers.delete(res))
    },
    notify() {
      // An empty id is an unnumbered refresh, not a native cursor advance.
      if (legacy) {
        for (const res of events) if (!res.write('id:\ndata: refresh\n\n')) res.destroy()
        return
      }
      for (const res of observers) if (!res.write('data: update\n\n')) res.destroy()
    },
    close() {
      stop.abort()
      clearInterval(renew)
      for (const res of observers) res.end('data: locked\n\n')
      for (const peer of peers) peer.destroy()
      for (const res of requests) res.destroy()
      return app.close()
    },
  }
}
