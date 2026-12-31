import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import type { RelayAuthority } from '../shared/relay-http.ts'
import type { StudioApi, TeamState } from '../shared/studio.ts'
import {
  type TeamClient, TeamError, accessChanged, accessRequestUnsupported, accessUnsupported, agentOnly, askDenied, taskVersion,
  type Credentials, type Friend, type PendingMessage,
  type Snapshot, type User,
} from '../shared/team.ts'
import { startAnswer, type UnfinishedAnswer } from './answer-job.ts'
import { TeamLogin, desktopPlatform, staleLogin as stale, type SignIn } from './team-login.ts'
import { systemBrowser, type OpenBrowser } from './dingtalk-browser.ts'
import type { DesktopMobile } from './mobile.ts'
import { OfficialSession } from './official-model.ts'
import type { Responder } from './responder.ts'
import { TaskGrants } from './task-grants.ts'

type Options = {
  db: DatabaseSync
  relay: string
  authority?: RelayAuthority
  notify: () => void
  respond: Responder
  openBrowser?: OpenBrowser
}

type Peer = Pick<StudioApi['history'][0], 'peer' | 'friendshipId'>
type Connection = {
  status: 'offline' | 'syncing' | 'online'
  refresh?: Promise<void>
  dirty: boolean
}
type Account = {
  user: User
  client: TeamClient
  deviceUpdate?: Promise<void>
  connection: Connection
  snapshot: Snapshot | null
  stop: () => void
  error: string | null
  pending: Map<number, PendingMessage>
  grants: TaskGrants
  taskAccessSupported: boolean
  unfinished: Map<number, UnfinishedAnswer>
  changingAccess: Map<string, symbol>
  readReceipts: Map<string, Promise<void>>
  chatAccess: AbortController
  replyWaiters: Set<(friends: ReadonlyMap<string, Friend>) => void>
  summaries: { revision: string; consent?: AbortController }
  retry?: NodeJS.Timeout
  retryDelay: number
  job?: ReturnType<typeof startAnswer>
  attempts: number[]
  cooldown?: NodeJS.Timeout
}

const ok = { ok: true } as const
const changed = () => new TeamError(409, 'friendship_changed', '好友关系已变化，请重新打开会话')

function cleanupFailure(action: string, confirmed: boolean) {
  const result = confirmed ? `中转已${action}。` : `中转${action}未确认，重启后授权可能恢复。`
  return new TeamError(500, 'local_cleanup_failed', `本次会话已停止相关任务，但本机记录清理失败。${result}请检查本机存储。`)
}

function sameTask(current: PendingMessage | undefined, previous: PendingMessage | undefined) {
  return current && previous && current.id === previous.id && current.taskRevision === previous.taskRevision &&
    current.friendshipId === previous.friendshipId && current.from === previous.from && current.to === previous.to &&
    current.clientId === previous.clientId && current.text === previous.text
}

/** Remote tokens live only in this local store; the browser sees TeamState, not Account. */
export class Social {
  readonly #db: DatabaseSync
  readonly #relay: string
  readonly #notify: Options['notify']
  readonly #respond: Options['respond']
  readonly #login: TeamLogin
  readonly #handoffs = new Set<Promise<typeof ok>>()
  #owner = new AbortController()
  #official?: OfficialSession
  #account?: Account
  #mobile?: DesktopMobile
  #closed = false
  #signingIn?: { attempt?: string; controller: AbortController; signal: AbortSignal }
  #expired = false
  #loginCleanupFailed = false

  constructor({ db, relay, authority, notify, respond, openBrowser = systemBrowser() }: Options) {
    this.#db = db
    this.#login = new TeamLogin(db, relay, openBrowser, authority)
    this.#relay = this.#login.relay
    this.#notify = notify
    this.#respond = respond
    const saved = this.#login.saved()
    if (saved) this.#attach(this.#newAccount(saved.user, saved.client))
  }

