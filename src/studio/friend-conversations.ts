import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { transaction } from '../shared/database.ts'
import { handleSchema, idSchema, messageText, TeamError } from '../shared/team.ts'
import type { Social } from './social.ts'

export const friendPresetId = 'spark-friends'
type Thread = { relay: string; owner: string; peer: string | null; friendshipId: string | null }
type Scope = { sessionId: string; signal: AbortSignal }
type Address = { peer: string; friendshipId: string }
type Ask = { clientId: string; questionId: number | null }

const denied = (message: string) => ({ status: 'denied', message })
const unknown = { status: 'unconfirmed', message: '发送未确认。请稍后查收，不要自动重新发送。' }
const invalidThread = '此会话的账号或好友关系已变化，请新建好友模式会话。'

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

  function directory({ sessionId, signal }: Scope) {
    signal.throwIfAborted()
    if (isPeer(sessionId)) throw new TeamError(403, 'not_owner', '来信不能使用好友工具')
    const current = social.agentDirectory()
    const thread = select.get(sessionId) as Thread | undefined
    if (!thread) {
      db.prepare('INSERT INTO local_friend_threads (sessionId, relay, owner) VALUES (?, ?, ?)')
        .run(sessionId, social.relay, current.owner)
    } else if (thread.owner !== current.owner || thread.relay !== social.relay ||
        (thread.peer && !current.friends.some(f => f.handle === thread.peer && f.friendshipId === thread.friendshipId))) {
      throw new TeamError(409, 'friendship_changed', invalidThread)
    }
    return { ...current, thread }
  }

  function list(scope: Scope) {
    const { friends, taskAccessSupported } = directory(scope)
    if (!taskAccessSupported) return denied('请先升级中转服务。')
    return { status: 'ok', friends: friends.map(({ handle, displayName, agentAccess }) => ({
      handle, displayName, canAsk: agentAccess?.canAsk,
    })) }
  }

  /** Bind the same owner as the tools and cancel consent or reading when that authority ends. */
  function contextSignal(scope: Scope) {
    try {
      const { friends, thread, accessSignal, taskAccessSupported } = directory(scope)
      if (taskAccessSupported && friends.some(f => (!thread?.peer || thread.friendshipId === f.friendshipId) &&
          f.agentAccess?.canAsk && f.agentAccess.canAskRevision !== undefined)) {
        return AbortSignal.any([scope.signal, accessSignal])
      }
    } catch (error) {
      if (!(error instanceof TeamError)) throw error
    }
  }

  async function lookup(ref: Address, ask: Ask, signal: AbortSignal) {
    try {
      const result = await social.agentReply({ ...ref, clientId: ask.clientId }, signal)
      if (ask.questionId === null) remember.run(result.id, ask.clientId)
      return result
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof TeamError && error.code === 'unknown_request' && ask.questionId === null) return unknown
      throw error
    }
  }

  async function reply(scope: Scope, id?: number) {
    const { thread } = directory(scope)
    if (!thread?.peer || !thread.friendshipId || (id !== undefined && !idSchema.safeParse(id).success)) {
      return denied('本会话中没有对应的任务。')
    }
    const ask = db.prepare(`
      SELECT clientId, questionId FROM local_friend_asks
      WHERE sessionId = ? AND (? IS NULL OR questionId = ?) ORDER BY seq DESC LIMIT 1
    `).get(scope.sessionId, id ?? null, id ?? null) as Ask | undefined
    if (!ask) return denied('本会话中没有对应的任务。')
    return lookup({ peer: thread.peer, friendshipId: thread.friendshipId }, ask, scope.signal)
  }

  async function ask(scope: Scope, callId: string, handle: string, text: string, confirm: (signal: AbortSignal) => Promise<boolean>) {
    if (!handleSchema.safeParse(handle).success || !messageText.safeParse(text).success ||
        !text.isWellFormed() || /[\p{Cc}\p{Bidi_Control}]/u.test(text.replace(/[\n\r\t]/g, ''))) {
      return denied('请核对好友账号和任务正文。')
    }
    const { sessionId, signal } = scope
    const { friends, thread, check, accessSignal, taskAccessSupported } = directory(scope)
    if (thread?.peer && thread.peer !== handle) return denied('一个会话只联系一位好友。请新建好友模式会话。')
    const friend = friends.find(f => f.handle === handle)
    if (!friend) return denied('请先在「好友」中添加这个账号。')
    const { friendshipId, agentAccess } = friend
    const ref = { peer: handle, friendshipId }
    const clientId = createHash('sha256').update(JSON.stringify([sessionId, callId, friendshipId, text])).digest('hex')
    const existing = db.prepare('SELECT clientId, questionId FROM local_friend_asks WHERE clientId = ?').get(clientId)
    if (existing) return lookup(ref, existing as Ask, signal)
    if (!taskAccessSupported || agentAccess?.canAskRevision === undefined) return denied('请先升级中转服务。')
    if (!agentAccess.canAsk) return denied('对方未授权访问 Agent。')
    const taskRevision = agentAccess.canAskRevision

    if (!await confirm(AbortSignal.any([signal, accessSignal]))) return { status: 'cancelled', message: '已取消，未发送。' }
    signal.throwIfAborted()
    check()
    const latest = directory(scope)
    const current = latest.friends.find(f => f.handle === handle && f.friendshipId === friendshipId)
    if (accessSignal.aborted || (latest.thread?.peer && latest.thread.peer !== handle) ||
        !current?.agentAccess?.canAsk || current.agentAccess.canAskRevision !== taskRevision) {
      return denied('好友关系或 Agent 授权已变化，未发送。')
    }

    // Journal before dispatch. Cancellation or a lost receipt must still allow a query, never a blind retry.
    transaction(db, () => {
      db.prepare('UPDATE local_friend_threads SET peer = ?, friendshipId = ? WHERE sessionId = ?')
        .run(handle, friendshipId, sessionId)
      db.prepare('INSERT INTO local_friend_asks (sessionId, clientId) VALUES (?, ?)').run(sessionId, clientId)
    })
    let id: number
    try {
      const sent = await social.send({ ...ref, text, kind: 'ask', clientId, taskRevision }, signal)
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

    // A receipt confirms submission only. Longer tasks remain queryable through the same thread.
    await delay(2200, undefined, { signal })
    try {
      check()
      return await lookup(ref, { clientId, questionId: id }, AbortSignal.any([signal, AbortSignal.timeout(1000)]))
    } catch {
      signal.throwIfAborted()
      // Losing permission to read a reply cannot undo the relay's confirmed delivery.
      return { status: 'sent', id, message: '任务已提交，执行结果尚未确认。请稍后查收。' }
    }
  }

  return { list, ask, reply, contextSignal }
}
