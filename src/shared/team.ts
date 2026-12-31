import { z } from 'zod'
import { mobileOpen, mobileTransport } from './mobile-wire.ts'
import { notificationCursor } from './notifications.ts'
import { fetchRelay, isLocalRelayHttp, type RelayAuthority } from './relay-http.ts'

export const handleSchema = z.string().regex(/^[a-z0-9_-]{3,32}$/)
export const displayNameSchema = z.string().trim().min(1).max(48).regex(/^[^\p{Cc}]+$/u)
export const passwordSchema = z.string().min(8).max(256)
const standardLogin = z.strictObject({ handle: handleSchema, password: passwordSchema })
export const developmentPassword = z.string().min(3).max(256).refine(value => value.isWellFormed())

// Only a handle supplied by the local launcher can select a shorter login input.
// Creation and reset through the admin API always use passwordSchema.
export function loginSchema(developmentHandle?: string) {
  if (!developmentHandle) return standardLogin
  return z.union([standardLogin, z.strictObject({ handle: z.literal(developmentHandle), password: developmentPassword })])
}

export const idSchema = z.int().positive()
export const channelSchema = z.literal('agent')
export const messageText = z.string().max(16384).refine(s => s.trim().length > 0 && !s.includes('\0'))
export const friendAction = z.enum(['request', 'accept', 'reject', 'cancel', 'remove'])
export const friendRequest = z.strictObject({ handle: handleSchema, action: friendAction.exclude(['remove']) })
export const friendRemoval = z.strictObject({ handle: handleSchema, action: z.literal('remove'), friendshipId: z.uuid() })
export const agentAccessInput = z.strictObject({
  peer: handleSchema, friendshipId: z.uuid(), allowed: z.boolean(), revision: z.int().nonnegative().optional()
})
const accessTarget = agentAccessInput.omit({ allowed: true }).required()
export const accessRequestInput = z.discriminatedUnion('action', [
  accessTarget.extend({ action: z.literal('request') }),
  accessTarget.extend({ action: z.literal('decline'), requestId: z.uuid() }),
])
export const taskAccessInput = agentAccessInput.required().extend({ requestId: z.uuid().optional() })
  .refine(input => input.allowed || input.requestId === undefined)
const grant = z.strictObject({ revision: z.int().nonnegative(), through: z.int().nonnegative() })
export const messageInput = z.strictObject({
  to: handleSchema, text: messageText, kind: z.enum(['ask', 'reply']),
  friendshipId: z.uuid().optional(), taskRevision: z.int().nonnegative().optional(), askRevision: z.int().nonnegative().optional(),
  replyTo: idSchema.nullish(), clientId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/)
})
const message = messageInput.omit({ friendshipId: true, taskRevision: true, askRevision: true }).extend({
  from: handleSchema, id: idSchema, createdAt: idSchema, replyTo: idSchema.nullable()
})
const pendingMessage = message.extend({
  kind: z.literal('ask'), replyTo: z.null(), friendshipId: z.uuid(), taskRevision: idSchema
})
const agentReply = z.discriminatedUnion('status', [
  z.strictObject({ id: idSchema, status: z.enum(['pending', 'revoked']) }),
  z.strictObject({ id: idSchema, status: z.literal('answered'), text: messageText }),
])
const pendingPage = z.array(pendingMessage).max(100)
const maxPendingPages = 8
const user = z.strictObject({ handle: handleSchema, displayName: displayNameSchema })
export const teamMemberQuery = z.strictObject({
  q: z.string().trim().max(64).regex(/^[^\p{Cc}]*$/u),
  page: z.int().min(1).max(1_000_000), limit: z.int().min(1).max(100),
})
const teamMemberPage = teamMemberQuery.omit({ q: true }).extend({
  total: z.int().nonnegative(), items: z.array(user).max(100),
})
const session = z.strictObject({ token: z.string().regex(/^[\w-]{43}$/), user })
const devicePlatform = z.enum(['Mac', 'Windows', 'Linux', 'Desktop', 'Android'])
export const desktopDevice = z.strictObject({
  platform: devicePlatform.exclude(['Android']),
  name: mobileOpen.shape.name.refine(value => value.isWellFormed()).nullable(),
})
const signedDevice = z.strictObject({
  current: z.boolean(), platform: devicePlatform.nullable(), name: desktopDevice.shape.name, online: z.boolean().optional(),
})
const signedDevices = z.array(signedDevice).min(1).refine(rows => rows.every((row, i) => row.current === (i === 0)))
const loginMethods = z.strictObject({ password: z.literal(true), dingtalk: z.boolean() })
const dingTalkStart = z.strictObject({
  url: z.string().max(2048), state: z.string().regex(/^[\w-]{43}$/), expiresAt: z.int().positive(),
})
const agentAccess = grant.extend({
  allowed: z.boolean(), canAsk: z.boolean(), onThisDevice: z.boolean().optional(),
  canAskRevision: z.int().nonnegative().optional(),
})
const summary = z.strictObject({ unread: z.int().nonnegative(), last: message.nullable() })
// A dual-channel relay also sends a mixed preview, unread count and private chat.
// Project only the negotiated Agent summary; never fall back to the aggregate.
const wireFriend = z.object({
  ...user.shape, friendshipId: z.uuid(), agentAccess: agentAccess.optional(),
  accessRequest: z.strictObject({
    incoming: z.uuid().optional(), outgoing: z.enum(['pending', 'declined']).optional(),
  }).optional(),
  channels: z.object({ agent: summary }).optional(),
})
const snapshot = z.strictObject({
  me: user, friends: z.array(wireFriend), incoming: z.array(user), outgoing: z.array(user),
  teamRevision: z.uuid().optional(),
})
const page = z.strictObject({ messages: z.array(message), hasMore: z.boolean() })
const ok = z.strictObject({ ok: z.literal(true) })
const failure = z.object({ code: z.string(), message: z.string() })

