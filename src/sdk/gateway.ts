import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** A relay request is text-only. A profile drift that re-enables tools must fail closed. */
async function checkPeerRequest(request: IncomingMessage) {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of request) {
    size += part.length
    if (size > 1_048_576) throw new Error('request too large')
    parts.push(part)
  }
  const body = Buffer.concat(parts)
  const value = JSON.parse(body.toString())
  if (value.tools?.length || value.functions?.length || value.tool_choice || value.function_call) {
    throw new Error('unexpected tools')
  }
  return body
}

/**
 * Only the workbench knows the long-lived model key. The SDK child receives a
 * process-scoped loopback credential usable for one fixed route, never the team token.
 */
export async function modelGateway(baseUrl: string, key: string, peer: boolean) {
  const token = randomBytes(32).toString('base64url')
  const endpoint = baseUrl.replace(/\/+$/, '') + '/chat/completions'
  const server = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST' ||
        req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end()
      return
    }
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    try {
      const body = peer ? await checkPeerRequest(req) : Readable.toWeb(req)
      const init = {
        method: 'POST', redirect: 'error', duplex: 'half', body,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(peer ? 90_000 : 1_800_000)]),
        headers: { 'content-type': 'application/json', ...(key && { authorization: 'Bearer ' + key }) },
      } as RequestInit
      const response = await fetch(endpoint, init)
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        res.writeHead(response.ok ? 502 : response.status, { 'content-type': 'application/json' })
          .end(JSON.stringify({ error: { message: '模型服务错误 ' + response.status } }))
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
