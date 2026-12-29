import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { GO_BASE_URL, GO_DEFAULT_MODEL } from '../shared/model-endpoint.ts'
import { TeamError } from '../shared/team.ts'
import type { Accounts, Principal } from './accounts.ts'
import { json, Limits, parse, readJson, respondError, TRANSFER_TIMEOUT } from './http.ts'
import { officialResponse, upstreamFailure } from './official-response.ts'
import type { OfficialSettings } from './official-settings.ts'

// Accept only chat parameters. Text, images and tool schemas are opaque model
// input; routing, identity, provider options and headers are never client data.
const completion = z.strictObject({
  model: z.literal(GO_DEFAULT_MODEL), messages: z.array(z.unknown()).min(1),
  stream: z.boolean().optional(), stream_options: z.strictObject({ include_usage: z.boolean() }).optional(),
  tools: z.array(z.unknown()).optional(), tool_choice: z.unknown().optional(), parallel_tool_calls: z.boolean().optional(),
  thinking: z.strictObject({ type: z.enum(['enabled', 'disabled']) }).optional(), reasoning_effort: z.string().optional(),
  max_tokens: z.int().positive().optional(), max_completion_tokens: z.int().positive().optional(),
  temperature: z.number().optional(), top_p: z.number().optional(), stop: z.unknown().optional(),
  frequency_penalty: z.number().optional(), presence_penalty: z.number().optional(), response_format: z.unknown().optional(),
  seed: z.int().optional(), n: z.literal(1).optional(), store: z.literal(false).optional(),
})
const sessionId = z.string().regex(/^(?:[\w-]{43}|[\da-f]{64})$/i)
const unauthorized = () => new TeamError(401, 'unauthenticated', '请重新登录团队账号')
const invalid = () => new TeamError(400, 'invalid_input', '请检查「spark订阅」的请求参数')
type Call = { session: Principal; stop(reason: TeamError): void }

export class OfficialRelay {
  readonly #settings: OfficialSettings
  readonly #accounts: Accounts
  readonly #limits = new Limits()
  readonly #calls = new Set<Call>()
  readonly #salt = randomBytes(32)
  #uploads = 0

  constructor(settings: OfficialSettings, accounts: Accounts) {
    this.#settings = settings
    this.#accounts = accounts
  }

  revoke(session: Principal) {
    for (const call of this.#calls) {
      if (Buffer.from(call.session.hash).equals(session.hash)) call.stop(unauthorized())
    }
  }

  revokeAccount(handle: string) {
    for (const call of this.#calls) if (call.session.handle === handle) call.stop(unauthorized())
  }

  close() {
    for (const call of this.#calls) call.stop(new TeamError(503, 'stopping', '中转服务正在关闭'))
  }

  async route(req: IncomingMessage, res: ServerResponse, session: Principal) {
    if (req.method === 'GET' && req.url === '/v1/official') {
      this.#limits.take('status:' + session.handle, 120)
      return json(res, { available: !!this.#settings.current() })
    }
    if (req.method !== 'POST' || req.url !== '/v1/official/chat/completions') throw invalid()
    this.#limits.take('chat:' + session.handle, 60)
    // A request may contain multiple images. Bound simultaneous uploads
    // separately from long-lived response streams and from normal team traffic.
    if (this.#uploads >= 4 || this.#calls.size >= 16 ||
      [...this.#calls].filter(call => call.session.handle === session.handle).length >= 3) {
      throw new TeamError(429, 'official_busy', 'spark订阅请求较多，请稍后重试')
    }

    const controller = new AbortController()
    const { signal } = controller
    const disconnected = () => controller.abort()
    const stop = (reason: TeamError) => {
      if (signal.aborted) return
      controller.abort()
      if (res.headersSent) return res.destroy()
      if (!req.complete) {
        res.shouldKeepAlive = false
        res.once('finish', () => req.destroy())
      }
      respondError(res, reason)
    }
    const call = { session, stop }
    this.#calls.add(call)
    res.once('close', disconnected)
    const deadline = setTimeout(() => stop(upstreamFailure()), TRANSFER_TIMEOUT).unref()
    try {
      const { response, key } = await this.#start(req, session, signal)
      await officialResponse(response, res, key, signal)
    } catch (error) {
      if (signal.aborted) return
      if (res.headersSent) res.destroy()
      else throw error
    } finally {
      clearTimeout(deadline)
      res.off('close', disconnected)
      this.#calls.delete(call)
    }
  }

  async #start(req: IncomingMessage, session: Principal, signal: AbortSignal) {
    this.#uploads++
    try {
      const hint = req.headers['x-opencode-session']
      const id = hint === undefined ? randomUUID() : parse(sessionId, hint)
      const opaque = createHmac('sha256', this.#salt).update(JSON.stringify([session.handle, id])).digest('base64url')
      const input = parse(completion, await readJson(req, 32 * 1024 * 1024), '请检查「spark订阅」的模型与请求参数')
      // Re-encode the parsed object so conflicting duplicate keys cannot be
      // interpreted differently by the upstream parser.
      let body
      try { body = JSON.stringify(input) } catch { throw invalid() }
      if (body.includes(req.headers.authorization!.slice(7))) throw invalid()
      signal.throwIfAborted()
      if (!this.#accounts.active(session)) throw unauthorized()
      const key = this.#settings.current()
      if (!key) throw new TeamError(503, 'official_missing', 'spark订阅尚未就绪，请联系管理员')
      const response = await fetch(GO_BASE_URL + '/chat/completions', {
        method: 'POST', redirect: 'error', credentials: 'omit', signal, body,
        headers: {
          'content-type': 'application/json', authorization: 'Bearer ' + key,
          'user-agent': 'spark-harness', 'x-opencode-session': opaque,
        },
      }).catch(() => { throw upstreamFailure() })
      return { response, key }
    } finally { this.#uploads-- }
  }
}
