import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../shared/database.ts'
import type { FriendRecipient } from '../shared/studio.ts'
import { accessChanged, handleSchema, idSchema, messageText, TeamError, type Friend } from '../shared/team.ts'
import type { Social } from './social.ts'

export const friendPresetId = 'spark-friends'
type Thread = { relay: string; owner: string; peer: string | null; friendshipId: string | null }
type Turn = {
  sessionId: string
  origin: ReturnType<Social['agentDirectory']>
  /** Undefined continues the bound thread; null means more than one possible recipient. */
  recipient?: string | null
  used: boolean
}
type Scope = { turn: Turn; signal: AbortSignal }
type Address = { peer: string; friendshipId: string }
type Ask = { clientId: string; questionId: number | null }

const denied = (message: string) => ({ status: 'denied', message })
const unknown = { status: 'unconfirmed', message: '发送未确认。请稍后查收，不要自动重新发送。' }
const invalidThread = '此会话的账号或好友关系已变化，请新建好友模式会话。'

// Only the opening can introduce a bare name. A lookup needs a separate task clause.
const addressStart = /^(?:(?:请|麻烦)\s*)?(?:(查找)|让|询问|问问?|叫|交给|给|找|联系|通知|委托|交由|告诉|转告)?\s*(?:一下\s*)?(?:好友\s*)?/u
const addressEnd = /^(?:$|[\s\p{Script=Han}，。！？；：、()（）,:;!]|[.?](?:\s|$))/u
const mention = /^@([\w-]+)(?=$|[\s\p{Script=Han}、]|[,，]@|[，。！？；：]\p{Script=Han}|[，。！？；：,.:;!?](?:$|\s))/u

/** Resolve the recipient from the owner's words, not a tool result or imported background. */
function recipient(text: string, friends: Friend[]) {
  const input = text.trimStart().toLowerCase()
  const named = new Set<string>()
  function readName(slot: string, end = addressEnd) {
    if (slot.startsWith('@')) {
      const match = mention.exec(slot)
      if (!match) return 0
      named.add(match[1])
      return match[0].length
    }
    let length = 0
    for (const { handle, displayName } of friends) {
      for (const name of [handle, displayName.toLowerCase()]) {
        if (slot.startsWith(name) && end.test(slot.slice(name.length))) {
          named.add(handle)
          length = Math.max(length, name.length)
        }
      }
    }
    return length
  }
  // Only a conjunction immediately following the addressee can extend the address.
  function address(slot: string, end?: RegExp) {
    let length = readName(slot, end)
    while (length && named.size === 1) {
      const tail = slot.slice(length)
      const link = /^\s*(?:[与和或及、]|[,，](?=@))\s*/u.exec(tail)
      if (!link) return
      slot = tail.slice(link[0].length)
      length = readName(slot)
    }
  }

  const start = addressStart.exec(input)!
  const slot = input.slice(start[0].length)
  address(slot, start[1] ? /^\s*[,，:：]/u : addressEnd)
  // Outside the opening address or its list, only whitespace can start a new mention.
  for (const gap of slot.matchAll(/\s(?=@)/gu)) {
    address(slot.slice(gap.index + 1))
    if (named.size > 1) return null
  }
  return named.size > 1 ? null : named.values().next().value
}

