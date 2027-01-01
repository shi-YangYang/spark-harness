import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage } from 'node:http'
import { TeamError, type TeamClient } from '../shared/team.ts'
import type { OpenBrowser } from './dingtalk-browser.ts'

const path = '/dingtalk/callback'
const provider = 'https://login.dingtalk.com/oauth2/auth?'
const identifier = /^[a-zA-Z0-9._~-]{1,128}$/
const errors = {
  dingtalk_disabled: [403, '钉钉登录未开启，请使用账号密码登录'],
  dingtalk_browser: [503, '无法打开钉钉授权页，请检查默认浏览器或使用账号密码登录'],
  dingtalk_redirect: [502, '钉钉登录地址与团队中转不匹配，请联系管理员'],
  dingtalk_expired: [410, '钉钉登录已超时或失效，请重试'],
  dingtalk_cancelled: [409, '已取消钉钉登录'],
  dingtalk_denied: [403, '未同意钉钉授权，请重试或使用账号密码登录'],
  dingtalk_failed: [403, '钉钉授权未完成，请重试或使用账号密码登录'],
  account_disabled: [403, '账号已停用，请联系管理员'],
  busy: [429, '登录请求较多，请稍后重试'],
  unreachable: [503, '无法连接中转服务，请检查网络后重试'],
} as const

function failure(code: keyof typeof errors) {
  const [status, message] = errors[code]
  return new TeamError(status, code, message)
}

// Rebuild the exact outbound target; do not pass through authority, path, extra
// parameters, alternate scopes, fragments or arbitrary values from a relay.
function authorizationUrl(relay: string, address: string, state: string) {
  const origin = new URL(relay)
  const url = URL.parse(address)
  const query = url?.searchParams
  const client = query?.get('client_id')
  const corp = query?.get('corpId')
  const redirect = origin.origin + '/v1/auth/dingtalk/callback'
  if (!url || !address.startsWith(provider) || address.includes('#') || !query || query.size !== 7 ||
      origin.protocol !== 'https:' || origin.pathname !== '/' || query.get('redirect_uri') !== redirect ||
      query.get('state') !== state || query.get('response_type') !== 'code' ||
      query.get('scope') !== 'openid corpid' || query.get('prompt') !== 'consent' ||
      !client || !identifier.test(client) || !corp || !identifier.test(corp)) {
    throw failure('dingtalk_redirect')
  }
  return provider + new URLSearchParams({
    client_id: client, redirect_uri: redirect, response_type: 'code', scope: 'openid corpid',
    prompt: 'consent', corpId: corp, state,
  }).toString().replaceAll('+', '%20')
}

type Callback = { ticket: string } | { error: keyof typeof errors }

function callback(req: IncomingMessage, state: string): Callback | undefined {
  if (req.method !== 'GET' || !req.url?.startsWith(path + '?') ||
      req.headersDistinct.host?.length !== 1 || req.headers.host !== '127.0.0.1:' + req.socket.localPort) return
  const params = new URLSearchParams(req.url.slice(path.length + 1))
  if (params.size !== 2 || params.get('state') !== state) return
  const ticket = params.get('ticket')
  if (ticket && /^[\w-]{43}$/.test(ticket)) return { ticket }
  const error = params.get('error')
  if (error === 'denied' || error === 'failed' || error === 'expired') return { error: `dingtalk_${error}` }
}

/** Ownership of the temporary listener, verifier, relay transaction and browser
 * handoff stays here. The renderer sees only its own request ID and a result. */
export async function dingTalkLogin(guest: TeamClient, relay: string, open: OpenBrowser, signal: AbortSignal) {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const received = Promise.withResolvers<Callback>()
  let state: string | undefined
  const launcher = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const server = createServer({ maxHeaderSize: 4096, headersTimeout: 5000, requestTimeout: 5000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Connection', 'close')
    const result = !launcher.signal.aborted && state && callback(req, state)
    if (!result) return res.writeHead(400).end()
    launcher.abort()
    // The relay can still reject an already-used ticket. Only Studio confirms sign-in.
    const message = 'ticket' in result ? '已收到钉钉授权' : '钉钉授权未完成'
    res.once('close', () => received.resolve(result))
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end('<!doctype html><html lang="zh-CN"><title>Spark Harness</title><h1>' + message +
        '</h1><p>请返回 Spark Harness 查看登录结果。可以关闭此页面。</p></html>')
  })

  function stopListening() {
    launcher.abort()
    clearTimeout(timer)
    if (!server.listening) return
    server.close()
    server.closeAllConnections()
  }
  function cancelRelay() {
    if (!state) return
    // The relay also enforces expiry if it can no longer be reached.
    void guest.cancelDingTalk(state, verifier).catch(() => {})
    state = undefined
  }
  function cancel() {
    stopListening()
    cancelRelay()
    received.resolve({ error: 'dingtalk_cancelled' })
  }

  try {
    signal.throwIfAborted()
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    server.on('error', () => received.resolve({ error: 'dingtalk_failed' }))
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    const address = server.address()
    if (!address || typeof address === 'string' || address.port < 1024) throw failure('dingtalk_failed')
    // Let an in-flight start finish so a cancelled request can revoke its returned state.
    const transaction = await guest.startDingTalk(address.port, challenge)
    state = transaction.state
    signal.throwIfAborted()
    const url = authorizationUrl(relay, transaction.url, state)
    const lifetime = Math.min(transaction.expiresAt - Date.now(), 300_000)
    if (lifetime <= 0) throw failure('dingtalk_expired')
    timer = setTimeout(() => received.resolve({ error: 'dingtalk_expired' }), lifetime)
    void open(url, launcher.signal).catch(() => {
      if (!launcher.signal.aborted) received.resolve({ error: 'dingtalk_browser' })
    })
    const result = await received.promise
    stopListening()
    signal.throwIfAborted()
    if ('error' in result) throw failure(result.error)
    if (transaction.expiresAt <= Date.now()) throw failure('dingtalk_expired')
    // Do not abandon a response in flight: Social revokes a session if cancellation won.
    const session = await guest.exchangeDingTalk(state, result.ticket, verifier)
    state = undefined
    return session
  } catch (error) {
    if (signal.aborted) throw failure('dingtalk_cancelled')
    // Never forward an untrusted callback, upstream error or opener command line.
    if (error instanceof TeamError && Object.hasOwn(errors, error.code)) throw failure(error.code as keyof typeof errors)
    throw failure('dingtalk_failed')
  } finally {
    signal.removeEventListener('abort', cancel)
    stopListening()
    cancelRelay()
  }
}
