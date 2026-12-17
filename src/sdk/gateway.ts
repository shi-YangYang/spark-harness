import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { GO_BASE_URL } from '../shared/model-endpoint.ts'

// Resolve the application version above the policy-only SDK package scope.
const userAgent = 'spark-harness/' + createRequire(new URL('../', import.meta.url))('spark-harness/package.json').version

/**
 * Only the workbench knows the long-lived model key. The SDK child receives a
 * process-scoped loopback credential usable for one fixed route, never the team token.
 */
export async function modelGateway(baseUrl: string, key: string) {
  const token = randomBytes(32).toString('base64url')
  const target = { baseUrl: baseUrl.replace(/\/+$/, ''), key }
  const gateway = await serveModelRoutes(token, async id => id === '' ? target : undefined)
  return { token, url: gateway.origin + '/v1', close: gateway.close }
}

type ModelTarget = { baseUrl: string; key: string | undefined }

/** Only an existing route id may be supplied on the wire, never an upstream address or credential. */
export async function serveModelRoutes(token: string, resolve: (id: string) => Promise<ModelTarget | undefined>) {
  const auxiliarySession = randomUUID()
  const server = createServer(async (req, res) => {
    const match = /^(?:\/([a-z][a-z0-9-]*))?\/v1\/chat\/completions$/.exec(req.url ?? '')
    if (!match || req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end()
      return
    }
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    try {
      const target = await resolve(match[1] ?? '')
      if (!target) {
        res.writeHead(403).end()
        return
      }
      const { baseUrl, key } = target
      const go = baseUrl === GO_BASE_URL
      if (key === undefined || go && !key) {
        const message = key === undefined ? '未配置密钥，请前往设置 → API'
          : '未配置 OpenCode Go 密钥，请检查本机 DSH 或设置 OPENCODE_GO_API_KEY。自定义 API 需指定 SPARK_BASE_URL 和 SPARK_MODEL。'
        res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message } }))
        return
      }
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
      const response = await fetch(baseUrl + '/chat/completions', init)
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
    origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    close() { server.close(); server.closeAllConnections() },
  }
}