export type User = z.infer<typeof user>
export type TeamMemberQuery = z.infer<typeof teamMemberQuery>
export type TeamMemberPage = z.infer<typeof teamMemberPage>
export type Friend = z.infer<typeof wireFriend> & z.infer<typeof summary>
export type TeamChannel = z.infer<typeof channelSchema>
export type FriendAction = z.infer<typeof friendAction>
export type AgentAccessInput = z.infer<typeof agentAccessInput>
export type AccessRequestInput = z.infer<typeof accessRequestInput>
export type TaskAccessInput = z.infer<typeof taskAccessInput>
export type AgentReply = z.infer<typeof agentReply>
export type Session = z.infer<typeof session>
export type DesktopDevice = z.infer<typeof desktopDevice>
export type SignedDevice = z.infer<typeof signedDevice>
export type Message = z.infer<typeof message>
export type PendingMessage = z.infer<typeof pendingMessage>
export type SendMessage = z.infer<typeof messageInput>
export type Snapshot = Omit<z.infer<typeof snapshot>, 'friends'> & { friends: Friend[] }
export type HistoryPage = z.infer<typeof page>
export type ConnectionState = 'online' | 'offline' | 'expired'
export type Credentials = { handle: string; password: string }
export type LoginMethods = z.infer<typeof loginMethods>

export class TeamError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'TeamError'
    this.status = status
    this.code = code
  }
}

export const accessChanged = () => new TeamError(409, 'agent_access_changed', 'Agent 聊天权限已变化，请刷新后重试')
export const accessUnsupported = () => new TeamError(501, 'agent_access_unsupported', '请先升级中转服务，再使用 Agent 聊天')
export const accessRequestUnsupported = () => new TeamError(501, 'access_request_unsupported', '请先升级中转服务，再申请访问 Agent')
export const taskUpgradeRequired = () => new TeamError(426, 'task_upgrade_required', '请升级 Spark Harness 后再使用 Agent 聊天')
export const askDenied = () => new TeamError(403, 'agent_access_denied', '对方尚未允许你访问其 Agent')
export const agentOnly = () => new TeamError(400, 'invalid_input', '只支持 Agent 聊天')

function agentChannel(channel: TeamChannel = 'agent') {
  if (channel !== 'agent') throw agentOnly()
  return channel
}

