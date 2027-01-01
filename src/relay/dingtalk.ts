import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { TeamError } from '../shared/team.ts'
import type { Accounts, DingTalkIdentity, LoginPlatform } from './accounts.ts'
import { authorizationUrl, verifyIdentity } from './dingtalk-provider.ts'
import { json, Limits, loginPlatform, parse, readJson } from './http.ts'
import { callbackPath, type LoginSettings } from './login.ts'

const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const startInput = z.strictObject({ port: z.int().min(1024).max(65535), challenge: opaque })
const cancelInput = z.strictObject({ state: opaque, verifier: opaque })
const exchangeInput = cancelInput.extend({ ticket: opaque })
const random = () => randomBytes(32).toString('base64url')
const hash = (value: string) => createHash('sha256').update(value).digest('base64url')
const matches = (digest: string, value: string) => timingSafeEqual(Buffer.from(digest), Buffer.from(hash(value)))
const expired = () => new TeamError(410, 'dingtalk_expired', '钉钉登录已过期或取消，请重新登录')
type Pending = {
  port: number; challenge: string; expiresAt: number; timer: NodeJS.Timeout
  request?: AbortController; verified?: { ticketHash: string; identity: DingTalkIdentity }
}

function redirect(res: ServerResponse, port: number, state: string, result: { ticket: string } | { error: string }) {
  const query = new URLSearchParams({ state, ...result })
  res.writeHead(303, { Location: 'http://127.0.0.1:' + port + '/dingtalk/callback?' + query }).end()
}

// DingTalk can send both spellings of one grant. Never pick a winner for
// conflicting aliases or tolerate a repeated parameter, even with equal values.
function authorizationCode(query: URLSearchParams) {
  const authCodes = query.getAll('authCode')
  const codes = query.getAll('code')
  if (authCodes.length > 1 || codes.length > 1) return
  if (authCodes.length && codes.length && authCodes[0] !== codes[0]) return
  return authCodes[0] ?? codes[0]
}

/** A browser knows only the opaque state and one-use ticket. Session credentials
 * are issued by POST to the desktop that generated the challenge, never by GET. */
export class DingTalkLogin {
  readonly #settings: LoginSettings
  readonly #accounts: Accounts
  readonly #pending = new Map<string, Pending>()
  readonly #limits = new Limits()

  constructor(settings: LoginSettings, accounts: Accounts) {
    this.#settings = settings
    this.#accounts = accounts
  }

  #drop(state: string) {
    const pending = this.#pending.get(state)
    if (!pending) return
    clearTimeout(pending.timer)
    pending.request?.abort()
    this.#pending.delete(state)
  }

  clear() {
    for (const state of this.#pending.keys()) this.#drop(state)
  }

  #start(input: z.infer<typeof startInput>) {
    const app = this.#settings.current()
    const ttl = 300_000
    if (this.#pending.size >= 256) throw new TeamError(429, 'busy', '钉钉登录较多，请稍后重试')
    const state = random()
    const expiresAt = Date.now() + ttl
    const timer = setTimeout(() => this.#drop(state), ttl).unref()
    this.#pending.set(state, { ...input, expiresAt, timer })
    return { url: authorizationUrl(app, state), state, expiresAt }
  }

  async #callback(query: URLSearchParams, res: ServerResponse) {
    const states = query.getAll('state')
    const state = states[0]
    const pending = states.length === 1 && this.#pending.get(state)
    if (!pending || pending.request) throw expired()
    const reject = (error: 'denied' | 'failed' | 'expired') => {
      this.#drop(state)
      redirect(res, pending.port, state, { error })
    }
    if (pending.expiresAt <= Date.now()) return reject('expired')
    if (query.has('error')) return reject('denied')
    const code = authorizationCode(query)
    if (!code || !/^[!-~]{1,2048}$/.test(code)) return reject('failed')

    // Claim the callback before the first await. A duplicate must not consume or
    // replace a previously verified ticket, even during an upstream request.
    pending.request = new AbortController()
    const signal = AbortSignal.any([pending.request.signal, AbortSignal.timeout(12_000)])
    let identity: DingTalkIdentity
    try {
      identity = await verifyIdentity(this.#settings.current(), code, signal)
    } catch {
      return reject(pending.request.signal.aborted ? 'expired' : 'failed')
    }
    if (signal.aborted || this.#pending.get(state) !== pending || pending.expiresAt <= Date.now()) return reject('expired')
    const ticket = random()
    pending.verified = { ticketHash: hash(ticket), identity }
    pending.expiresAt = Math.min(pending.expiresAt, Date.now() + 60_000)
    clearTimeout(pending.timer)
    pending.timer = setTimeout(() => this.#drop(state), pending.expiresAt - Date.now()).unref()
    redirect(res, pending.port, state, { ticket })
  }

  #exchange({ state, ticket, verifier }: z.infer<typeof exchangeInput>, platform: LoginPlatform) {
    const pending = this.#pending.get(state)
    if (!pending || pending.expiresAt <= Date.now()) {
      this.#drop(state)
      throw expired()
    }
    if (!pending.verified || !matches(pending.verified.ticketHash, ticket) || !matches(pending.challenge, verifier)) {
      throw new TeamError(403, 'dingtalk_invalid', '钉钉登录凭据无效')
    }
    this.#drop(state)
    this.#settings.current()
    return this.#accounts.enterpriseLogin(pending.verified.identity, platform)
  }

  async route(req: IncomingMessage, res: ServerResponse, url: URL) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const route = req.method + ' ' + url.pathname
    const peer = req.socket.remoteAddress
    if (route === 'GET /v1/auth/methods') {
      this.#limits.take('methods:' + peer, 600)
      return json(res, { password: true, dingtalk: this.#settings.status().dingtalk.enabled })
    }
    if (route === 'GET ' + callbackPath) {
      this.#limits.take('callback:' + peer, 120)
      return this.#callback(url.searchParams, res)
    }
    this.#limits.take('auth:' + peer, 180)
    switch (route) {
      case 'POST /v1/auth/dingtalk/start':
        this.#limits.take('start:' + peer, 60)
        return json(res, this.#start(parse(startInput, await readJson(req))))
      case 'POST /v1/auth/dingtalk/cancel': {
        const { state, verifier } = parse(cancelInput, await readJson(req))
        const pending = this.#pending.get(state)
        if (pending && matches(pending.challenge, verifier)) this.#drop(state)
        return json(res, { ok: true })
      }
      case 'POST /v1/auth/dingtalk/exchange':
        return json(res, this.#exchange(parse(exchangeInput, await readJson(req)), loginPlatform(req)))
      default:
        throw new TeamError(404, 'not_found', '接口不存在')
    }
  }
}
