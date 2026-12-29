import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { GO_BASE_URL } from '../shared/model-endpoint.ts'
import { TeamError } from '../shared/team.ts'
import { fetchModelIds, modelHeaders } from './model-probe.ts'

/**
 * Only the workbench knows the long-lived model key. The SDK child receives a
 * process-scoped loopback credential usable for one fixed route, never the team token.
 */
export async function modelGateway(baseUrl: string, key: string, discovery = false) {
  const token = randomBytes(32).toString('base64url')
  const target = { baseUrl: baseUrl.replace(/\/+$/, ''), key }
  const gateway = await serveModelRoutes(token, async id => id === '' ? target : undefined, discovery)
  return { token, url: gateway.origin + '/v1', close: gateway.close }
}

type ModelTarget = { baseUrl: string; key: string | undefined } | {
  complete(req: IncomingMessage, signal: AbortSignal): Promise<{
    type: string; body: ReadableStream<Uint8Array>; signal: AbortSignal
  }>
}

/** Only an existing route id may be supplied on the wire, never an upstream address or credential. */
export async function serveModelRoutes(token: string, resolve: (id: string) => Promise<ModelTarget | undefined>,
  discovery = false) {
  const auxiliarySession = randomUUID()
  const server = createServer(async (req, res) => {
    const list = discovery && req.method === 'GET' && req.url === '/v1/models'
    const match = req.method === 'POST' && /^(?:\/([a-z][a-z0-9-]*))?\/v1\/chat\/completions$/.exec(req.url ?? '')
    if ((!list && !match) || req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end()
      return
    }
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    try {
      const target = await resolve(match && match[1] || '')
      if (!target) {
        res.writeHead(403).end()
        return
      }
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(1_800_000)])
      if ('complete' in target) {
        const reply = await target.complete(req, signal)
        res.writeHead(200, { 'content-type': reply.type })
        await pipeline(reply.body, res, { signal: reply.signal })
        return
      }
      const { baseUrl, key } = target
      const go = baseUrl === GO_BASE_URL
      if (key === undefined || go && !key) {
        const message = key === undefined ? '未配置密钥，请前往设置 → 模型'
          : '未配置 OpenCode Go 密钥，请检查本机 DSH 或设置 OPENCODE_GO_API_KEY。自定义 API 需指定 SPARK_BASE_URL 和 SPARK_MODEL。'
        res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message } }))
        return
      }
      // Only the desktop launcher opts in. Strip upstream metadata (and reflected
      // credentials) in the parent, before the result crosses the process boundary.
      if (list) {
        const ids = await fetchModelIds({ baseUrl, key }, controller.signal)
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: ids.map(id => ({ id })) }))
        return
      }
      const body = Readable.toWeb(req)
      const session = req.headers['x-opencode-session']
      const init = {
        method: 'POST', redirect: 'error', duplex: 'half', body, signal,
        headers: {
          'content-type': 'application/json',
          ...modelHeaders({ baseUrl, key }, typeof session === 'string' && session || auxiliarySession),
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
    } catch (error) {
      if (res.headersSent) return res.destroy()
      const message = error instanceof TeamError && error.code.startsWith('official_') ? error.message : '无法完成模型请求'
      res.writeHead(error instanceof TeamError ? error.status : 502, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: { message } }))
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
