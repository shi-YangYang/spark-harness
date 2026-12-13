import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../shared/database.ts'
import type { StudioApi, TeamState } from '../shared/studio.ts'
import {
  TeamClient, TeamError, accessChanged, accessUnsupported, askDenied, type ConnectionState, type Credentials, type PendingMessage,
  type Registration, type Session, type Snapshot, type User
} from '../shared/team.ts'
import { completedExchanges } from './agent-history.ts'
import { startAnswer, type UnfinishedAnswer } from './answer-job.ts'
import type { Responder } from './responder.ts'

type Options = {
  db: DatabaseSync
  relay: string
  notify: () => void
  respond: Responder
}

type Peer = Pick<StudioApi['history'][0], 'peer' | 'friendshipId'>
type Account = {
  user: User
  client: TeamClient
  status: ConnectionState
  snapshot: Snapshot | null
  stop: () => void
  error: string | null
  pending: Map<number, PendingMessage>
  grants: Map<string, { through: number; revision: number }>
  unfinished: Map<number, UnfinishedAnswer>
  enabling: Map<string, symbol>
  changingAccess: Set<string>
  chatAccess: AbortController
  refresh?: Promise<void>
  dirty: boolean
  retry?: NodeJS.Timeout
  retryDelay: number
  job?: ReturnType<typeof startAnswer>
  attempts: number[]
  cooldown?: NodeJS.Timeout
}

const ok = { ok: true } as const
const stale = () => new TeamError(409, 'session_changed', '团队登录状态已变化')
const changed = () => new TeamError(409, 'friendship_changed', '好友关系已变化，请重新打开会话')

/** Remote tokens live only in this local store; the browser sees TeamState, not Account. */
export class Social {
  readonly #db: DatabaseSync
  readonly #relay: string
  readonly #notify: Options['notify']
  readonly #respond: Options['respond']
  readonly #guest: TeamClient
  #account?: Account
  #closed = false
  #signingIn = false
  #expired = false

