import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { z } from 'zod'
import { TeamError, agentOnly } from '../shared/team.ts'
import type { studioRoutes } from './routes.ts'

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body))
}

async function readBody(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new TeamError(415, 'not_json', '请发送 JSON 数据')
  }
  const data: Buffer[] = []
  let bytes = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > 128 * 1024) {
      req.resume()
      throw new TeamError(413, 'too_large', '请求过大，请缩短消息')
    }
    data.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(data).toString()) as unknown
  } catch {
    throw new TeamError(400, 'bad_json', '无法解析请求')
  }
}

function authorize(req: IncomingMessage, owner: boolean) {
  const host = '127.0.0.1:' + req.socket.localPort
  const { origin, 'sec-fetch-site': site } = req.headers
  const local = ['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(req.socket.remoteAddress ?? '')
  if (!owner || !local || req.headers.host !== host || (site && !['same-origin', 'none'].includes(site)) ||
      ((origin !== undefined || req.method === 'POST') && origin !== 'http://' + host) ||
      (req.method === 'POST' && req.headers['x-spark-client'] !== '1')) {
    throw new TeamError(403, 'forbidden', '请从本机工作台重新打开页面')
  }
}

export class StudioHttp {
  readonly #streams = new Set<ServerResponse>()
  #stopping = false

  #events(res: ServerResponse, signal: AbortSignal) {
    if (this.#streams.size >= 24) throw new TeamError(429, 'too_many', '同时打开的工作台过多')
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: refresh\n\n')
    this.#streams.add(res)
    const timer = setInterval(() => {
      if (!res.write(': keepalive\n\n')) res.destroy()
    }, 15000)
    const end = () => res.end()
    signal.addEventListener('abort', end, { once: true })
    res.once('close', () => {
      signal.removeEventListener('abort', end)
      this.#streams.delete(res)
      clearInterval(timer)
    })
  }

  notify() {
    for (const stream of this.#streams) if (!stream.write('data: refresh\n\n')) stream.destroy()
  }

  close() {
    this.#stopping = true
    for (const stream of this.#streams) stream.end()
    this.#streams.clear()
  }

  /** Native WebServer admits the signed-in Peer first, then this plugin restricts access to local owners. */
  handler(dispatch: ReturnType<typeof studioRoutes>): WebRoute['handler'] {
    return async (req, res, peer) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      try {
        authorize(req, peer?.principal.kind === 'owner' && !peer.signal.aborted)
        if (this.#stopping) throw new TeamError(503, 'stopping', '工作台正在关闭')
        const path = req.url!.split('?')[0]
        if (req.method === 'GET' && path === '/spark/events') return this.#events(res, peer!.signal)
        if (req.method !== 'POST' || !path.startsWith('/spark/')) {
          throw new TeamError(405, 'method', '请求方式不支持')
        }
        const name = path.slice('/spark/'.length)
        const body = await readBody(req)
        if (peer!.signal.aborted) throw new TeamError(401, 'expired', '本机登录已过期')
        if (name === 'send' || name === 'history' || name === 'read') {
          const query = new URLSearchParams(req.url!.slice(path.length))
          if (query.getAll('channel').some(value => value !== 'agent')) throw agentOnly()
        }
        const result = await dispatch(name, body)
        json(res, name === 'answer' || name === 'cancelAnswer' ? 202 : 200, result)
      } catch (error) {
        if (res.destroyed || res.headersSent) return
        if (error instanceof TeamError) json(res, error.status, { code: error.code, message: error.message })
        else if (error instanceof z.ZodError) json(res, 400, { code: 'bad_input', message: '请检查输入内容和格式' })
        else json(res, 500, { code: 'internal', message: '工作台请求未完成' })
      }
    }
  }
}
