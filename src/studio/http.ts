import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFileSync, realpathSync } from 'node:fs'
import { extname, join, sep } from 'node:path'
import { z } from 'zod'
import { TeamError } from '../shared/team.ts'
import type { studioRoutes } from './routes.ts'

const types = new Map([
  ['.js', 'text/javascript'], ['.css', 'text/css'], ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'], ['.woff2', 'font/woff2'], ['.woff', 'font/woff'],
])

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
    if (bytes > 4 * 1024 * 1024) {
      req.resume()
      throw new TeamError(413, 'too_large', '请求过大，请缩小图片或消息')
    }
    data.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(data).toString()) as unknown
  } catch {
    throw new TeamError(400, 'bad_json', '无法解析请求')
  }
}

function authorize(req: IncomingMessage, nonce: string) {
  const host = '127.0.0.1:' + req.socket.localPort
  const { origin, 'sec-fetch-site': site } = req.headers
  const local = ['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(req.socket.remoteAddress ?? '')
  if (!local || req.headers.host !== host || (site && !['same-origin', 'none'].includes(site)) ||
      ((origin !== undefined || req.method === 'POST') && origin !== 'http://' + host) ||
      (req.method === 'POST' && req.headers['x-spark-nonce'] !== nonce)) {
    throw new TeamError(403, 'forbidden', '请从本机工作台重新打开页面')
  }
}

export class StudioHttp {
  readonly #nonce = randomBytes(32).toString('base64url')
  readonly #root: string
  readonly #page: string
  readonly #streams = new Set<ServerResponse>()
  #stopping = false

  constructor(webRoot: string) {
    this.#root = realpathSync(webRoot)
    const html = readFileSync(join(this.#root, 'index.html'), 'utf8')
    if (!html.includes('__SPARK_NONCE__')) throw new Error('工作台页面缺少启动标记')
    this.#page = html.replaceAll('__SPARK_NONCE__', this.#nonce)
  }

  #events(res: ServerResponse) {
    if (this.#streams.size >= 24) throw new TeamError(429, 'too_many', '同时打开的工作台过多')
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: refresh\n\n')
    this.#streams.add(res)
    const timer = setInterval(() => {
      if (!res.write(': keepalive\n\n')) res.destroy()
    }, 15000)
    res.once('close', () => {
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

  #asset(path: string, res: ServerResponse) {
    if (path === '/' || path === '/index.html') {
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(this.#page)
    }
    const type = types.get(extname(path))
    if (type && (path === '/spark.svg' || /^\/assets\/[a-zA-Z0-9._-]+$/.test(path))) {
      try {
        const resolved = realpathSync(join(this.#root, path))
        if (resolved.startsWith(this.#root + sep)) {
          const data = readFileSync(resolved)
          return res.writeHead(200, { 'Content-Type': type }).end(data)
        }
      } catch {
        // A stale hashed bundle is a 404, never a filesystem diagnostic.
      }
    }
    throw new TeamError(404, 'not_found', '资源不存在')
  }

  create(dispatch: ReturnType<typeof studioRoutes>) {
    return createServer({ headersTimeout: 15000, requestTimeout: 30000 }, async (req, res) => {
      res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'")
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('X-Frame-Options', 'DENY')
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      res.setHeader('Referrer-Policy', 'no-referrer')
      try {
        authorize(req, this.#nonce)
        if (this.#stopping) throw new TeamError(503, 'stopping', '工作台正在关闭')
        const path = req.url!.split('?')[0]
        if (req.method === 'GET') {
          if (path === '/healthz') return json(res, 200, { ok: true })
          if (path === '/api/events') return this.#events(res)
          return this.#asset(path, res)
        }
        if (req.method !== 'POST' || !path.startsWith('/api/')) {
          throw new TeamError(405, 'method', '请求方式不支持')
        }
        const name = path.slice('/api/'.length)
        const result = await dispatch(name, await readBody(req))
        json(res, name === 'run' || name === 'answer' ? 202 : 200, result)
      } catch (error) {
        if (res.destroyed || res.headersSent) return
        if (error instanceof TeamError) json(res, error.status, { code: error.code, message: error.message })
        else if (error instanceof z.ZodError) json(res, 400, { code: 'bad_input', message: '请检查输入内容和格式' })
        else json(res, 500, { code: 'internal', message: '工作台请求未完成' })
      }
    })
  }
}
