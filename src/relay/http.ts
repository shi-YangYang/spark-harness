import { createHmac } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { z } from 'zod'
import { TeamError } from '../shared/team.ts'

export class Limits {
  readonly #counters = new Map<string, number>()
  #reset = Date.now() + 60000

  take(key: string, max: number) {
    if (Date.now() >= this.#reset) {
      this.#reset = Date.now() + 60000
      this.#counters.clear()
    }
    const count = this.#counters.get(key) ?? 0
    if (count >= max || (count === 0 && this.#counters.size >= 10000)) {
      throw new TeamError(429, 'rate_limit', '操作过于频繁，请稍后重试')
    }
    this.#counters.set(key, count + 1)
  }
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new TeamError(415, 'content_type', '请发送 JSON 数据')
  }
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > 128 * 1024) {
      req.resume()
      throw new TeamError(413, 'too_large', '请求过大')
    }
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString())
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