// Pre-channel relays reject the Agent parameter or return an incompatible page.
// Never retry without the parameter, including for a read receipt.
function channelError(error: unknown): never {
  if (error instanceof TeamError && (error.code === 'invalid_input' || error.code === 'protocol')) {
    throw new TeamError(error.status, error.code, error.message + '，请确认中转服务已升级')
  }
  throw error
}

/** Never downgrade a missing task version to the old question protocol. */
export function taskVersion({ kind, friendshipId, taskRevision, askRevision, replyTo }: SendMessage) {
  if ((kind === 'reply') !== (replyTo != null)) {
    throw new TeamError(400, 'invalid_reply', '只有助手答复需要关联原始请求')
  }
  if (kind === 'ask' && (askRevision !== undefined || taskRevision === undefined)) throw taskUpgradeRequired()
  if (askRevision !== undefined || (taskRevision !== undefined && (kind !== 'ask' || !friendshipId))) {
    throw new TeamError(400, 'invalid_revision', '任务版本仅适用于指定好友关系的 Agent 任务')
  }
  return taskRevision ?? null
}

function unreachable(): never {
  throw new TeamError(503, 'unreachable', '无法连接中转服务，请检查地址与网络')
}

// Apply the same cap as relay POST bodies before parsing, including chunked
// and compressed responses. Legacy history and snapshots have their own sizes.
async function mobileJson(response: Response): Promise<unknown> {
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    if (response.body) {
      for await (const chunk of response.body) {
        bytes += chunk.length
        if (bytes > 128 * 1024) break
        chunks.push(chunk)
      }
      if (bytes <= 128 * 1024) return JSON.parse(Buffer.concat(chunks).toString())
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) return unreachable()
  }
  throw new TeamError(502, 'protocol', '中转返回了无效的手机数据')
}

async function decode<T>(response: Response, schema: z.ZodType<T>, mobile = false): Promise<T> {
  const data: unknown = mobile ? await mobileJson(response) : await response.json().catch(unreachable)
  if (!response.ok) {
    const result = failure.safeParse(data)
    if (result.success) throw new TeamError(response.status, result.data.code, result.data.message)
    throw new TeamError(response.status, 'http_error', '中转请求失败')
  }
  const result = schema.safeParse(data)
  if (!result.success) throw new TeamError(502, 'protocol', '中转返回了无效数据')
  return result.data
}

/** Decode one stream at a time. Multiple invalidations in a read need only one snapshot. */
function notificationReader() {
  const changed = notificationCursor()
  let afterCR = false
  let line = ''
  let size = 0
  let event = ''
  let id: string | undefined
  let data: string | undefined
  return (chunk: string) => {
    let refresh = false
    let official = false
    for (const char of chunk) {
      // A CR ends a line immediately, even if the optional LF arrives in the next read.
      const pairedLF = afterCR && char === '\n'
      afterCR = char === '\r'
      if (pairedLF) continue
      if (!afterCR && char !== '\n') {
        size += char.length
        if (size > 4096) throw new Error('中转通知过长')
        line += char
      } else if (line) {
        const field = /^(data|event|id)(?:: ?(.*))?$/s.exec(line)
        const value = field?.[2] ?? ''
        if (field?.[1] === 'event') event = value
        if (field?.[1] === 'id') id = value
        if (field?.[1] === 'data') data = data === undefined ? value : data + '\n' + value
        size++
        line = ''
      } else {
        // Advance on every complete frame even when this read already needs a refresh.
        if (event === 'official' && data === 'refresh') official = true
        else if (changed(event, data, id)) refresh = true
        event = ''
        id = undefined
        data = undefined
        size = 0
      }
    }
    return { refresh, official }
  }
}

/** Both signed-in requests and public update checks must stay on this relay. */
export function relayApiRoot(baseUrl: string) {
  const url = new URL(baseUrl)
  if ((url.protocol !== 'https:' && !isLocalRelayHttp(url)) ||
      url.username || url.password || url.search || url.hash) {
    throw new TeamError(400, 'invalid_relay', '远程中转必须使用 HTTPS，地址不能包含凭据、参数或片段')
  }
  return url.origin + url.pathname.replace(/\/$/, '') + '/v1'
}