  constructor({ db, relay, notify, respond }: Options) {
    this.#db = db
    this.#guest = new TeamClient(relay)
    this.#relay = new URL(relay).href.replace(/\/$/, '')
    this.#notify = notify
    this.#respond = respond
    db.exec(`
      CREATE TABLE IF NOT EXISTS local_team (
        relay TEXT PRIMARY KEY, handle TEXT NOT NULL, displayName TEXT NOT NULL, token TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS local_grants (
        relay TEXT NOT NULL, owner TEXT NOT NULL, friendshipId TEXT NOT NULL, through INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (relay, owner, friendshipId)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS local_manual_claims (
        relay TEXT NOT NULL, owner TEXT NOT NULL, friendshipId TEXT NOT NULL, messageId INTEGER NOT NULL,
        PRIMARY KEY (relay, owner, friendshipId, messageId),
        FOREIGN KEY (relay, owner, friendshipId) REFERENCES local_grants ON DELETE CASCADE
      ) STRICT;
    `)
    // Existing grants are valid only for a friendship that has never had its access revoked.
    if (!db.prepare("SELECT 1 FROM pragma_table_info('local_grants') WHERE name = 'revision'").get()) {
      db.exec('ALTER TABLE local_grants ADD COLUMN revision INTEGER NOT NULL DEFAULT 0')
    }
    const saved = db.prepare('SELECT handle, displayName, token FROM local_team WHERE relay = ?')
      .get(this.#relay) as (User & { token: string }) | undefined
    if (saved) {
      const { token, ...user } = saved
      this.#attach({ token, user })
    }
  }

  get relay() { return this.#relay }

  get status(): TeamState['status'] {
    return this.#account?.status ?? (this.#expired ? 'expired' : 'signed-out')
  }

  state(): TeamState {
    const s = this.#account
    const pendingByFriend: TeamState['pendingByFriend'] = {}
    const stopped: number[] = []
    const failures: TeamState['failures'] = {}
    const resendIds: TeamState['resendIds'] = {}
    if (s) {
      for (const { id, friendshipId } of s.pending.values()) {
        (pendingByFriend[friendshipId] ??= []).push(id)
      }
      for (const [id, attempt] of s.unfinished) {
        if ('stopped' in attempt) stopped.push(id)
        else {
          failures[id] = attempt.message
          if (attempt.delivery) resendIds[id] = attempt.delivery.resendId
        }
      }
    }
    return {
      relay: this.relay, user: s?.user ?? null, snapshot: s?.snapshot ?? null, status: this.status,
      error: s?.error ?? (this.#expired ? '团队登录已过期，请重新登录' : null),
      auto: s?.snapshot?.friends.filter(f => s.grants.has(f.friendshipId)).map(f => f.friendshipId) ?? [],
      pending: s ? [...s.pending.keys()] : [], pendingByFriend,
      answering: s?.job ? [s.job.request.id] : [],
      answerStage: s?.job?.stage ?? null, stopped, failures, resendIds,
    }
  }

  register(body: Registration) {
    return this.#signIn(() => this.#guest.register(body))
  }

  login(body: Credentials) {
    return this.#signIn(() => this.#guest.login(body))
  }

  async #signIn(authenticate: () => Promise<Session>) {
    if (this.#closed) throw stale()
    if (this.#account || this.#signingIn) throw new TeamError(409, 'signed_in', '请先退出当前团队账号')
    this.#signingIn = true
    try {
      const session = await authenticate()
      if (this.#closed) {
        await new TeamClient(this.#relay, session.token).logout()
        throw stale()
      }
      this.#db.prepare('INSERT INTO local_team (relay, handle, displayName, token) VALUES (?, ?, ?, ?)')
        .run(this.#relay, session.user.handle, session.user.displayName, session.token)
      const s = this.#attach(session)
      await this.#refresh(s)
      this.#check(s)
      return ok
    } finally {
      this.#signingIn = false
    }
  }

  #attach({ user, token }: Session) {
    const rules = this.#db.prepare('SELECT friendshipId, through, revision FROM local_grants WHERE relay = ? AND owner = ?')
      .all(this.#relay, user.handle)
    const s: Account = {
      user, client: new TeamClient(this.#relay, token), status: 'offline', snapshot: null,
      grants: new Map(rules.map(row => [String(row.friendshipId), { through: Number(row.through), revision: Number(row.revision) }])),
      pending: new Map(), unfinished: new Map(), enabling: new Map(), changingAccess: new Set(), dirty: false,
      chatAccess: new AbortController(), attempts: [], retryDelay: 1000, error: null, stop: () => {}
    }
    this.#account = s
    this.#expired = false
    s.stop = s.client.subscribe(() => void this.#refresh(s), status => {
      if (s !== this.#account) return
      if (status === 'expired') return this.#forget(s, true)
      s.status = status
      if (status !== 'online') this.#invalidateAccess(s)
      this.#notify()
    })
    return s
  }

  #detach(s: Account) {
    this.#account = undefined
    s.chatAccess.abort()
    s.stop()
    clearTimeout(s.retry)
    clearTimeout(s.cooldown)
    s.job?.invalidate()
    s.unfinished.clear()
  }

  #invalidateAccess(s: Account) {
    s.chatAccess.abort()
    s.chatAccess = new AbortController()
  }

  #forget(s: Account, expired: boolean) {
    transaction(this.#db, () => {
      this.#db.prepare('DELETE FROM local_team WHERE relay = ?').run(this.#relay)
      this.#db.prepare('DELETE FROM local_grants WHERE relay = ? AND owner = ?').run(this.#relay, s.user.handle)
    })
    this.#expired = expired
    this.#detach(s)
    this.#notify()
  }

  async logout() {
    const s = this.#active()
    this.#forget(s, false)
    try {
      await s.client.logout()
    } catch (error) {
      if (!(error instanceof TeamError && error.status === 401)) {
        throw new TeamError(503, 'local_logout', '本机已退出，未能确认中转会话已撤销')
      }
    }
    return ok
  }

  async close() {
    this.#closed = true
    const s = this.#account
    if (!s) return
    this.#detach(s)
    await s.job?.done
  }

  #active(peer?: Peer) {
    const s = this.#account
    if (!s) throw new TeamError(401, 'signed_out', '请先登录团队账号')
    this.#check(s, peer)
    return s
  }

  #check(s: Account, peer?: Peer) {
    if (this.#account !== s) throw stale()
    if (peer) this.#friend(s, peer)
  }

  #friend(s: Account, peer: Peer) {
    const friend = s.snapshot?.friends.find(f => f.handle === peer.peer && f.friendshipId === peer.friendshipId)
    if (!friend) throw changed()
    return friend
  }

  async #inbox(s: Account) {
    let after = 0
    const pending = new Map<number, PendingMessage>()
    for (;;) {
      const page = await s.client.pending(after)
      this.#check(s)
      for (const request of page) {
        if (request.id <= after || request.to !== s.user.handle) {
          throw new TeamError(502, 'protocol', '中转请求列表有误')
        }
        pending.set(request.id, request)
        after = request.id
      }
      if (page.length < 100) return pending
    }
  }