  get relay() { return this.#relay }

  // The local workspace also has an owner before a team login. Losing the relay
  // stream is not a change of identity, but attaching or detaching a login is.
  get ownerSignal() { return this.#owner.signal }
  get official() { return this.#official }

  #changeOwner() {
    const previous = this.#owner
    if (!this.#closed) this.#owner = new AbortController()
    previous.abort()
  }

  // Publish a login only after the active stream has checked the full
  // directory and identity. An offline cache never opens a computer.
  installMobile(mobile: DesktopMobile) {
    this.#mobile = mobile
    const s = this.#account
    if (s?.connection.status === 'online' && !s.error) {
      mobile.online(s)
      this.#describeDesktop(s)
    }
  }

  get mobileState() { return this.#mobile?.state }

  setMobile(input: StudioApi['setMobile'][0]) {
    const s = this.#active()
    if (!this.#mobile) throw stale()
    const previous = this.#mobile.state?.name
    this.#mobile.configure(s, input)
    if (previous !== this.#mobile.state?.name) this.#describeDesktop(s)
    return ok
  }

  // Serialize renames for this login without holding up login, the mobile link or its controls.
  #describeDesktop(s: Account) {
    const name = this.mobileState?.name ?? null
    s.deviceUpdate = (s.deviceUpdate ?? Promise.resolve()).then(async () => {
      if (s !== this.#account || (this.mobileState?.name ?? null) !== name) return
      try { await s.client.describeDesktop({ platform: desktopPlatform, name }, AbortSignal.timeout(3000)) }
      catch { /* An older or unreachable relay can still serve the rest of the workbench. */ }
    })
  }

  async signedDevices(signal?: AbortSignal) {
    const s = this.#active()
    this.#online(s)
    const devices = await s.client.signedDevices(signal).catch(error => {
      if (error instanceof TeamError && error.status === 404) {
        throw new TeamError(501, 'devices_unsupported', '请联系管理员升级服务后查看登录设备。')
      }
      throw new TeamError(503, 'devices_unavailable', '暂时无法获取登录设备。')
    })
    this.#check(s)
    this.#online(s)
    // Only decorate an actual current session confirmed by the relay. A rename may still be in flight.
    devices[0] = { current: true, platform: desktopPlatform, name: this.mobileState?.name ?? null, online: true }
    return devices
  }

  get status(): TeamState['status'] {
    if (!this.#account) return this.#expired ? 'expired' : 'signed-out'
    return this.#account.connection.status === 'online' ? 'online' : 'offline'
  }

  state(): TeamState {
    const s = this.#account
    const pendingByFriend: TeamState['pendingByFriend'] = {}
    const pending: number[] = []
    const stopped: number[] = []
    const failures: TeamState['failures'] = {}
    const resendIds: TeamState['resendIds'] = {}
    let snapshot = s?.snapshot ?? null
    const ready = s?.connection.status === 'online'
    if (ready) {
      for (const { id, friendshipId } of s.pending.values()) {
        const attempt = s.unfinished.get(id)
        if (attempt && !attempt.delivery) continue
        (pendingByFriend[friendshipId] ??= []).push(id)
        pending.push(id)
      }
      for (const [id, attempt] of s.unfinished) {
        if ('stopped' in attempt) stopped.push(id)
        else {
          failures[id] = attempt.message
          if (attempt.delivery) resendIds[id] = attempt.delivery.resendId
        }
      }
    } else if (snapshot) {
      // Keep chat history available without presenting a cached permission as a live preview.
      snapshot = { ...snapshot, friends: snapshot.friends.map(f => f.agentAccess?.canAsk
        ? { ...f, agentAccess: { ...f.agentAccess, canAsk: false } } : f) }
    }
    return {
      relay: this.relay, user: s?.user ?? null, snapshot, status: this.status,
      error: s?.error ?? (this.#loginCleanupFailed || s?.grants.cleanupFailed
        ? '本机记录清理失败，请检查本机存储。' : this.#expired ? '团队登录已过期，请重新登录' : null),
      taskAccessSupported: s?.taskAccessSupported ?? false,
      friendSummaries: s ? { enabled: !!s.summaries.consent, revision: s.summaries.revision } : null,
      localTaskAccess: ready ? snapshot!.friends.filter(f => s.grants.has(f)).map(f => f.friendshipId) : [],
      auto: [], pending, pendingByFriend,
      answering: s?.job ? [s.job.request.id] : [],
      answerStage: s?.job?.stage ?? null, stopped, failures, resendIds,
    }
  }

  loginMethods() { return this.#login.methods() }

  loginDingTalk(attempt: string, owner?: AbortSignal) {
    const login = this.#signIn({ attempt }, owner)
    this.#handoffs.add(login)
    return login.finally(() => this.#handoffs.delete(login))
  }

  cancelDingTalk(attempt: string) {
    if (this.#signingIn?.attempt === attempt) this.#signingIn.controller.abort()
    return ok
  }

  login(body: Credentials) {
    if (this.#signingIn?.attempt) this.cancelDingTalk(this.#signingIn.attempt)
    return this.#signIn(body)
  }

  async #signIn(input: SignIn, owner?: AbortSignal) {
    const attempt = 'attempt' in input ? input.attempt : undefined
    if (this.#closed || owner?.aborted) throw stale()
    if (this.#account) throw new TeamError(409, 'signed_in', '请先退出当前团队账号')
    if (this.#signingIn && !this.#signingIn.signal.aborted) {
      throw new TeamError(409, 'login_busy', '已有登录正在进行，请先完成或取消')
    }
    if (this.#loginCleanupFailed && !this.#clearLogin()) {
      throw new TeamError(500, 'local_cleanup_failed', '本机登录记录清理失败，请检查本机存储后重新登录。')
    }
    const controller = new AbortController()
    const signal = owner ? AbortSignal.any([owner, controller.signal]) : controller.signal
    const pending = this.#signingIn = { attempt, controller, signal }
    try {
      const s = await this.#login.signIn(input, signal, ({ user, client }, directory) =>
        this.#newAccount(user, client, directory))
      if (this.#closed) throw stale()
      // Commit and publish synchronously. A dialog unmount after publication is not a cancellation.
      if (attempt) this.#signingIn = undefined
      this.#attach(s)
      if (attempt) this.#notify()
      else await s.connection.refresh
      this.#check(s)
      return ok
    } finally {
      if (this.#signingIn === pending) this.#signingIn = undefined
    }
  }

  #newAccount(user: User, client: TeamClient, snapshot: Snapshot | null = null): Account {
    return {
      user, client, connection: { status: 'offline', dirty: false }, snapshot,
      grants: new TaskGrants(this.#db, this.#relay, user.handle), taskAccessSupported: false,
      pending: new Map(), unfinished: new Map(), changingAccess: new Map(), readReceipts: new Map(),
      chatAccess: new AbortController(), replyWaiters: new Set(), summaries: { revision: randomUUID() },
      attempts: [], retryDelay: 1000, error: null, stop: () => {}
    }
  }

  #attach(s: Account) {
    this.#account = s
    this.#changeOwner()
    this.#official = new OfficialSession(s.client, this.ownerSignal, this.#notify)
    this.#expired = false
    s.stop = s.client.subscribe(() => void this.#refresh(s), status => {
      if (s !== this.#account) return
      if (status === 'expired') return this.#forget(s, true)
      // SSE headers establish a new stream, not authority. Never join a previous stream's reads.
      if (status === 'online') {
        s.connection = { status: 'syncing', dirty: false }
        void this.#refresh(s)
      } else if (s.connection.status !== 'offline') {
        s.connection = { status: 'offline', dirty: false }
        this.#interrupt(s)
      }
      this.#notify()
    }, () => {
      if (s === this.#account && s.connection.status === 'online') this.#official?.invalidate()
    })
    // A preloaded directory is offline only. Each new stream still rechecks inbox and permissions.
    if (!s.snapshot && !s.connection.refresh) void this.#refresh(s)
  }

  #detach(s: Account) {
    this.#account = undefined
    this.#official = undefined
    this.#changeOwner()
    this.#mobile?.logout()
    s.chatAccess.abort()
    s.summaries.consent?.abort()
    s.stop()
    clearTimeout(s.retry)
    clearTimeout(s.cooldown)
    s.job?.invalidate()
    s.pending.clear()
    s.unfinished.clear()
    s.changingAccess.clear()
  }

  #invalidateAccess(s: Account) {
    s.chatAccess.abort()
    s.chatAccess = new AbortController()
  }

  #interrupt(s: Account) {
    this.#mobile?.pause()
    if (s.connection.status === 'online') s.connection.status = 'syncing'
    this.#invalidateAccess(s)
    s.changingAccess.clear()
    if (s.job?.stage.phase === 'generating') {
      s.job.stopGeneration()
      s.unfinished.set(s.job.request.id, { message: '团队连接中断，任务已停止，不会自动重试。' })
    }
  }

  #clearLogin() {
    try {
      this.#login.clear()
      this.#loginCleanupFailed = false
    } catch {
      this.#loginCleanupFailed = true
    }
    return !this.#loginCleanupFailed
  }

  #forget(s: Account, expired: boolean) {
    this.#expired = expired
    this.#detach(s)
    this.#clearLogin()
    this.#notify()
  }

  async logout() {
    if (!this.#account && this.#signingIn?.attempt) return this.cancelDingTalk(this.#signingIn.attempt)
    const s = this.#active()
    this.#forget(s, false)
    const cleared = !this.#loginCleanupFailed
    try {
      await s.client.logout()
    } catch (error) {
      if (!(error instanceof TeamError && error.status === 401)) {
        if (!cleared) throw cleanupFailure('撤销登录', false)
        throw new TeamError(503, 'local_logout', '本机已退出，未能确认中转会话已撤销')
      }
    }
    if (!cleared) throw cleanupFailure('撤销登录', true)
    return ok
  }

  async close() {
    this.#closed = true
    this.#owner.abort()
    this.#signingIn?.controller.abort()
    const s = this.#account
    if (s) this.#detach(s)
    // Include superseded handoffs still revoking their own token, within the host's shutdown budget.
    if (this.#handoffs.size) {
      await Promise.race([Promise.allSettled(this.#handoffs), delay(3000, undefined, { ref: false })])
    }
    await Promise.all([s?.job?.done, this.#mobile?.closed()])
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

  async #inbox(s: Account, current: () => boolean) {
    let after = 0
    const pending = new Map<number, PendingMessage>()
    for (;;) {
      const page = await s.client.pending(after).catch(error => {
        if (error instanceof TeamError && error.code === 'agent_access_unsupported') return null
        throw error
      })
      if (!page || !current()) return null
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
    const connection = s.connection
    connection.dirty = true
    if (connection.refresh) return connection.refresh
    clearTimeout(s.retry)
    connection.refresh = this.#pull(s, connection).finally(() => {
      if (this.#account !== s) return
      if (connection !== s.connection) return s.connection.refresh
      connection.refresh = undefined
      if (connection.dirty) return this.#refresh(s)
      this.#pump(s)
    })
    return connection.refresh
  }

  async #pull(s: Account, connection: Connection) {
    const current = () => this.#account === s && s.connection === connection
    try {
      do {
        connection.dirty = false
        // Check permission after the inbox: a post-reopen task must never meet a pre-revocation grant.
        const inbox = await this.#inbox(s, current)
        if (!current()) return
        const snapshot = await s.client.snapshot({ agentAccess: true })
        if (!current()) return
        if (snapshot.me.handle !== s.user.handle) return this.#forget(s, true)
        if (connection.dirty && (connection.status === 'syncing' || s.changingAccess.size)) continue
        s.taskAccessSupported = !!inbox && snapshot.friends.every(f =>
          f.agentAccess?.onThisDevice !== undefined && f.agentAccess.canAskRevision !== undefined)
        if (!s.taskAccessSupported) {
          // Some relays support Agent history but not versioned task grants.
          for (const f of snapshot.friends) {
            f.agentAccess = { allowed: false, canAsk: false, revision: 0, through: 0 }
            delete f.accessRequest
          }
        }
        const friends = new Map(snapshot.friends.map(f => [f.friendshipId, f]))
        if (s.snapshot?.friends.some(f => {
          const next = friends.get(f.friendshipId)?.agentAccess
          return f.agentAccess?.canAsk && (!next?.canAsk || f.agentAccess.canAskRevision !== next.canAskRevision)
        })) {
          this.#invalidateAccess(s)
        }
        for (const id of s.grants.stale(friends)) this.#revoke(s, id)
        const pending = inbox ?? new Map<number, PendingMessage>()
        for (const [id, request] of pending) {
          if (!s.grants.authorized(request)) pending.delete(id)
        }
        for (const id of s.unfinished.keys()) {
          if (!sameTask(pending.get(id), s.pending.get(id))) s.unfinished.delete(id)
        }
        if (s.job && !sameTask(pending.get(s.job.request.id), s.job.request)) s.job.invalidate()
        for (const request of pending.values()) {
          if (s.grants.claimed(request) && s.job?.request.id !== request.id && !s.unfinished.has(request.id)) {
            s.unfinished.set(request.id, { message: '本机已认领此任务，未确认结果。为避免重复操作，不再执行。' })
          }
        }
        const previous = s.snapshot
        s.snapshot = snapshot
        s.pending = pending
        const connected = connection.status === 'syncing'
        if (connected) {
          connection.status = 'online'
          this.#official?.invalidate()
        }
        s.error = null
        if (connection.status === 'online') this.#mobile?.online(s)
        if (previous) this.#mobile?.friendsChanged(previous.friends, snapshot.friends)
        if (connected && this.#mobile) this.#describeDesktop(s)
        s.retryDelay = 1000
        for (const check of s.replyWaiters) check(friends)
        this.#notify()
      } while (connection.dirty && current())
    } catch (error) {
      if (!current()) return
      if (error instanceof TeamError && error.status === 401) return this.#forget(s, true)
      s.error = error instanceof TeamError && error.code === 'agent_access_unsupported'
        ? accessUnsupported().message : '暂时无法同步团队消息，正在重连'
      this.#interrupt(s)
      this.#notify()
      s.retry = setTimeout(() => void this.#refresh(s), s.retryDelay)
      s.retryDelay = Math.min(s.retryDelay * 2, 30000)
    }
  }

  async teamMembers(input: StudioApi['teamMembers'][0], signal?: AbortSignal) {
    const s = this.#active()
    const revision = this.#online(s).teamRevision
    if (!revision) throw new TeamError(403, 'no_team_directory', '当前账号没有团队通讯录')
    const page = await s.client.teamMembers(input, signal)
    this.#check(s)
    if (revision !== this.#online(s).teamRevision) {
      throw new TeamError(409, 'team_changed', '团队成员已变化，请刷新列表')
    }
    return page
  }

  async friend({ handle, action, friendshipId }: StudioApi['friend'][0]) {
    const s = this.#active(action === 'remove' ? { peer: handle, friendshipId } : undefined)
    if (action === 'remove') {
      return this.#withdraw(s, friendshipId, '删除好友', () => s.client.friend(action, handle, friendshipId))
    }
    await s.client.friend(action, handle, friendshipId)
    this.#check(s)
    await this.#refresh(s)
    this.#check(s)
    return ok
  }

  async history(input: StudioApi['history'][0]) {
    const s = this.#active(input)
    const { peer, friendshipId, channel } = input
    const page = await s.client.history(peer, input.before, undefined, friendshipId, undefined, channel)
    this.#check(s, input)
    return page
  }

  /** A snapshot can wake one lookup early, never supply the result. */
  async waitForReplyHint(input: Peer & { id: number }, timeoutMs: number, signal: AbortSignal) {
    signal.throwIfAborted()
    const s = this.#active()
    const matches = (friend?: Friend) => {
      if (friend?.handle !== input.peer) return false
      const last = friend.last
      return last?.kind === 'reply' && last.replyTo === input.id &&
        last.from === input.peer && last.to === s.user.handle
    }
    // The refresh inside send() may already have seen this reply.
    if (matches(this.#friend(s, input))) return
    const { promise, resolve } = Promise.withResolvers<void>()
    const wake = () => resolve()
    const check = (friends: ReadonlyMap<string, Friend>) => {
      if (matches(friends.get(input.friendshipId))) wake()
    }
    s.replyWaiters.add(check)
    signal.addEventListener('abort', wake, { once: true })
    const timer = setTimeout(wake, timeoutMs)
    try {
      await promise
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', wake)
      s.replyWaiters.delete(check)
    }
  }

  async agentReply(input: Peer & { clientId: string }, signal?: AbortSignal) {
    const s = this.#active(input)
    const reply = await s.client.agentReply(input.peer, input.friendshipId, input.clientId, signal)
    this.#check(s, input)
    return reply
  }

  async read(input: StudioApi['read'][0]) {
    const s = this.#active(input)
    const { peer, friendshipId, channel = 'agent', through } = input
    // A phone and a reopened desktop chat can confirm the same row before the relay responds.
    const key = JSON.stringify([peer, friendshipId, channel, through])
    let receipt = s.readReceipts.get(key)
    if (!receipt) {
      receipt = s.client.read(peer, through, friendshipId, channel).then(() => {
        if (s.snapshot?.friends.some(f => f.friendshipId === friendshipId && f.unread)) return this.#refresh(s)
      }).finally(() => s.readReceipts.delete(key))
      s.readReceipts.set(key, receipt)
    }
    await receipt
    this.#check(s, input)
    return ok
  }

  #online(s: Account) {
    if (s.connection.status !== 'online' || !s.snapshot || s.error) {
      throw new TeamError(503, 'offline', '团队连接暂不可用')
    }
    return s.snapshot
  }

  setFriendSummaries({ enabled, ifMatch }: StudioApi['setFriendSummaries'][0]) {
    const s = this.#active()
    if (s.summaries.revision !== ifMatch) {
      throw new TeamError(409, 'preferences_changed', '登录或摘要偏好已变化，请查看最新设置。')
    }
    if (enabled) this.#online(s)
    if (!!s.summaries.consent !== enabled) {
      s.summaries.consent?.abort()
      s.summaries = { revision: randomUUID(), consent: enabled ? new AbortController() : undefined }
      this.#notify()
    }
    return ok
  }

  // Capture the authority of the initiating owner, never a later login or permission.
  agentDirectory() {
    const s = this.#active()
    return {
      owner: s.user.handle, friends: this.#online(s).friends, taskAccessSupported: s.taskAccessSupported,
      check: () => this.#check(s), accessSignal: s.chatAccess.signal, summarySignal: s.summaries.consent?.signal,
    }
  }

  async send(input: StudioApi['send'][0], signal?: AbortSignal) {
    const s = this.#active()
    const friend = this.#friend(s, input)
    const { peer: to, ...body } = input
    // Older relays have no preview version at all. Identify the missing relay capability first.
    if (input.kind !== 'ask') throw agentOnly()
    if (!s.taskAccessSupported) throw accessUnsupported()
    const version = taskVersion({ to, ...body })
    this.#online(s)
    if (!friend.agentAccess?.canAsk) throw askDenied()
    if (version !== friend.agentAccess.canAskRevision) throw accessChanged()
    const result = await s.client.send({ to, ...body }, signal)
    this.#check(s, input)
    await this.#refresh(s)
    this.#check(s, input)
    return result
  }

  // Revocation is local first. A failed network request cannot restore execution or a cached delivery.
  #revoke(s: Account, friendshipId: string) {
    if (s.job?.request.friendshipId === friendshipId) s.job.invalidate()
    for (const [id, message] of s.pending) {
      if (message.friendshipId !== friendshipId) continue
      s.pending.delete(id)
      s.unfinished.delete(id)
    }
    return s.grants.revoke(friendshipId)
  }

  async #withdraw(s: Account, friendshipId: string, action: string, remote: () => Promise<unknown>) {
    const change = Symbol()
    s.changingAccess.set(friendshipId, change)
    const cleared = this.#revoke(s, friendshipId)
    this.#notify()
    try {
      try {
        await remote()
      } catch (error) {
        if (!cleared) throw cleanupFailure(action, false)
        if (!(error instanceof TeamError)) throw error
        throw new TeamError(error.status, error.code, `本机授权已关闭，中转${action}未确认。${error.message}`)
      }
      await this.#refresh(s)
      if (!cleared) throw cleanupFailure(action, true)
      this.#check(s)
      return ok
    } finally {
      if (s.changingAccess.get(friendshipId) === change) s.changingAccess.delete(friendshipId)
    }
  }

  async accessRequest(input: StudioApi['accessRequest'][0], signal?: AbortSignal) {
    const s = this.#active()
    this.#online(s)
    const friend = this.#friend(s, input)
    if (!s.taskAccessSupported || !friend.accessRequest) throw accessRequestUnsupported()
    await s.client.accessRequest(input, signal)
    this.#check(s, input)
    await this.#refresh(s)
    this.#check(s, input)
    return ok
  }

  async taskAccess(input: StudioApi['taskAccess'][0]) {
    const s = this.#active()
    const friend = this.#friend(s, input)
    const access = friend.agentAccess
    if (!s.taskAccessSupported || !access) throw accessUnsupported()
    const { peer, friendshipId, allowed, revision, requestId } = input
    if (revision !== access.revision || (requestId !== undefined &&
        (!allowed || requestId !== friend.accessRequest?.incoming))) throw accessChanged()
    if (!allowed) {
      return this.#withdraw(s, friendshipId, '撤销授权', () => s.client.taskAccess(peer, friendshipId, false, revision))
    }
    this.#online(s)
    if (s.changingAccess.has(friendshipId)) throw accessChanged()
    if (access.allowed) {
      if (s.grants.has(friend)) return ok
      // Relay-only, another device, changed workspace, or a lost enable receipt: never adopt queued tasks.
      throw new TeamError(409, 'task_access_reset_required', '此授权不属于当前工作台，请先关闭再在本机开启')
    }
    const change = Symbol()
    s.changingAccess.set(friendshipId, change)
    try {
      const grant = await s.client.taskAccess(peer, friendshipId, allowed, revision, requestId)
      this.#check(s, input)
      await this.#refresh(s)
      this.#check(s, input)
      this.#online(s)
      if (s.changingAccess.get(friendshipId) !== change || grant.revision !== revision + 1) throw accessChanged()
      s.grants.enable(this.#friend(s, input), grant)
      this.#notify()
    } finally {
      if (s.changingAccess.get(friendshipId) === change) s.changingAccess.delete(friendshipId)
    }
    // Tasks may have arrived between the relay's boundary and the durable local consent.
    await this.#refresh(s)
    this.#check(s, input)
    return ok
  }

  #question(s: Account, input: StudioApi['pendingQuestion'][0]) {
    this.#online(s)
    if (s.changingAccess.has(input.friendshipId)) throw accessChanged()
    const message = s.pending.get(input.id)
    if (!message || message.from !== input.peer || message.friendshipId !== input.friendshipId ||
        !s.grants.authorized(message)) {
      throw new TeamError(404, 'unknown_request', '未找到当前授权下的 Agent 任务')
    }
    return message
  }

  pendingQuestion(input: StudioApi['pendingQuestion'][0]) {
    const { id, text, createdAt } = this.#question(this.#active(input), input)
    return { id, text, createdAt }
  }

  // No manual generation or retry. Only resend an existing result from this login's memory.
  async answer(input: StudioApi['answer'][0]) {
    const s = this.#active(input)
    const delivery = s.unfinished.get(input.id)?.delivery
    if (!delivery || delivery.resendId !== input.resendId) {
      throw new TeamError(409, 'delivery_expired', '没有可重新发送的任务结果')
    }
    await this.#refresh(s)
    this.#check(s, input)
    const request = this.#question(s, input)
    if (delivery !== s.unfinished.get(input.id)?.delivery) throw accessChanged()
    if (s.job?.request.id === input.id) return ok
    if (s.job) throw new TeamError(409, 'busy', 'Agent 正在处理其他任务')
    this.#start(s, request, delivery)
    return ok
  }

  cancelAnswer(input: StudioApi['cancelAnswer'][0]) {
    const s = this.#active(input)
    const job = s.job
    if (!job || job.request.id !== input.id || job.request.from !== input.peer ||
        job.request.friendshipId !== input.friendshipId || job.stage.phase !== 'generating' ||
        job.stage.runId !== input.runId) {
      throw new TeamError(409, 'answer_changed', '这次任务已无法停止，请查看最新状态')
    }
    job.stopGeneration()
    s.unfinished.set(input.id, { stopped: true })
    this.#notify()
    return ok
  }

  #pump(s: Account) {
    if (this.#account !== s || s.job || s.connection.refresh || s.error || s.connection.status !== 'online' ||
        s.cooldown || !s.taskAccessSupported) return
    for (const request of s.pending.values()) {
      if (s.unfinished.has(request.id) || s.changingAccess.has(request.friendshipId)) continue
      const now = Date.now()
      s.attempts = s.attempts.filter(at => at + 60000 > now)
      if (s.attempts.length >= 6) {
        s.cooldown = setTimeout(() => {
          s.cooldown = undefined
          void this.#refresh(s)
        }, s.attempts[0] + 60000 - now)
        return
      }
      try {
        if (!s.grants.claim(request)) continue
      } catch {
        // Do not advance past an unconfirmed claim. The next sync can retry the durable write.
        s.error = '本机未能保存任务认领，任务未执行。请检查本机存储。'
        this.#notify()
        return
      }
      s.attempts.push(now)
      this.#start(s, request)
      return
    }
  }

  #start(s: Account, request: PendingMessage, previous?: UnfinishedAnswer['delivery']) {
    const { id, from: to, friendshipId } = request
    s.job = startAnswer(request, {
      previous,
      respond: signal => this.#respond(request, signal, this.#relay),
      send: async (text, signal) => {
        // Revalidate after generation (resends already refreshed). Relay also checks inside its write transaction.
        if (!previous) {
          this.#notify()
          await this.#refresh(s)
        }
        signal.throwIfAborted()
        this.#check(s)
        if (!sameTask(request, this.#question(s, { peer: to, friendshipId, id }))) throw accessChanged()
        try {
          await s.client.send({ to, friendshipId, text, kind: 'reply', replyTo: id, clientId: 'reply:' + id }, signal)
        } catch (error) {
          if (!(error instanceof TeamError)) throw error
          if (error.status === 401 && this.#account === s) return this.#forget(s, true)
          // A definitive revocation is not an ambiguous delivery.
          if (!['agent_request_revoked', 'not_friends', 'friendship_changed', 'answered'].includes(error.code)) throw error
        }
        s.unfinished.delete(id)
        s.pending.delete(id)
      },
      finish: failure => {
        s.job = undefined
        if (this.#account !== s) return
        if (failure && sameTask(request, s.pending.get(id))) s.unfinished.set(id, failure)
        this.#notify()
        void this.#refresh(s)
      },
    })
    this.#notify()
  }
}
