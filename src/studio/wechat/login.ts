import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { WechatLogin, WechatLoginState, WechatStatusQuery } from '../../shared/studio.ts'
import { installedWechat, useWechat, type WechatClient, type WechatRuntime } from './native.ts'

export type { WechatRuntime }

// Host-only capability. Never register a raw command runner, path or credential as a tool or route.
export interface WechatSession {
  readonly revision: string
  readonly storageKey: string
  readonly directory: string
  readonly signal: AbortSignal
  run(args: readonly string[], signal?: AbortSignal, check?: () => void): Promise<unknown>
}

type Attempt = {
  id: string
  owner: LoginOwner
  stop: AbortController
  session?: WechatSession
  verify?: () => Promise<void>
  expiresAt?: number
}
type LoginOwner = { signal: AbortSignal; relay: string; handle?: string }
type Owner = () => LoginOwner | undefined
const seconds = 180
const unavailable = () => new Error('微信操作未完成。')

function online(status: Record<string, unknown>) {
  return status.authenticated === true && status.connection === 'online'
}

// Arguments are constructed by the host's typed readers and approved outbox only.
// No caller can switch the server, credentials, local profile or account.
function allowed([group, action, ...args]: readonly string[]) {
  const known = ['chats', 'contacts', 'groups'].includes(group) && ['list', 'find', 'get'].includes(action)
    || group === 'groups' && action === 'members' && args[0] === 'list'
    || group === 'messages' && ['list', 'get', 'media', 'send'].includes(action)
  return known && !args.some(arg =>
    /^--(?:server|server-name|server-config|config|data-dir|token-file|token-stdin|account|local-profile|listen|network-listen|tls-cert-file|tls-key-file|ca-cert-file)(?:=|$)/.test(arg))
}

export function createWechatLogin(runtime: WechatRuntime | undefined, owner: Owner, notify?: () => void) {
  if (runtime && installedWechat(runtime)) return new WechatConnection(runtime, owner, notify)
}

export class WechatConnection implements WechatLogin {
  readonly #runtime: WechatRuntime
  readonly #owner: Owner
  readonly #notify?: () => void
  readonly #waiters = new Set<() => void>()
  // A delayed read or cancellation must never apply to a later scan, even across owner changes.
  readonly #usedAttempts = new Set<string>()
  #active?: Attempt
  #state: WechatLoginState = { status: 'signed-out' }
  #drain = Promise.resolve()
  #closed = false

  constructor(runtime: WechatRuntime, owner: Owner, notify?: () => void) {
    this.#runtime = runtime
    this.#owner = owner
    this.#notify = notify
  }