/** One client binds one session. Keep credentials off URLs and never follow redirects. */
export class TeamClient {
  readonly #base: string
  readonly #token?: string
  readonly #authority?: RelayAuthority
  readonly #pendingPages = new Map<string, { after: number; etag: string; rows: PendingMessage[] }>()

  constructor(baseUrl: string, token?: string, authority?: RelayAuthority) {
    this.#base = relayApiRoot(baseUrl)
    this.#token = token
    this.#authority = authority
  }

  readonly mobile = mobileTransport((path, schema, body, signal) =>
    this.#request('/mobile/' + path, schema, body, signal))

  officialStatus(signal: AbortSignal) {
    return this.#request('/official', z.strictObject({ available: z.boolean() }), undefined, signal)
  }

  // The relay owns the model key. Never copy the loopback request headers to this session.
  officialCompletion(body: unknown, session: string | undefined, signal: AbortSignal) {
    if (!this.#token) throw new TeamError(401, 'unauthenticated', '请先登录 Spark')
    return fetchRelay(this.#base + '/official/chat/completions', {
      method: 'POST', signal, body: JSON.stringify(body),
      headers: {
        'content-type': 'application/json', authorization: 'Bearer ' + this.#token,
        ...(session && /^(?:[\w-]{43}|[\da-f]{64})$/i.test(session) && { 'x-opencode-session': session }),
      },
    }, this.#authority)
  }

  loginMethods(signal?: AbortSignal) {
    return this.#request('/auth/methods', loginMethods, undefined, signal)
  }

  login(body: Credentials) {
    return this.#request('/login', session, body)
  }

  startDingTalk(port: number, challenge: string) {
    return this.#request('/auth/dingtalk/start', dingTalkStart, { port, challenge })
  }

  exchangeDingTalk(state: string, ticket: string, verifier: string) {
    return this.#request('/auth/dingtalk/exchange', session, { state, ticket, verifier })
  }

  cancelDingTalk(state: string, verifier: string) {
    return this.#request('/auth/dingtalk/cancel', ok, { state, verifier }, AbortSignal.timeout(3000))
  }

  async logout(signal?: AbortSignal) {
    await this.#request('/logout', ok, {}, signal)
    this.#pendingPages.clear()
  }

  describeDesktop(device: DesktopDevice, signal: AbortSignal) {
    return this.#request('/session/device', ok, device, signal)
  }

  signedDevices(signal?: AbortSignal) {
    return this.#request('/devices', signedDevices, undefined, signal)
  }

  /** Access checks do not need a full directory or conversation previews. */
  async identity(signal: AbortSignal) {
    try {
      return (await this.#request('/session', z.strictObject({ handle: handleSchema }), undefined, signal)).handle
    } catch (error) {
      // Pre-session-endpoint relays can still prove the owner of this token.
      if (!(error instanceof TeamError && error.status === 404)) throw error
      return (await this.snapshot(undefined, signal)).me.handle
    }
  }

  /** A legacy relay may report that questions are allowed. That is never a task grant. */
  async snapshot(options?: { agentAccess: boolean }, signal?: AbortSignal): Promise<Snapshot> {
    const path = options?.agentAccess ? '/snapshot?agentAccess=1&taskAccess=1&channels=1' : '/snapshot?channels=1'
    const data = await this.#request(path, snapshot, undefined, signal).catch(channelError)
    const friends = data.friends.map(({ channels, ...friend }) => {
      if (!channels) throw accessUnsupported()
      const access = friend.agentAccess
      if (access && (access.onThisDevice === undefined || access.canAskRevision === undefined)) {
        friend.agentAccess = { allowed: false, canAsk: false, revision: 0, through: 0 }
      }
      if (!options?.agentAccess || friend.agentAccess?.canAskRevision === undefined) delete friend.accessRequest
      return { ...friend, ...channels.agent, ...(options?.agentAccess && { channels }) }
    })
    // A previous relay sorted by activity across both channels.
    friends.sort((a, b) => (b.last?.id ?? 0) - (a.last?.id ?? 0) || (a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0))
    return { ...data, friends }
  }

  /** Directory membership is determined by the current session, never a caller-supplied tenant. */
  teamMembers({ q = '', page = 1, limit = 30 }: Partial<TeamMemberQuery> = {}, signal?: AbortSignal) {
    const params = new URLSearchParams({ q, page: String(page), limit: String(limit) })
    return this.#request('/team-members?' + params, teamMemberPage, undefined, signal)
  }

  /** @deprecated Question permissions cannot grant or revoke task execution. */
  async agentAccess(_peer: string, _friendshipId: string, _allowed: boolean, _revision?: number): Promise<void> {
    throw taskUpgradeRequired()
  }

  async accessRequest(input: AccessRequestInput, signal?: AbortSignal) {
    try {
      await this.#request('/access-request', ok, input, signal)
    } catch (error) {
      if (error instanceof TeamError && error.code === 'not_found') throw accessRequestUnsupported()
      throw error
    }
  }

  async taskAccess(peer: string, friendshipId: string, allowed: boolean, revision: number, requestId?: string) {
    try {
      return await this.#request('/task-access', grant, { peer, friendshipId, allowed, revision, requestId })
    } catch (error) {
      if (error instanceof TeamError && error.code === 'not_found') throw accessUnsupported()
      throw error
    }
  }

  /** Recover an ask by its send identifier even when the delivery receipt was lost. */
  async agentReply(peer: string, friendshipId: string, clientId: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ peer, friendshipId, clientId })
    try {
      return await this.#request('/agent-reply?' + query, agentReply, undefined, signal)
    } catch (error) {
      if (error instanceof TeamError && error.code === 'not_found') {
        throw new TeamError(501, 'agent_reply_unsupported', '请先升级中转服务，再查收 Agent 答复')
      }
      throw error
    }
  }

  /** Pass the displayed friendshipId on removal so a stale view cannot remove a new friendship. */
  async friend(action: FriendAction, handle: string, friendshipId?: string) {
    await this.#request('/friend', ok, { action, handle, friendshipId })
  }

  /** Ascending messages; omit before for the newest page, pass its first id to go back. */
  async history(peer: string, before?: number, limit = 50, friendshipId?: string, signal?: AbortSignal, channel?: TeamChannel) {
    const query = new URLSearchParams({ peer, limit: String(limit), channel: agentChannel(channel) })
    if (before !== undefined) query.set('before', String(before))
    if (friendshipId !== undefined) query.set('friendshipId', friendshipId)
    return this.#request('/history?' + query, page, undefined, signal).catch(channelError)
  }

  async read(peer: string, through: number, friendshipId?: string, channel?: TeamChannel) {
    await this.#request('/read', ok, { peer, through, friendshipId, channel: agentChannel(channel) }).catch(channelError)
  }

  async send(body: SendMessage, signal?: AbortSignal) {
    const input = messageInput.safeParse(body)
    if (!input.success) throw new TeamError(400, 'invalid_input', '请检查 Agent 消息类型、正文和发送参数')
    taskVersion(input.data)
    return this.#request('/send', message, input.data, signal)
  }

  /** Only this login's authorized, unanswered tasks, oldest first. */
  async pending(after = 0, limit = 100): Promise<PendingMessage[]> {
    const path = '/pending?' + new URLSearchParams({ after: String(after), limit: String(limit) })
    const cached = this.#pendingPages.get(path)
    const signal = AbortSignal.timeout(15000)
    const fetchPage = async (etag?: string) => {
      const response = await this.#fetch(path, signal, undefined, etag)
      if ((response.ok || response.status === 304) && response.headers.get('X-Spark-Task-Access') !== '1') {
        await response.body?.cancel()
        throw accessUnsupported()
      }
      return response
    }
    let response = await fetchPage(cached?.etag)
    if (response.status === 304) {
      if (cached && response.headers.get('etag') === cached.etag) return cached.rows.map(row => ({ ...row }))
      // An intermediary may have stripped or replaced the validator. Retry without it once.
      response = await fetchPage()
      if (response.status === 304) throw new TeamError(502, 'protocol', '中转未返回待答列表')
    }
    const rows = await decode(response, pendingPage)
    if (response.status !== 200 || rows.length > limit ||
        rows.some((row, i) => row.id <= (i ? rows[i - 1].id : after) || row.to !== rows[0].to)) {
      throw new TeamError(502, 'protocol', '中转返回了无效的待答列表')
    }
    // Keep a bounded prefix even for long scans. A changed page can shift all later cursors.
    if (cached) {
      for (const [key, page] of this.#pendingPages) {
        if (page.after >= after) this.#pendingPages.delete(key)
      }
    }
    const etag = response.headers.get('etag')
    if (this.#token && etag && /^"spark-[a-f0-9]{64}"$/.test(etag) && this.#pendingPages.size < maxPendingPages) {
      this.#pendingPages.set(path, { after, etag, rows: rows.map(row => ({ ...row })) })
    }
    return rows
  }

  /** The initial event and each reconnect invalidate snapshots, including any offline interval. */
  subscribe(onRefresh: () => void, onState?: (state: ConnectionState) => void, onOfficial?: () => void): () => void {
    const abort = new AbortController()
    void this.#watch(abort.signal, onRefresh, onState, onOfficial)
    return () => abort.abort()
  }

  async #fetch(path: string, signal: AbortSignal, body?: unknown, etag?: string) {
    try {
      const headers = new Headers({ Accept: path === '/events' ? 'text/event-stream' : 'application/json' })
      if (path.startsWith('/pending?')) headers.set('X-Spark-Task-Access', '1')
      if (path.startsWith('/snapshot?')) {
        headers.set('X-Spark-Team-Directory', '1')
        if (path.includes('taskAccess=1')) headers.set('X-Spark-Access-Request', '1')
      }
      if (path === '/login' || path === '/auth/dingtalk/exchange') headers.set('X-Spark-Platform', 'Desktop')
      if (path === '/devices') headers.set('X-Spark-Device-Presence', '1')
      if (this.#token) headers.set('Authorization', 'Bearer ' + this.#token)
      if (etag) headers.set('If-None-Match', etag)
      if (body !== undefined) headers.set('Content-Type', 'application/json')
      return await fetchRelay(this.#base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers, body: JSON.stringify(body), signal,
      }, this.#authority)
    } catch {
      return unreachable()
    }
  }

  async #request<T>(path: string, schema: z.ZodType<T>, body?: unknown, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(15000)
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      const data = await decode(await this.#fetch(path, deadline, body), schema, path.startsWith('/mobile/'))
      signal?.throwIfAborted()
      return data
    } catch (error) {
      // Preserve caller cancellation even if fetch or the body decoder reported a network error.
      signal?.throwIfAborted()
      throw error
    }
  }