/** Bind the native owner session, not a model-supplied user or request identifier. */
export function friendConversations(db: DatabaseSync, social: Social, isPeer: (id: string) => boolean) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_friend_threads (
      sessionId TEXT PRIMARY KEY, relay TEXT NOT NULL, owner TEXT NOT NULL, peer TEXT, friendshipId TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS local_friend_asks (
      seq INTEGER PRIMARY KEY, sessionId TEXT NOT NULL REFERENCES local_friend_threads,
      clientId TEXT NOT NULL UNIQUE, questionId INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS local_thread_order ON local_friend_asks (sessionId, seq);
  `)
  const select = db.prepare('SELECT * FROM local_friend_threads WHERE sessionId = ?')
  const remember = db.prepare('UPDATE local_friend_asks SET questionId = ? WHERE clientId = ?')

  function begin(sessionId: string, text: string): Turn {
    if (isPeer(sessionId)) throw new TeamError(403, 'not_owner', '来信不能使用好友工具')
    const origin = social.agentDirectory()
    db.prepare('INSERT INTO local_friend_threads (sessionId, relay, owner) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
      .run(sessionId, social.relay, origin.owner)
    return { sessionId, origin, recipient: recipient(text, origin.friends), used: false }
  }

  function matches(thread: Thread, origin: Turn['origin']) {
    return thread.owner === origin.owner && thread.relay === social.relay &&
      (!thread.peer || origin.friends.some(f => f.handle === thread.peer && f.friendshipId === thread.friendshipId))
  }

  function friendRecipient(sessionId: string): FriendRecipient {
    const origin = social.agentDirectory()
    if (isPeer(sessionId)) return { status: 'unavailable' }
    const thread = select.get(sessionId) as Thread | undefined
    if (!thread) return { status: 'unbound' }
    if (!matches(thread, origin)) return { status: 'unavailable' }
    return thread.peer && thread.friendshipId
      ? { status: 'bound', friendshipId: thread.friendshipId }
      : { status: 'unbound' }
  }

  function directory({ turn: { sessionId, origin }, signal }: Scope) {
    signal.throwIfAborted()
    origin.check()
    if (origin.accessSignal.aborted) throw accessChanged()
    const thread = select.get(sessionId) as Thread
    if (!matches(thread, origin)) {
      throw new TeamError(409, 'friendship_changed', invalidThread)
    }
    return { ...origin, thread }
  }

  function list(scope: Scope) {
    const { friends, taskAccessSupported } = directory(scope)
    if (!taskAccessSupported) return denied('请先升级中转服务。')
    return { status: 'ok', friends: friends.map(({ handle, displayName, agentAccess }) => ({
      handle, displayName, canAsk: agentAccess?.canAsk,
    })) }
  }

  /** Both the opt-in and the authority to start a friend task must be live. */
  function contextSignal(scope: Scope) {
    const consent = scope.turn.origin.summarySignal
    if (!consent || consent.aborted) return
    try {
      const { friends, thread, accessSignal, taskAccessSupported } = directory(scope)
      const peer = thread.peer ?? scope.turn.recipient
      if (taskAccessSupported && friends.some(f => (peer === undefined || peer === f.handle) &&
          f.agentAccess?.canAsk && f.agentAccess.canAskRevision !== undefined)) {
        return AbortSignal.any([scope.signal, accessSignal, consent])
      }
    } catch (error) {
      if (!(error instanceof TeamError)) throw error
    }
  }

  async function lookup(ref: Address, ask: Ask, signal: AbortSignal) {
    try {
      const result = await social.agentReply({ ...ref, clientId: ask.clientId }, signal)
      signal.throwIfAborted()
      if (ask.questionId !== null && result.id !== ask.questionId) {
        throw new TeamError(502, 'protocol', '中转返回的任务与请求不符。')
      }
      if (ask.questionId === null) remember.run(result.id, ask.clientId)
      return result.status === 'pending'
        ? { ...result, message: '任务已提交，还没收到回复，无法确认是否完成。可在本会话点「查看 Agent 聊天」，或稍后再查收。' }
        : result
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof TeamError && error.code === 'unknown_request' && ask.questionId === null) return unknown
      throw error
    }
  }

  async function reply(scope: Scope, id?: number) {
    // Looking up a reply can put remote text in the next model step. It cannot initiate a new task.
    scope.turn.used = true
    const { thread, accessSignal } = directory(scope)
    if (!thread.peer || !thread.friendshipId || (id !== undefined && !idSchema.safeParse(id).success)) {
      return denied('本会话中没有对应的任务。')
    }
    const ask = db.prepare(`
      SELECT clientId, questionId FROM local_friend_asks
      WHERE sessionId = ? AND (? IS NULL OR questionId = ?) ORDER BY seq DESC LIMIT 1
    `).get(scope.turn.sessionId, id ?? null, id ?? null) as Ask | undefined
    if (!ask) return denied('本会话中没有对应的任务。')
    return lookup({ peer: thread.peer, friendshipId: thread.friendshipId }, ask, AbortSignal.any([scope.signal, accessSignal]))
  }

  async function ask(scope: Scope, callId: string, handle: string, text: string) {
    const { turn, signal } = scope
    const { sessionId, used } = turn
    turn.used = true
    if (!handleSchema.safeParse(handle).success || !messageText.safeParse(text).success ||
        !text.isWellFormed() || /[\p{Cc}\p{Bidi_Control}]/u.test(text.replace(/[\n\r\t]/g, ''))) {
      return denied('好友账号或任务正文无效。')
    }
    const { friends, thread, check, accessSignal, taskAccessSupported } = directory(scope)
    if (thread.peer && thread.peer !== handle) return denied('一个会话只联系一位好友。请新建好友模式会话。')
    if ((turn.recipient === undefined ? thread.peer : turn.recipient) !== handle) {
      return denied('请在消息中指定好友账号或唯一昵称。')
    }
    const friend = friends.find(f => f.handle === handle)
    if (!friend) return denied('请先在「好友」中添加这个账号。')
    const { friendshipId, agentAccess } = friend
    const ref = { peer: handle, friendshipId }
    const clientId = createHash('sha256').update(JSON.stringify([sessionId, callId, friendshipId, text])).digest('hex')
    const existing = db.prepare('SELECT clientId, questionId FROM local_friend_asks WHERE clientId = ?').get(clientId)
    const live = AbortSignal.any([signal, accessSignal])
    if (existing) return lookup(ref, existing as Ask, live)
    if (used) return denied('本轮已提交或查收过任务，不再转发或重试。')
    if (!taskAccessSupported || agentAccess?.canAskRevision === undefined) return denied('请先升级中转服务。')
    if (!agentAccess.canAsk) return denied('对方未授权访问 Agent。')
    const taskRevision = agentAccess.canAskRevision

    // Journal before dispatch. Cancellation or a lost receipt must still allow a query, never a blind retry.
    transaction(db, () => {
      db.prepare('UPDATE local_friend_threads SET peer = ?, friendshipId = ? WHERE sessionId = ?')
        .run(handle, friendshipId, sessionId)
      db.prepare('INSERT INTO local_friend_asks (sessionId, clientId) VALUES (?, ?)').run(sessionId, clientId)
    })
    let id: number
    try {
      const sent = await social.send({ ...ref, text, kind: 'ask', clientId, taskRevision }, live)
      id = sent.id
      remember.run(id, clientId)
    } catch (error) {
      signal.throwIfAborted()
      // A local account switch detected after send does not prove the relay didn't receive it.
      if (error instanceof TeamError && error.code !== 'session_changed' && error.code !== 'friendship_changed'
          && [400, 401, 403, 409, 426, 429, 501].includes(error.status)) {
        db.prepare('DELETE FROM local_friend_asks WHERE clientId = ?').run(clientId)
        throw error
      }
      return unknown
    }

    // A newer message can hide the reply in a coalesced snapshot. Even without a hint,
    // look up this exact receipt once at the deadline. Never poll or resubmit.
    let timer: NodeJS.Timeout | undefined
    try {
      await social.waitForReplyHint({ ...ref, id }, 7000, live)
      live.throwIfAborted()
      check()
      const deadline = new AbortController()
      timer = setTimeout(() => deadline.abort(), 1000)
      return await lookup(ref, { clientId, questionId: id }, AbortSignal.any([live, deadline.signal]))
    } catch {
      signal.throwIfAborted()
      // Losing permission to read a reply cannot undo the relay's confirmed delivery.
      return { status: 'sent', id, message: '任务已提交，暂时无法确认是否完成。请稍后再查收。' }
    } finally {
      clearTimeout(timer)
    }
  }

  return { begin, friendRecipient, list, ask, reply, contextSignal }
}