  get connected() { return !!this.#active?.session }

  session() { return this.#active?.session }

  #transition(state: WechatLoginState) {
    this.#state = state
    for (const wake of this.#waiters) wake()
  }

  async status({ attempt, phase, immediate }: WechatStatusQuery = {}, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const job = this.#active
    if (job?.expiresAt && Date.now() >= job.expiresAt) this.#end(job, 'expired')
    else if (!immediate && job && job.id === attempt && this.#state.status === phase) {
      // Only the originating view waits. Closing its request never cancels the scan itself.
      await new Promise<void>(resolve => {
        const wake = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', wake)
          this.#waiters.delete(wake)
          resolve()
        }
        const timer = setTimeout(wake, 7000)
        this.#waiters.add(wake)
        signal?.addEventListener('abort', wake, { once: true })
      })
    } else await job?.verify?.()
    signal?.throwIfAborted()
    return this.#state
  }

  start(attempt: string = randomUUID()) {
    const owner = this.#owner()
    if (this.#closed || !owner || owner.signal.aborted) throw unavailable()
    if (this.#state.status === 'connected') return this.#state
    if (this.#active || this.#usedAttempts.has(attempt)) throw unavailable()
    const job = { id: attempt, owner, stop: new AbortController() }
    this.#usedAttempts.add(attempt)
    this.#active = job
    this.#transition({ status: 'starting', attempt: job.id })
    owner.signal.addEventListener('abort', () => this.#end(job, 'signed-out'), { once: true, signal: job.stop.signal })
    const lost = () => this.#end(job, 'failed')
    // Wait for the old daemon and files to leave before opening an entirely new one.
    this.#drain = this.#drain.then(() => useWechat(this.#runtime, job.stop.signal, lost,
      client => this.#login(job, client).catch(lost))).catch(lost)
    return this.#state
  }

  cancel(attempt: string) {
    const job = this.#active
    if (job?.id === attempt && !job.session) this.#end(job, 'signed-out')
    return this.#state
  }

  logout(revision: string) {
    const job = this.#active
    if (job?.session?.revision === revision) this.#end(job, 'signed-out')
    return this.#state
  }

  close() {
    this.#closed = true
    if (this.#active) this.#end(this.#active, 'signed-out')
    return this.#drain
  }

  #end(job: Attempt, status: 'signed-out' | 'failed' | 'expired') {
    if (job !== this.#active) return
    this.#active = undefined
    this.#transition({ status: status === 'failed' && job.session ? 'disconnected' : status })
    job.stop.abort()
    if (job.session) this.#notify?.()
  }

  async #login(job: Attempt, client: WechatClient) {
    const { signal } = job.stop
    signal.throwIfAborted()
    const expiresAt = job.expiresAt = Date.now() + seconds * 1000
    const expired = () => this.#end(job, 'expired')
    const timer = setTimeout(expired, seconds * 1000)
    const scanned = () => {
      if (!signal.aborted && this.#state.status !== 'scanned') this.#transition({ status: 'scanned', attempt: job.id })
    }
    let status
    try {
      const result = await client.login(seconds, {
        scanned,
        qr: qrPng => {
          if (!signal.aborted && this.#state.status === 'starting') {
            this.#transition({ status: 'waiting', attempt: job.id, qrPng, expiresAt })
          }
        },
      })
      if (result === 'expired') return expired()
      scanned()
      // A successful QR operation is not yet an authenticated online account.
      const deadline = Date.now() + 20_000
      for (;;) {
        status = await client.status()
        signal.throwIfAborted()
        if (Date.now() >= expiresAt) return expired()
        if (online(status)) break
        if (Date.now() >= deadline) throw unavailable()
        await delay(500, undefined, { signal })
      }
    } finally {
      clearTimeout(timer)
    }
    job.expiresAt = undefined
    await this.#connected(job, client, status.ownUsername)
  }

  async #connected(job: Attempt, client: WechatClient, identity: unknown) {
    if (typeof identity !== 'string' || !identity.trim() || !identity.isWellFormed()) throw unavailable()
    const { signal } = job.stop
    const revision = randomUUID()
    // Persist only an opaque namespace. A local owner without a team login is distinct from every team account.
    const { relay, handle } = job.owner
    const storageKey = createHash('sha256').update(JSON.stringify([handle ? relay : null, handle, identity])).digest('hex')
    let timer: NodeJS.Timeout | undefined
    let checking: Promise<void> | undefined
    const schedule = () => {
      clearTimeout(timer)
      if (!signal.aborted) timer = setTimeout(() => void verify(), 15_000)
    }
    const verify = () => checking ??= client.status().then(current => {
      if (!online(current) || current.ownUsername !== identity) this.#end(job, 'failed')
    }).catch(() => this.#end(job, 'failed')).finally(() => {
      checking = undefined
      schedule()
    })
    job.verify = verify
    job.session = {
      revision, storageKey, signal, directory: client.directory,
      async run(input, caller, check) {
        const args = [...input]
        if (!allowed(args)) throw unavailable()
        const request = caller ? AbortSignal.any([signal, caller]) : signal
        request.throwIfAborted()
        await verify()
        request.throwIfAborted()
        check?.()
        const reply = await client.run(args, request).catch(() => undefined)
        request.throwIfAborted()
        // Do not accept a poll that predates completion of this command.
        if (checking) await checking
        request.throwIfAborted()
        await verify()
        request.throwIfAborted()
        if (reply === undefined) throw unavailable()
        return reply
      },
    }
    this.#transition({ status: 'connected', revision })
    schedule()
    this.#notify?.()
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    clearTimeout(timer)
  }
}
