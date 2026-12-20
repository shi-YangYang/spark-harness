import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import {
  MOBILE_DEVICES, MOBILE_LIFETIME, mobileChannel, mobileComputer, mobileConnect, mobileEnvelope,
  mobileHeader, mobileOpen, type MobileChannel, type MobileEnvelope,
} from '../shared/mobile-wire.ts'
import { TeamError } from '../shared/team.ts'
import { loginKey, type Accounts, type Principal } from './accounts.ts'
import { json, parse, respondError } from './http.ts'

const pollMs = 10_000
const computerGrace = 6_000
const phoneLease = 45_000
const discoveryLease = 12_000 // Android checks for computers every five seconds until connected.
const offline = () => new TeamError(410, 'computer_offline', '这台电脑已断开，请重新选择')
const disconnected = () => new TeamError(410, 'channel_closed', '手机连接已结束，请重新连接')
const expired = () => new TeamError(408, 'request_expired', '请求已超时，请先检查电脑上的结果')
const unauthorized = () => new TeamError(401, 'unauthenticated', '请重新登录团队账号')
const busy = () => new TeamError(429, 'mobile_busy', '同时连接或请求过多，请稍后再试')
const stale = () => new TeamError(409, 'mobile_stale', '请求已失效')
const same = (a: Principal, b: Principal) => a.handle === b.handle && Buffer.from(a.hash).equals(b.hash)

type Phone = { session: Principal; publicKey: string; until: number }
type Call = { response: ServerResponse; envelope: MobileEnvelope; state: 'queued' | 'offered' | 'claimed' }
type Computer = {
  id: string; name: string; publicKey: string; session: Principal; ready: boolean; until: number
  phones: Map<string, Phone>; calls: Map<string, Call>; seen: Map<string, number>
  poll?: { response: ServerResponse; until: number }; changed: boolean; timer?: NodeJS.Timeout
}

/** One process, no durable work queue. A closed connection never gets its old
 * registration back, even if the same account immediately signs in again. */
export class MobileRelay {
  readonly #accounts: Accounts
  readonly #computers = new Map<string, Computer>()
  readonly #discovering = new Map<string, { handle: string; until: number; timer: NodeJS.Timeout }>()
  #pending = 0

  constructor(accounts: Accounts) {
    this.#accounts = accounts
  }

  #mine(handle: string) {
    return [...this.#computers.values()].filter(pc => pc.session.handle === handle)
  }

  #forgetDiscovery(key: string) {
    clearTimeout(this.#discovering.get(key)?.timer)
    this.#discovering.delete(key)
  }

