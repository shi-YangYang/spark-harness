import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { GO_DEFAULT_MODEL } from '../shared/model-endpoint.ts'
import type { ModelApiState } from '../shared/studio.ts'
import { TeamError, type TeamClient } from '../shared/team.ts'
import { readBody } from './http.ts'

type Status = ModelApiState['official']['status']

// Only the local gateway reserves 503 for a confirmed missing subscription.
export function officialFailure(status?: number) {
  if (status === 401) return new TeamError(401, 'official_login', '请先登录 Spark 再使用「spark订阅」')
  if (status === 402) return new TeamError(402, 'official_balance', 'spark订阅额度不足，请联系管理员')
  if (status === 429) return new TeamError(429, 'official_limited', 'spark订阅请求较多，请稍后重试')
  if (status === 503) return new TeamError(503, 'official_missing', 'spark订阅尚未开通，请联系管理员')
  return new TeamError(502, 'official_unavailable', 'spark订阅暂时不可用，请稍后重试或联系管理员')
}

export function officialError(status: Status = 'unavailable') {
  return officialFailure(status === 'signed-out' ? 401 : status === 'missing' ? 503 : 502)
}

// pi-ai renders HTTP errors as status + JSON and transport errors with their internal cause.
// Translate provider failures only, not tool, context or cancellation diagnostics.
const providerFailures = new Set([
  'AUTH', 'QUOTA', 'RATE_LIMIT', 'SERVER', 'PI_AI_ERROR', 'INVALID_REQUEST',
  'TRANSPORT', 'TIMEOUT', 'STREAM_CLOSED', 'EMPTY_RESPONSE',
])

export async function* officialStream(stream: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
  for await (const chunk of stream) {
    if (chunk.type !== 'finish' || chunk.reason.kind !== 'error' || !providerFailures.has(chunk.reason.failure.code)) {
      yield chunk
      continue
    }
    const { failure } = chunk.reason
    const { message, code: reason } = officialFailure(failure.status)
    // turn/end persists the provider's machine code. Keep the original login code
    // (native chat masks AUTH) and tag only failures of this managed route.
    const code = reason === 'official_login' ? 'SPARK_OFFICIAL_LOGIN_REQUIRED' : 'SPARK_' + reason.toUpperCase()
    yield { ...chunk, reason: { ...chunk.reason, failure: { ...failure, code, message } } }
  }
}

/** A login owns its own availability snapshot, uploads and live response streams. */
export class OfficialSession {
  readonly id = randomUUID()
  readonly signal: AbortSignal
  readonly #client: TeamClient
  readonly #notify: () => void
  #status?: Status
  #checking?: Promise<void>
  #probeEpoch = 0

  constructor(client: TeamClient, signal: AbortSignal, notify: () => void) {
    this.#client = client
    this.signal = signal
    this.#notify = notify
  }

  get status(): Status { return this.#status ?? 'unavailable' }
  get probeEpoch() { return this.#probeEpoch }

  // Only the first use of the default needs a lookup. Mobile and desktop snapshots never poll.
  get configured() {
    if (!this.#status) void this.refresh()
    return this.status === 'configured'
  }

  #update(status: Status) {
    if (this.signal.aborted || this.#status === status) return
    this.#status = status
    this.#notify()
  }

  // A change or reconnect supersedes reads started before it. Leave unused subscriptions lazy.
  invalidate() {
    if (this.signal.aborted || (!this.#checking && !this.#status)) return
    // A rotation can leave availability unchanged. Expire only this login's probe,
    // without touching model edit revisions or aborting active chat streams.
    if (this.#status === 'configured') {
      this.#probeEpoch++
      this.#notify()
    }
    this.#checking = undefined
    void this.refresh()
  }

  refresh() {
    if (this.#checking) return this.#checking
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(3000)])
    const pending: Promise<void> = this.#client.officialStatus(signal).then(
      ({ available }): Status => available ? 'configured' : 'missing',
      (error): Status => error instanceof TeamError && error.status === 401 ? 'signed-out' : 'unavailable',
    ).then(status => {
      if (this.#checking !== pending) return this.#checking
      this.#checking = undefined
      // A failed lookup does not revoke the last confirmed configuration.
      if (status === 'unavailable' && this.#status === 'configured') return
      this.#update(status)
    })
    return this.#checking = pending
  }

  // Never gate real turns on a cached negative: an administrator may have just enabled access.
  async complete(req: IncomingMessage, lifetime: AbortSignal) {
    const signal = AbortSignal.any([lifetime, this.signal])
    const body = await readBody(req, 32 * 1024 * 1024)
    if (!body || typeof body !== 'object' || Reflect.get(body, 'model') !== GO_DEFAULT_MODEL) {
      throw new TeamError(400, 'unknown_model', 'spark订阅仅支持 ' + GO_DEFAULT_MODEL)
    }
    signal.throwIfAborted()
    const session = req.headers['x-opencode-session']
    const response = await this.#client.officialCompletion(body, typeof session === 'string' ? session : undefined, signal)
    signal.throwIfAborted()
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (response.status !== 200 || !response.body || (type !== 'text/event-stream' && type !== 'application/json')) {
      await response.body?.cancel()
      if (response.status === 401) {
        this.#checking = undefined
        this.#update('signed-out')
      } else if (response.status === 503) {
        // A proxy outage can also return 503. Verify configuration without replaying the request.
        await this.refresh()
        signal.throwIfAborted()
        throw officialError(this.status)
      }
      throw officialFailure(response.status)
    }
    this.#checking = undefined
    this.#update('configured')
    return { type, body: response.body, signal }
  }
}
