import { createHmac } from 'node:crypto'
import { maxHeaderSize, type IncomingMessage, type ServerResponse } from 'node:http'
import type { z } from 'zod'
import { TeamError } from '../shared/team.ts'
import type { LoginPlatform } from './accounts.ts'

const adminPrefix = 'admin:'

export function adminCredentials(password: string) {
  return Buffer.from(adminPrefix + password, 'utf8').toString('base64')
}

export function relayHeaderSize(password?: string) {
  if (!password) return maxHeaderSize
  const encodedBytes = 4 * Math.ceil(Buffer.byteLength(adminPrefix + password, 'utf8') / 3)
  // Keep half the normal budget for the URL, browser headers and URI-encoded draft metadata.
  return Math.max(maxHeaderSize, encodedBytes + Math.floor(maxHeaderSize / 2))
}

// Select a login slot, never an identity or an authorization grant. The original
// Android release sent only OkHttp's default User-Agent; desktop used Node.
export function loginPlatform(req: IncomingMessage): LoginPlatform {
  const platform = req.headers['x-spark-platform']
  if (platform === undefined) return req.headers['user-agent'] === 'okhttp/4.12.0' ? 'Android' : 'Desktop'
  if (platform === 'Android') return 'Android'
  if (platform === 'Desktop' || platform === 'Mac' || platform === 'Windows' || platform === 'Linux') return 'Desktop'
  throw new TeamError(400, 'invalid_input', '不支持的登录平台')
}

export class Limits {
  readonly #counters = new Map<string, number>()
  #reset = Date.now() + 60000

  check(key: string, max: number) {
    if (Date.now() >= this.#reset) {
      this.#reset = Date.now() + 60000
      this.#counters.clear()
    }
    const count = this.#counters.get(key) ?? 0
    if (count >= max || (count === 0 && this.#counters.size >= 10000)) {
      throw new TeamError(429, 'rate_limit', '操作过于频繁，请稍后重试')
    }
    return count
  }

  take(key: string, max: number) {
    this.#counters.set(key, this.check(key, max) + 1)
  }
}

export const TRANSFER_TIMEOUT = 30 * 60 * 1000

// Node's parser has a server-wide request deadline. Apply a shorter body deadline to
// every request first; only an authenticated, admitted desktop upload may extend it.
const deadlines = new WeakMap<IncomingMessage, NodeJS.Timeout>()
export function limitBodyTime(req: IncomingMessage, ms = 30000) {
  clearTimeout(deadlines.get(req))
  const timer = setTimeout(() => { if (!req.complete) req.destroy() }, ms).unref()
  deadlines.set(req, timer)
  req.once('close', () => clearTimeout(timer))
  return timer
}

export function checkBody(req: IncomingMessage, type: string, maximum: number) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== type) {
    throw new TeamError(415, 'content_type', type === 'application/json' ? '请发送 JSON 数据' : '请以二进制文件上传安装包或更新包')
  }
  if (Number(req.headers['content-length']) > maximum) {
    req.resume()
    throw new TeamError(413, 'too_large', '请求过大')
  }
}

export async function readBody(req: IncomingMessage, type: string, maximum: number, idle?: NodeJS.Timeout) {
  checkBody(req, type, maximum)
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > maximum) {
      req.resume()
      throw new TeamError(413, 'too_large', '请求过大')
    }
    chunks.push(chunk)
    idle?.refresh()
  }
  return Buffer.concat(chunks)
}

export async function readJson(req: IncomingMessage, maximum = 128 * 1024): Promise<unknown> {
  const bytes = await readBody(req, 'application/json', maximum)
  try {
    return JSON.parse(bytes.toString())
  } catch {
    throw new TeamError(400, 'invalid_json', '无法解析请求')
  }
}

export function parse<T>(schema: z.ZodType<T>, value: unknown, message = '请求参数有误'): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new TeamError(400, 'invalid_input', message)
  return result.data
}

function sendJson(res: ServerResponse, status: number, body?: string) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }).end(body)
}

export function json(res: ServerResponse, data: unknown, status = 200) {
  sendJson(res, status, JSON.stringify(data))
}

/** The validator belongs to one authenticated session, query and exact response body. */
export function conditionalJson(res: ServerResponse, data: unknown, key: Uint8Array, scope: string) {
  const body = JSON.stringify(data)
  const digest = createHmac('sha256', key).update(scope).update(body).digest('hex')
  const etag = '"spark-' + digest + '"'
  res.setHeader('Vary', 'Authorization, X-Spark-Task-Access')
  res.setHeader('ETag', etag)
  if (res.req.headers['if-none-match'] === etag) return sendJson(res, 304)
  sendJson(res, 200, body)
}

export function respondError(res: ServerResponse, error: unknown) {
  if (res.destroyed || res.headersSent) return
  if (error instanceof TeamError) {
    json(res, { code: error.code, message: error.message }, error.status)
  } else {
    // Never send stack traces, SQL, account data or file paths to remote callers.
    json(res, { code: 'internal', message: '中转服务异常' }, 500)
  }
}
