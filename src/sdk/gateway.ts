import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { GO_BASE_URL } from '../shared/model-endpoint.ts'

const userAgent = 'spark-harness/' + createRequire(import.meta.url)('spark-harness/package.json').version

/**
 * Only the workbench knows the long-lived model key. The SDK child receives a
 * process-scoped loopback credential usable for one fixed route, never the team token.
 */
export async function modelGateway(baseUrl: string, key: string) {
  const token = randomBytes(32).toString('base64url')
  const base = baseUrl.replace(/\/+$/, '')
  const go = base === GO_BASE_URL
  const auxiliarySession = randomUUID()
  const endpoint = base + '/chat/completions'
  const server = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST' ||
        req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end()
      return
    }
    if (go && !key) {
      res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({
        error: { message: '未配置 OpenCode Go 密钥，请检查本机 DSH 或设置 OPENCODE_GO_API_KEY。自定义 API 需指定 SPARK_BASE_URL 和 SPARK_MODEL。' },
      }))
      return
    }
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    try {
      const body = Readable.toWeb(req)
      const session = req.headers['x-opencode-session']
      const init = {
        method: 'POST', redirect: 'error', duplex: 'half', body,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(1_800_000)]),
        headers: {
          'content-type': 'application/json', ...(key && { authorization: 'Bearer ' + key }),
          ...(go && {
            'user-agent': userAgent,
            'x-opencode-session': typeof session === 'string' && session || auxiliarySession,
          }),
        },
      } as RequestInit
      const response = await fetch(endpoint, init)
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        const message = go && [401, 403].includes(response.status)
          ? 'OpenCode Go 鉴权失败，请检查密钥和订阅状态'
          : '模型服务错误 ' + response.status
        res.writeHead(response.ok ? 502 : response.status, { 'content-type': 'application/json' })
          .end(JSON.stringify({ error: { message } }))
        return
      }
      res.writeHead(200, { 'content-type': response.headers.get('content-type') ?? 'text/event-stream' })
      await pipeline(response.body, res)
    } catch {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' })
      res.end('{"error":{"message":"无法完成模型请求"}}')
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', resolve)
  })
  return {
    token,
    url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1',
    close() { server.close(); server.closeAllConnections() },
  }
}