  // Coalesce invalidations, but never miss a change that landed during the previous read.
  async #refresh(s: Account): Promise<void> {
    if (this.#account !== s) return
    s.dirty = true
    if (s.refresh) return s.refresh
    clearTimeout(s.retry)
    s.refresh = this.#pull(s).finally(() => {
      s.refresh = undefined
      if (this.#account !== s) return
      if (s.dirty) return this.#refresh(s)
      this.#pump(s)
    })
    return s.refresh
  }

  async #pull(s: Account) {
    try {
      do {
        s.dirty = false
        // Read consent last: a post-reopen question must never meet a pre-revocation grant.
        const pending = await this.#inbox(s)
        const snapshot = await s.client.snapshot({ agentAccess: true })
        if (this.#account !== s) return
        if (snapshot.me.handle !== s.user.handle) return this.#forget(s, true)
        if (s.dirty && s.changingAccess.size) continue
        const friends = new Map(snapshot.friends.map(f => [f.friendshipId, f]))
        // A first-turn preview has no chosen recipient yet. Retire it if a candidate
        // disappeared or revoked access, including a revoke/reopen missed while offline.
        if (s.snapshot?.friends.some(f => f.agentAccess?.canAsk &&
            f.agentAccess.canAskRevision !== friends.get(f.friendshipId)?.agentAccess?.canAskRevision)) {
          this.#invalidateAccess(s)
        }
        for (const [id, request] of pending) {
          const friend = friends.get(request.friendshipId)
          const access = friend?.agentAccess
          if (friend?.handle !== request.from || (access && (!access.allowed || id <= access.through))) pending.delete(id)
        }
        for (const [id, grant] of s.grants) {
          const friend = friends.get(id)
          if (!friend || friend.agentAccess?.allowed === false || (friend.agentAccess?.revision ?? 0) !== grant.revision) {
            this.#revoke(s, id)
          }
        }
        this.#pruneClaims(s, pending)
        for (const id of s.unfinished.keys()) {
          if (pending.get(id)?.friendshipId !== s.pending.get(id)?.friendshipId) s.unfinished.delete(id)
        }
        if (s.job && pending.get(s.job.request.id)?.friendshipId !== s.job.request.friendshipId) s.job.invalidate()
        s.snapshot = snapshot
        s.pending = pending
        s.error = null
        s.retryDelay = 1000
        this.#notify()
      } while (s.dirty && this.#account === s)
    } catch (error) {
      if (this.#account !== s) return
      if (error instanceof TeamError && error.status === 401) return this.#forget(s, true)
      s.error = '暂时无法同步团队消息，正在重连'
      this.#invalidateAccess(s)
      this.#notify()
      s.retry = setTimeout(() => void this.#refresh(s), s.retryDelay)
      s.retryDelay = Math.min(s.retryDelay * 2, 30000)
    }
  }

  async friend({ handle, action, friendshipId }: StudioApi['friend'][0]) {
    const s = this.#active(action === 'remove' ? { peer: handle, friendshipId } : undefined)
    if (action === 'remove') {
      this.#revoke(s, friendshipId)
      if (s.job?.request.friendshipId === friendshipId) s.job.stopGeneration()
      this.#notify()
    }
    await s.client.friend(action, handle, friendshipId)
    this.#check(s)
    if (action === 'remove') this.#discard(s, friendshipId)
    await this.#refresh(s)
    this.#check(s)
    return ok
  }

  async history(input: StudioApi['history'][0]) {
    const s = this.#active(input)
    const page = await s.client.history(input.peer, input.before, undefined, input.friendshipId, undefined, input.channel)
    this.#check(s, input)
    return page
  }

  async agentReply(input: Peer & { clientId: string }, signal?: AbortSignal) {
    const s = this.#active(input)
    const reply = await s.client.agentReply(input.peer, input.friendshipId, input.clientId, signal)
    this.#check(s, input)
    return reply
  }

  async read(input: StudioApi['read'][0]) {
    const s = this.#active(input)
    await s.client.read(input.peer, input.through, input.friendshipId, input.channel)
    if (s.snapshot?.friends.some(f => f.friendshipId === input.friendshipId && f.unread)) await this.#refresh(s)
    this.#check(s, input)
    return ok
  }

  // A preview belongs to one login instance, even after logging back in as the same account.
  agentDirectory() {
    const s = this.#active()
    if (s.status !== 'online' || !s.snapshot || s.error) {
      throw new TeamError(503, 'offline', '团队连接暂不可用')
    }
    return {
      owner: s.user.handle, friends: s.snapshot.friends, check: () => this.#check(s), accessSignal: s.chatAccess.signal,
    }
  }

  async send(input: StudioApi['send'][0], preview?: { askRevision: number; signal: AbortSignal }) {
    const s = this.#active()
    const friend = this.#friend(s, input)
    const { peer: to, friendshipId, text, kind, clientId } = input
    if (kind === 'ask' && friend.agentAccess?.canAsk === false) throw askDenied()
    const result = await s.client.send({
      to, friendshipId, text, kind, clientId, ...(preview && { askRevision: preview.askRevision }),
    }, preview?.signal)
    this.#check(s, input)
    await this.#refresh(s)
    this.#check(s, input)
    return result
  }

  #revoke(s: Account, friendshipId: string) {
    s.enabling.delete(friendshipId)
    this.#db.prepare('DELETE FROM local_grants WHERE relay = ? AND owner = ? AND friendshipId = ?')
      .run(this.#relay, s.user.handle, friendshipId)
    s.grants.delete(friendshipId)
  }

  // A confirmed revocation invalidates cached deliveries even if the following refresh fails.
  #discard(s: Account, friendshipId: string) {
    if (s.job?.request.friendshipId === friendshipId) s.job.invalidate()
    for (const [id, message] of s.pending) {
      if (message.friendshipId !== friendshipId) continue
      s.pending.delete(id)
      s.unfinished.delete(id)
    }
  }

  async agentAccess(input: StudioApi['agentAccess'][0]) {
    const s = this.#active()
    const access = this.#friend(s, input).agentAccess
    if (!access) throw accessUnsupported()
    const { peer, friendshipId, allowed, revision = access.revision } = input
    if (s.changingAccess.has(friendshipId) || revision !== access.revision) throw accessChanged()
    s.changingAccess.add(friendshipId)
    try {
      if (!allowed) {
        this.#revoke(s, friendshipId)
        if (s.job?.request.friendshipId === friendshipId) s.job.stopGeneration()
        this.#notify()
      }
      await s.client.agentAccess(peer, friendshipId, allowed, revision)
      this.#check(s, input)
      if (!allowed) this.#discard(s, friendshipId)
      await this.#refresh(s)
      this.#check(s, input)
      return ok
    } finally {
      s.changingAccess.delete(friendshipId)
    }
  }

  async auto(input: StudioApi['auto'][0]) {
    const s = this.#active()
    const access = this.#friend(s, input).agentAccess
    const { friendshipId, enabled } = input
    if (!enabled) {
      this.#revoke(s, friendshipId)
      const job = s.job
      if (job?.automatic && job.request.friendshipId === friendshipId) job.stopGeneration()
      this.#notify()
      return ok
    }
    if (s.changingAccess.has(friendshipId) || (input.revision !== undefined && input.revision !== access?.revision)) {
      throw accessChanged()
    }
    if (access?.allowed === false) throw new TeamError(403, 'agent_access_denied', '请先允许该好友与我的 Agent 聊天')
    if (s.grants.has(friendshipId)) return ok
    const change = Symbol()
    s.enabling.set(friendshipId, change)
    try {
      // A fresh server cursor is the boundary of consent, not the possibly stale local preview.
      const snapshot = await s.client.snapshot({ agentAccess: true })
      this.#check(s)
      const friend = snapshot.friends.find(f => f.handle === input.peer && f.friendshipId === friendshipId)
      if (!friend || s.enabling.get(friendshipId) !== change || snapshot.me.handle !== s.user.handle) throw changed()
      if (friend.agentAccess?.allowed === false || access?.revision !== friend.agentAccess?.revision ||
          access?.revision !== this.#friend(s, input).agentAccess?.revision) throw accessChanged()
      const through = friend.last?.id ?? 0
      const revision = access?.revision ?? 0
      this.#db.prepare('INSERT INTO local_grants (relay, owner, friendshipId, through, revision) VALUES (?, ?, ?, ?, ?)')
        .run(this.#relay, s.user.handle, friendshipId, through, revision)
      s.grants.set(friendshipId, { through, revision })
      this.#notify()
      this.#pump(s)
      return ok
    } finally {
      if (s.enabling.get(friendshipId) === change) s.enabling.delete(friendshipId)
    }
  }

  #question(s: Account, input: StudioApi['pendingQuestion'][0]) {
    if (s.changingAccess.has(input.friendshipId)) throw accessChanged()
    const message = s.pending.get(input.id)
    if (!message || message.from !== input.peer || message.friendshipId !== input.friendshipId) {
      throw new TeamError(404, 'unknown_request', '未找到待答复的助手请求')
    }
    return message
  }

  pendingQuestion(input: StudioApi['pendingQuestion'][0]) {
    const { id, text, createdAt } = this.#question(this.#active(input), input)
    return { id, text, createdAt }
  }

  // A successful inbox sync also covers lost acknowledgments and answers sent on another device.
  #pruneClaims(s: Account, pending: Account['pending']) {
    if (!s.grants.size) return
    const claims = this.#db.prepare('SELECT friendshipId, messageId FROM local_manual_claims WHERE relay=? AND owner=?')
      .all(this.#relay, s.user.handle)
    for (const { friendshipId, messageId } of claims) {
      if (pending.get(Number(messageId))?.friendshipId === friendshipId) continue
      this.#db.prepare('DELETE FROM local_manual_claims WHERE relay=? AND owner=? AND friendshipId=? AND messageId=?')
        .run(this.#relay, s.user.handle, friendshipId, messageId)
    }
  }

  async answer(input: StudioApi['answer'][0]) {
    const s = this.#active(input)
    await this.#refresh(s)
    this.#check(s, input)
    if (s.error) throw new TeamError(503, 'sync', s.error)
    const message = this.#question(s, input)
    const delivery = s.unfinished.get(input.id)?.delivery
    // An old tab's resend action must never initiate another model or tool call.
    if (input.resendId !== undefined && delivery?.resendId !== input.resendId) {
      throw new TeamError(409, 'delivery_expired', '待发送的答复已失效，请重新查看提问')
    }
    if (s.job?.request.id === input.id) return ok
    if (s.job) throw new TeamError(409, 'busy', '助手正在答复其他请求')
    // Until the consent cursor is stored, no grant exists to record a manual claim against.
    if (!delivery && s.enabling.has(message.friendshipId)) {
      throw new TeamError(409, 'grant_pending', '正在开启该好友的自动答复，请稍后再试')
    }
    // Manual choices can jump a queue during cooldown. Reserve just this ID before inference.
    this.#db.prepare(`
      INSERT INTO local_manual_claims (relay, owner, friendshipId, messageId)
      SELECT relay, owner, friendshipId, ? FROM local_grants
      WHERE relay = ? AND owner = ? AND friendshipId = ? AND through < ?
      ON CONFLICT DO NOTHING
    `).run(message.id, this.#relay, s.user.handle, message.friendshipId, message.id)
    this.#start(s, message, false)
    return ok
  }

  cancelAnswer(input: StudioApi['cancelAnswer'][0]) {
    const s = this.#active(input)
    const job = s.job
    if (!job || job.request.id !== input.id || job.request.from !== input.peer ||
        job.request.friendshipId !== input.friendshipId || job.stage.phase !== 'generating' ||
        job.stage.runId !== input.runId) {
      throw new TeamError(409, 'answer_changed', '这次答复已无法停止，请查看最新状态')
    }
    // Stop just this attempt, not the grant. Its claim still prevents automatic replay.
    job.stopGeneration()
    s.unfinished.set(input.id, { stopped: true })
    this.#notify()
    return ok
  }

  #pump(s: Account) {
    if (this.#account !== s || s.job || s.refresh || s.error || s.status !== 'online' || s.cooldown) return
    for (const request of s.pending.values()) {
      const { id, friendshipId } = request
      const grant = s.grants.get(friendshipId)
      if (!grant || id <= grant.through || s.unfinished.has(id)) continue
      const now = Date.now()
      s.attempts = s.attempts.filter(at => at + 60000 > now)
      if (s.attempts.length >= 6) {
        s.cooldown = setTimeout(() => {
          s.cooldown = undefined
          void this.#refresh(s)
        }, s.attempts[0] + 60000 - now)
        return
      }
      // Claim before inference: a crash, failed run or lost delivery must not cause automatic rebilling.
      const claim = this.#db.prepare(`
        UPDATE local_grants SET through = ?
        WHERE relay = ? AND owner = ? AND friendshipId = ? AND through < ?
          AND NOT EXISTS (
            SELECT 1 FROM local_manual_claims c WHERE c.relay = local_grants.relay AND c.owner = local_grants.owner
              AND c.friendshipId = local_grants.friendshipId AND c.messageId = ?
          )
      `).run(id, this.#relay, s.user.handle, friendshipId, id, id)
      if (!claim.changes) continue
      grant.through = id
      s.attempts.push(now)
      this.#start(s, request, true)
      return
    }
  }

  async #prior(s: Account, request: PendingMessage, signal: AbortSignal) {
    signal.throwIfAborted()
    const { from: peer, friendshipId, id } = request
    const ref = { peer, friendshipId, id }
    this.#check(s)
    const access = this.#friend(s, ref).agentAccess
    if (!access) return [] // A legacy relay has no revocation boundary.
    const page = await s.client.history(peer, id, 50, friendshipId, signal).catch(() => {
      signal.throwIfAborted()
      throw new TeamError(503, 'history_unavailable', '无法读取此前的助手对话，请稍后重试')
    })
    this.#check(s)
    this.#question(s, ref)
    if (access.revision !== this.#friend(s, ref).agentAccess?.revision) throw accessChanged()
    return completedExchanges(request, access.through, page.messages)
  }

  #start(s: Account, request: PendingMessage, automatic: boolean) {
    const { id, from: to, friendshipId } = request
    const previous = s.unfinished.get(id)?.delivery
    if (!previous) s.unfinished.delete(id)
    s.job = startAnswer(request, automatic, {
      previous,
      respond: signal => this.#respond(request, signal, () => this.#prior(s, request, signal)),
      send: async text => {
        if (this.#account !== s || !s.pending.has(id)) return
        this.#check(s, { peer: to, friendshipId })
        if (!previous) this.#notify()
        try {
          await s.client.send({ to, friendshipId, text, kind: 'reply', replyTo: id, clientId: 'reply:' + id })
        } catch (error) {
          // A definitive rejection isn't an ambiguous delivery and must never offer a resend.
          if (!(error instanceof TeamError && error.code === 'agent_request_revoked')) throw error
        }
        s.unfinished.delete(id)
        s.pending.delete(id)
      },
      finish: failure => {
        s.job = undefined
        if (this.#account !== s) return
        if (failure) s.unfinished.set(id, failure)
        this.#notify()
        void this.#refresh(s)
      },
    })
    this.#notify()
  }
}
