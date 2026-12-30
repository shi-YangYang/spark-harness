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
  /** Undefined continues the bound thread; null means an unresolved or ambiguous address. */
  recipient?: string | null
  used: boolean
}
type Scope = { turn: Turn; signal: AbortSignal }
type Address = { peer: string; friendshipId: string }
type Ask = { clientId: string; questionId: number | null }

const denied = (message: string) => ({ status: 'denied', message })
const unknown = { status: 'unconfirmed', message: '发送未确认。请稍后查收，不要自动重新发送。' }
const submitted = '只能确认任务已提交到中转，无法确认对方是否收到、已读或执行。'
const invalidThread = '此会话的账号或好友关系已变化，请新建好友模式会话。'

// A directory lookup may precede the task, but arbitrary prose cannot introduce an address.
const requestStart = /^(?:(?:请|麻烦)\s*)?(?:你\s*)?(?:(?:能否|能不能|可不可以|可以)\s*)?(?:(?:帮我|先|再)\s*){0,2}/u
const directoryLookup = /^(?:list(?:_friends)?|(?:查[看询找]?|列出?|看看?|搜索?)\s*(?:(?:一下|下)\s*)?(?:我的\s*)?(?:好友|联系人)(?:列表|名单)?)\s*(?:[,，；;。]\s*|(?=然后|接着|再))/u
const addressVerb = /^(查找|让|询问|问问?|叫|交给|给|找|联系|通知|委托|交由|告诉|转告)\s*/u
// Punctuation alone can start a directive, but not a bare @mention (e.g. a URL ending in ,@name).
const nextClause = /[,，；;。！？]|((?:然后|接着|并且?|再|改)\s*|\s(?=@))/gu
const sequence = /^(?:然后|接着|并且?|再)\s*/u
const quotation = /“[^”]*”?|‘[^’]*’?|「[^」]*」?|『[^』]*』?|"[^"]*"?|'[^']*'?|`[^`]*`?/gu
const markedName = /^([\p{L}\p{N}_-]+?)\s*(的\s*agent\b|[,，:：](?![\\/]))/u
const pronounStart = /^(?:他|她|它|对方)/u
const questionStart = /^(?:一次|几|哪|谁|什么|为什么|怎么|何时|是否|能否|[今明后]天)/u
const fileOrPath = /^@?[\p{L}\p{N}_-]+(?::?[\\/]|\.(?=\S))/u
const addressEnd = /^(?:$|[\s\p{Script=Han}，。！？；：、()（）,:;!]|[.?](?:\s|$))/u
const mention = /^@([\w-]+)(?=$|[\s\p{Script=Han}、]|[,，]@|[，。！？；：]\p{Script=Han}|[，。！？；：,.:;!?](?:$|\s))/u

/** Resolve the recipient from the owner's words, not a tool result or imported background. */
function recipient(text: string, friends: Friend[]) {
  const input = text.trimStart().toLowerCase()
  const request = input.replace(requestStart, '')
  const lookup = directoryLookup.exec(request)
  const task = lookup ? request.slice(lookup[0].length).replace(sequence, '') : input
  const first = openingRecipient(task, friends, lookup ? 'directive' : 'opening')
  // An unquoted mention or later directive may veto the opening, never authorize a new destination.
  const unquoted = task.replace(quotation, '…')
  for (const boundary of unquoted.matchAll(nextClause)) {
    const directive = unquoted.slice(boundary.index + boundary[0].length).trimStart()
    if (!boundary[1] && directive.startsWith('@')) continue
    const other = openingRecipient(directive, friends, boundary[1] ? 'directive' : 'body')
    if (other !== undefined && other !== first) return null
  }
  return first
}

function openingRecipient(input: string, friends: Friend[], position: 'opening' | 'directive' | 'body') {
  const request = input.replace(requestStart, '')
  const action = addressVerb.exec(request)
  const verb = action?.[1]
  if (!action && position !== 'opening' && !input.startsWith('@')) return undefined
  const raw = action ? request.slice(action[0].length) : input.replace(/^(?:请|麻烦)\s*/u, '')
  const shortAsk = verb === '问' && raw.startsWith('下')
  const slot = raw.replace(shortAsk ? /^下\s*/u : /^一下\s*/u, '').replace(/^好友\s*/u, '')
  const asking = verb === '问' || verb === '问问' || verb === '询问'

  const named = new Set<string>()
  let unresolved = false
  // “的 Agent” fixes the full name. A comma can also end a question after an addressee.
  function fitsMarker([, full, delimiter]: RegExpExecArray, name: string) {
    if (full === name) return true
    if (delimiter.startsWith('的') || !questionStart.test(full.slice(name.length))) return false
    return !friends.some(f => f.handle === full || f.displayName.toLowerCase() === full)
  }

  function readName(slot: string, end = addressEnd) {
    if (fileOrPath.test(slot)) return 0
    if (slot.startsWith('@')) {
      const match = mention.exec(slot)
      if (!match) return 0
      named.add(match[1])
      return match[0].length
    }
    const mark = markedName.exec(slot)
    // A pronoun is not a nickname, even without a space before the question. Longer names still count.
    const pronoun = asking ? pronounStart.exec(slot)?.[0] : undefined
    let length = 0
    for (const { handle, displayName } of friends) {
      for (const name of [handle, displayName.toLowerCase()]) {
        if (name === pronoun || !slot.startsWith(name)) continue
        if (!end.test(slot.slice(name.length)) || (mark && !fitsMarker(mark, name))) continue
        named.add(handle)
        length = Math.max(length, name.length)
      }
    }
    return length
  }
  // A second addressee, including an unknown one, cannot fall back to the first.
  function address(slot: string, end?: RegExp) {
    let length = readName(slot, end)
    while (length && named.size === 1) {
      const tail = slot.slice(length)
      const link = /^\s*(?:的\s*agent\s*)?(?:[与和或及、]\s*|(?:[,，]\s*)?(?=@))/u.exec(tail)
      if (!link) return
      slot = tail.slice(link[0].length)
      length = readName(slot)
      if (!length) unresolved = true
    }
  }

  // In 问下…, 下 may also be the first character of a real nickname. Check both readings.
  if (shortAsk && /^下\S/u.test(raw)) address(raw)
  address(slot, verb === '查找' ? /^\s*[,，:：]/u : addressEnd)
  if (unresolved || named.size > 1) return null
  if (named.size) return named.values().next().value
  // A plain “，问问…” can be the task body. “再问/改问” opens another recipient slot.
  if (!verb || verb === '查找' || fileOrPath.test(slot)) return undefined
  const pronoun = asking && pronounStart.exec(slot)?.[0]
  const mark = markedName.exec(slot)
  if (mark) return pronoun && fitsMarker(mark, pronoun) ? undefined : null
  if (!asking || pronoun || questionStart.test(slot) || position === 'body') return undefined
  return /^[\p{L}\p{N}_-]/u.test(slot) ? null : undefined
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
        ? { ...result, message: submitted + '暂无回复。可在本会话点「查看 Agent 聊天」，或稍后再查收。' }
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
      return denied('无法核对收件人。请本人回复 @账号 或唯一昵称即可，不用重写任务。不要提议代填账号。')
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
      // Losing permission to read a reply cannot undo the relay's acceptance.
      return { status: 'sent', id, message: submitted + '暂时无法核对是否有回复。请稍后再查收。' }
    } finally {
      clearTimeout(timer)
    }
  }

  return { begin, friendRecipient, list, ask, reply, contextSignal }
}