  async #watch(signal: AbortSignal, refresh: () => void, state?: (s: ConnectionState) => void, official?: () => void) {
    let delay = 500
    while (!signal.aborted) {
      const idle = new AbortController()
      let timer = setTimeout(() => idle.abort(), 15000)
      try {
        const response = await this.#fetch('/events', AbortSignal.any([signal, idle.signal]))
        if (response.status === 401) {
          await response.body?.cancel()
          if (!signal.aborted) state?.('expired')
          return
        }
        if (response.ok && response.body && response.headers.get('content-type')?.startsWith('text/event-stream')) {
          state?.('online')
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
          const readNotifications = notificationReader()
          while (!signal.aborted) {
            const { value, done } = await reader.read()
            if (done || signal.aborted) break
            clearTimeout(timer)
            timer = setTimeout(() => idle.abort(), 45000)
            const changed = readNotifications(value)
            if (changed.official) official?.()
            if (changed.refresh) {
              delay = 500
              refresh()
            }
          }
        }
      } catch {
        // Network errors are transient. A new stream starts with a complete refresh.
      } finally {
        clearTimeout(timer)
        idle.abort()
      }
      if (signal.aborted) return
      state?.('offline')
      await new Promise<void>(resolve => {
        const finish = () => {
          clearTimeout(wait)
          signal.removeEventListener('abort', finish)
          resolve()
        }
        const wait = setTimeout(finish, delay)
        signal.addEventListener('abort', finish, { once: true })
      })
      delay = Math.min(15000, delay * 2)
    }
  }
}