  #discover(session: Principal) {
    const key = loginKey(session)
    this.#forgetDiscovery(key)
    this.#discovering.set(key, {
      handle: session.handle, until: Date.now() + discoveryLease,
      timer: setTimeout(() => this.#discovering.delete(key), discoveryLease).unref(),
    })
  }

  // Observe leases without polling, pruning, renewing, or authorizing either endpoint.
  onlineLogins(handle: string, valid: ReadonlySet<string>, now: number) {
    const online = new Set<string>()
    for (const key of valid) {
      if ((this.#discovering.get(key)?.until ?? 0) > now) online.add(key)
    }
    for (const pc of this.#mine(handle)) {
      const key = loginKey(pc.session)
      if (!pc.ready || pc.until <= now || !valid.has(key)) continue
      online.add(key)
      for (const phone of pc.phones.values()) {
        if (phone.until > now) online.add(loginKey(phone.session))
      }
    }
    return online
  }

  #finish(pc: Computer, call: Call, result: TeamError | MobileEnvelope) {
    pc.calls.delete(call.envelope.requestId)
    this.#pending--
    if (result instanceof TeamError) {
      pc.changed = true
      respondError(call.response, result)
    } else json(call.response, result)
  }

  #disconnect(pc: Computer, channelId: string, reason: TeamError) {
    pc.phones.delete(channelId)
    pc.changed = true
    for (const call of pc.calls.values()) {
      if (call.envelope.channelId === channelId) this.#finish(pc, call, reason)
    }
  }

  #drop(pc: Computer, reason: TeamError, peers = reason) {
    this.#computers.delete(pc.id)
    clearTimeout(pc.timer)
    if (pc.poll) respondError(pc.poll.response, reason)
    for (const call of pc.calls.values()) this.#finish(pc, call, peers)
    pc.phones.clear()
    pc.seen.clear()
  }

  revoke(session: Principal) {
    this.#forgetDiscovery(loginKey(session))
    for (const pc of this.#mine(session.handle)) {
      if (same(pc.session, session)) this.#drop(pc, unauthorized(), offline())
      else {
        for (const [id, phone] of pc.phones) {
          if (same(phone.session, session)) this.#disconnect(pc, id, unauthorized())
        }
        this.#flush(pc)
      }
    }
  }

  revokeAccount(handle: string) {
    for (const [key, item] of this.#discovering) if (item.handle === handle) this.#forgetDiscovery(key)
    for (const pc of this.#mine(handle)) this.#drop(pc, unauthorized())
  }

  close() {
    for (const key of this.#discovering.keys()) this.#forgetDiscovery(key)
    for (const pc of this.#computers.values()) {
      if (pc.poll) pc.poll.response.shouldKeepAlive = false
      for (const call of pc.calls.values()) call.response.shouldKeepAlive = false
      this.#drop(pc, new TeamError(503, 'stopping', '中转服务正在关闭'))
    }
  }

  // Do not infer either party's authority from the most recent poll. Re-check
  // both sessions before delivery, claim and reply, including expiry during a wait.
  #prune(pc: Computer) {
    if (!this.#accounts.active(pc.session)) return this.#drop(pc, unauthorized(), offline())
    if (pc.until <= Date.now()) return this.#drop(pc, offline())
    for (const [id, phone] of pc.phones) {
      if (!this.#accounts.active(phone.session)) this.#disconnect(pc, id, unauthorized())
      else if (phone.until <= Date.now()) this.#disconnect(pc, id, disconnected())
    }
    for (const call of pc.calls.values()) {
      if (call.response.destroyed || call.envelope.expiresAt <= Date.now()) this.#finish(pc, call, expired())
    }
    for (const [id, until] of pc.seen) if (until <= Date.now()) pc.seen.delete(id)
  }

  #flush(pc: Computer) {
    if (!this.#computers.has(pc.id)) return
    const now = Date.now()
    const queued = Array.from(pc.calls.values()).find(call => call.state === 'queued')
    if (pc.poll && (queued || pc.changed || pc.poll.until <= now)) {
      const { response } = pc.poll
      pc.poll = undefined
      pc.changed = false
      pc.until = now + computerGrace
      if (queued) queued.state = 'offered'
      json(response, {
        connections: pc.phones.size, active: [...pc.calls.keys()],
        request: queued ? { publicKey: pc.phones.get(queued.envelope.channelId)!.publicKey, envelope: queued.envelope } : null,
      })
    }
    // One bounded timer per computer, including during the gap between polls.
    clearTimeout(pc.timer)
    const until = Math.min(pc.until, pc.poll?.until ?? Infinity,
      ...Array.from(pc.phones.values(), phone => phone.until),
      ...Array.from(pc.calls.values(), call => call.envelope.expiresAt))
    pc.timer = setTimeout(() => {
      try {
        this.#prune(pc)
        this.#flush(pc)
      } catch { this.#drop(pc, offline()) }
    }, Math.max(1, until - now)).unref()
  }

  route(session: Principal, route: string, body: unknown, res: ServerResponse) {
    if (res.destroyed) return
    const peers = this.#mine(session.handle)
    for (const pc of peers) this.#prune(pc)
    const devices = peers.filter(pc => this.#computers.has(pc.id))
    const computer = (id: string, host: boolean) => {
      const pc = devices.find(pc => pc.id === id)
      if (!pc || same(pc.session, session) !== host || (!host && !pc.ready)) throw offline()
      return pc
    }
    const channel = ({ computerId, channelId }: MobileChannel) => {
      const pc = computer(computerId, false)
      const phone = pc.phones.get(channelId)
      if (!phone || !same(phone.session, session)) throw disconnected()
      phone.until = Date.now() + phoneLease
      return pc
    }

    try {
      switch (route) {
        case 'GET /v1/mobile/computers':
          // A manual refresh while connected must not outlive an explicit disconnect.
          if (!devices.some(pc => [...pc.phones.values()].some(phone => same(phone.session, session)))) this.#discover(session)
          return json(res, { computers: devices.filter(pc => pc.ready && !same(pc.session, session))
            .map(({ id, name }) => ({ id, name })) })
        case 'POST /v1/mobile/open': {
          if (session.platform === 'Android') throw new TeamError(403, 'desktop_only', '请在电脑上开启工作台')
          const input = parse(mobileOpen, body)
          const old = devices.find(pc => same(pc.session, session))
          if (old) this.#drop(old, offline())
          else if (devices.length >= MOBILE_DEVICES || this.#computers.size >= 512) throw busy()
          const pc: Computer = {
            ...input, id: randomUUID(), session, ready: false, until: Date.now() + computerGrace,
            phones: new Map(), calls: new Map(), seen: new Map(), changed: true,
          }
          this.#computers.set(pc.id, pc)
          this.#flush(pc)
          return json(res, { computerId: pc.id })
        }
        case 'POST /v1/mobile/poll': {
          const pc = computer(parse(mobileComputer, body).computerId, true)
          if (pc.poll) throw new TeamError(409, 'already_polling', '电脑已在等待下一条请求')
          pc.ready = true
          pc.poll = { response: res, until: Date.now() + pollMs }
          pc.until = pc.poll.until + computerGrace
          res.once('close', () => {
            if (pc.poll?.response === res && this.#computers.has(pc.id)) this.#drop(pc, offline())
          })
          return
        }
        case 'POST /v1/mobile/close':
          this.#drop(computer(parse(mobileComputer, body).computerId, true), offline())
          return json(res, { ok: true })
        case 'POST /v1/mobile/connect': {
          if (session.platform !== 'Android') throw offline()
          const { computerId, publicKey } = parse(mobileConnect, body)
          const pc = computer(computerId, false)
          if (pc.phones.size >= MOBILE_DEVICES && !Array.from(pc.phones.values()).some(p => same(p.session, session))) throw busy()
          // Switching computers invalidates the old route, never retargets its queue.
          for (const other of devices) {
            for (const [id, phone] of other.phones) {
              if (same(phone.session, session)) this.#disconnect(other, id, disconnected())
            }
          }
          const channelId = randomUUID()
          this.#forgetDiscovery(loginKey(session))
          pc.phones.set(channelId, { session, publicKey, until: Date.now() + phoneLease })
          pc.changed = true
          return json(res, { channelId, publicKey: pc.publicKey, serverTime: Date.now() })
        }
        case 'POST /v1/mobile/pulse':
          channel(parse(mobileChannel, body))
          return json(res, { serverTime: Date.now() })
        case 'POST /v1/mobile/disconnect': {
          const input = parse(mobileChannel, body)
          this.#disconnect(channel(input), input.channelId, disconnected())
          return json(res, { ok: true })
        }
        case 'POST /v1/mobile/call': {
          const envelope = parse(mobileEnvelope, body)
          const pc = channel(envelope)
          const { requestId, expiresAt } = envelope
          if (expiresAt <= Date.now() || expiresAt > Date.now() + MOBILE_LIFETIME) throw expired()
          if (pc.seen.has(requestId)) throw new TeamError(409, 'duplicate_request', '请求已提交，请先检查结果')
          if (pc.calls.size >= MOBILE_DEVICES || this.#pending >= 128 || pc.seen.size >= 256) throw busy()
          pc.seen.set(requestId, expiresAt)
          this.#pending++
          const call: Call = { response: res, envelope, state: 'queued' }
          pc.calls.set(requestId, call)
          res.once('close', () => {
            if (pc.calls.get(requestId) !== call) return
            this.#finish(pc, call, stale())
            this.#flush(pc)
          })
          return
        }
        case 'POST /v1/mobile/cancel': {
          const input = parse(mobileHeader, body)
          const pc = channel(input)
          const call = pc.calls.get(input.requestId)
          if (call && call.envelope.channelId === input.channelId && call.envelope.expiresAt === input.expiresAt) {
            this.#finish(pc, call, stale())
          } else if (!pc.seen.has(input.requestId) && input.expiresAt > Date.now() && input.expiresAt <= Date.now() + MOBILE_LIFETIME) {
            // Cancellation may reach the relay before the original POST.
            if (pc.seen.size >= 256) throw busy()
            pc.seen.set(input.requestId, input.expiresAt)
          }
          return json(res, { ok: true })
        }
        case 'POST /v1/mobile/claim':
        case 'POST /v1/mobile/reply': {
          const reply = route.endsWith('/reply') ? parse(mobileEnvelope, body) : undefined
          const input = reply ?? parse(mobileHeader, body)
          const pc = computer(input.computerId, true)
          const call = pc.calls.get(input.requestId)
          if (!call || call.envelope.channelId !== input.channelId || call.envelope.expiresAt !== input.expiresAt ||
            call.response.destroyed || input.expiresAt <= Date.now()) throw stale()
          if (reply) {
            if (call.state !== 'claimed') throw stale()
            this.#finish(pc, call, reply)
            return json(res, { ok: true })
          }
          if (call.state !== 'offered') throw stale()
          call.state = 'claimed'
          return json(res, { serverTime: Date.now() })
        }
        default:
          throw new TeamError(404, 'not_found', '接口不存在')
      }
    } finally {
      for (const pc of devices) this.#flush(pc)
    }
  }
}
