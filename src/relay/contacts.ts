import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  TeamError, accessChanged, askDenied, type AgentAccessInput, type Friend, type FriendAction, type Message, type Snapshot,
  type TeamChannel, type User,
} from '../shared/team.ts'
import { transaction } from '../shared/database.ts'

type Link = { id: string; requester: string; state: 'pending' | 'accepted' }
type AccessRow = { allowed: number; revision: number; through: number }
type SummaryRow = User & Omit<Link, 'id'> & AccessRow & {
  friendshipId: string; channel: TeamChannel; unread: number; canAsk: number; canAskRevision: number
} & (Message | { id: null })

export class Contacts {
  readonly #db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.#db = db
    db.exec(`
      CREATE TABLE IF NOT EXISTS friendships (
        id TEXT PRIMARY KEY,
        lo TEXT NOT NULL REFERENCES users, hi TEXT NOT NULL REFERENCES users,
        requester TEXT NOT NULL CHECK(requester IN (lo, hi)),
        state TEXT NOT NULL CHECK(state IN ('pending', 'accepted', 'closed')),
        readLo INTEGER NOT NULL DEFAULT 0, readHi INTEGER NOT NULL DEFAULT 0,
        CHECK(lo < hi)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS active_pair ON friendships(lo, hi) WHERE state <> 'closed';
      CREATE INDEX IF NOT EXISTS active_high ON friendships(hi) WHERE state <> 'closed';
      CREATE TABLE IF NOT EXISTS agent_access (
        friendshipId TEXT NOT NULL REFERENCES friendships, recipient TEXT NOT NULL REFERENCES users,
        allowed INTEGER NOT NULL CHECK(allowed IN (0, 1)), revision INTEGER NOT NULL, through INTEGER NOT NULL,
        PRIMARY KEY (friendshipId, recipient)
      ) STRICT;
    `)
  }

  #link(me: string, peer: string) {
    return this.#db.prepare(`
      SELECT id, requester, state FROM friendships
      WHERE lo = min(?, ?) AND hi = max(?, ?) AND state <> 'closed'
    `).get(me, peer, me, peer) as Link | undefined
  }

  requireFriend(me: string, peer: string, expectedId?: string) {
    const link = this.#link(me, peer)
    if (link?.state !== 'accepted') throw new TeamError(403, 'not_friends', '仅好友可访问该会话')
    if (expectedId !== undefined && expectedId !== link.id) {
      throw new TeamError(409, 'friendship_changed', '好友关系已变化，请重新打开会话')
    }
    return link.id
  }

  #access(friendshipId: string, recipient: string) {
    return this.#db.prepare('SELECT allowed, revision, through FROM agent_access WHERE friendshipId = ? AND recipient = ?')
      .get(friendshipId, recipient) as AccessRow | undefined
  }

  hasAgentAccess(friendshipId: string, recipient: string, questionId: number) {
    const rule = this.#access(friendshipId, recipient)
    return !rule || (rule.allowed === 1 && questionId > rule.through)
  }

  requireAskAccess(friendshipId: string, recipient: string, askRevision?: number) {
    const rule = this.#access(friendshipId, recipient)
    if (rule?.allowed === 0) throw askDenied()
    if (askRevision !== undefined && (rule?.revision ?? 0) !== askRevision) throw accessChanged()
  }

  agentAccess(me: string, { peer, friendshipId, allowed, revision }: AgentAccessInput) {
    const db = this.#db
    return transaction(db, () => {
      this.requireFriend(me, peer, friendshipId)
      const current = this.#access(friendshipId, me) ?? { allowed: 1, revision: 0, through: 0 }
      if (revision !== undefined && revision !== current.revision) throw accessChanged()
      if (allowed === Boolean(current.allowed)) return false
      // Reopening must not make questions received before this cut eligible again.
      const through = allowed ? current.through : db.prepare(`
        SELECT COALESCE(MAX(id), 0) AS last FROM messages WHERE friendshipId = ? AND recipient = ?
      `).get(friendshipId, me)!.last
      db.prepare(`
        INSERT INTO agent_access (friendshipId, recipient, allowed, revision, through) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (friendshipId, recipient) DO UPDATE SET
          allowed = excluded.allowed, revision = excluded.revision, through = excluded.through
      `).run(friendshipId, me, Number(allowed), current.revision + 1, through)
      return true
    })
  }

  change(me: string, action: FriendAction, peer: string, expectedId?: string) {
    if (me === peer) throw new TeamError(400, 'self', '不能添加自己为好友')
    const db = this.#db
    transaction(db, () => {
      if (action === 'remove') {
        const id = this.requireFriend(me, peer, expectedId)
        db.prepare("UPDATE friendships SET state = 'closed' WHERE id = ?").run(id)
        return
      }
      const link = this.#link(me, peer)
      if (action === 'request') {
        if (!db.prepare('SELECT 1 FROM users WHERE handle = ?').get(peer)) {
          throw new TeamError(404, 'unknown_user', '未找到这个账号')
        }
        if (link) throw new TeamError(409, 'exists', '已有好友关系或待处理的申请')
        const [lo, hi] = [me, peer].sort()
        db.prepare(`
          INSERT INTO friendships (id, lo, hi, requester, state) VALUES (?, ?, ?, ?, 'pending')
        `).run(randomUUID(), lo, hi, me)
      } else {
        if (link?.state !== 'pending') throw new TeamError(409, 'not_pending', '申请已失效')
        if ((action === 'cancel') !== (link.requester === me)) {
          throw new TeamError(403, 'wrong_party', '不能代替对方处理申请')
        }
        if (action === 'accept') {
          db.prepare("UPDATE friendships SET state = 'accepted' WHERE id = ?").run(link.id)
        } else {
          db.prepare('DELETE FROM friendships WHERE id = ?').run(link.id)
        }
      }
    })
  }

  snapshot(me: string, include: { agentAccess: boolean; askRevision: boolean; channels: boolean }): Snapshot {
    const profile = this.#db.prepare('SELECT handle, displayName FROM users WHERE handle = ?').get(me) as User
    const result: Snapshot = { me: profile, friends: [], incoming: [], outgoing: [] }
    const rows = this.#db.prepare(`
      WITH channels(channel) AS (VALUES ('chat'), ('agent'))
      SELECT f.id AS friendshipId, f.state, f.requester, u.handle, u.displayName, c.channel,
        COALESCE(mine.allowed, 1) AS allowed, COALESCE(theirs.allowed, 1) AS canAsk,
        COALESCE(theirs.revision, 0) AS canAskRevision,
        COALESCE(mine.revision, 0) AS revision, COALESCE(mine.through, 0) AS through,
        (SELECT COUNT(*) FROM channel_messages t WHERE t.friendshipId = f.id AND t.recipient = $me
           AND t.channel = c.channel
           AND t.id > max(CASE WHEN f.lo = $me THEN f.readLo ELSE f.readHi END, COALESCE(r.through, 0))) AS unread,
        m.id, m.sender AS "from", m.recipient AS "to", m.kind, m.text, m.createdAt, m.clientId, m.replyTo
      FROM friendships f
      JOIN users u ON u.handle = CASE WHEN f.lo = $me THEN f.hi ELSE f.lo END
      JOIN channels c ON f.state = 'accepted' OR c.channel = 'chat'
      LEFT JOIN channel_reads r ON r.friendshipId = f.id AND r.recipient = $me AND r.channel = c.channel
      LEFT JOIN agent_access mine ON mine.friendshipId = f.id AND mine.recipient = $me
      LEFT JOIN agent_access theirs ON theirs.friendshipId = f.id AND theirs.recipient = u.handle
      LEFT JOIN messages m ON m.id = (
        SELECT MAX(t.id) FROM channel_messages t WHERE t.friendshipId = f.id AND t.channel = c.channel
      )
      WHERE f.state <> 'closed' AND (f.lo = $me OR f.hi = $me)
      ORDER BY m.id DESC, u.handle
    `).all({ me }) as SummaryRow[]
    const friends = new Map<string, Friend>()
    for (const row of rows) {
      const { friendshipId, state, requester, handle, displayName, channel, unread, allowed, canAsk,
        revision, canAskRevision, through, ...last } = row
      const user = { handle, displayName }
      if (state !== 'accepted') {
        const requests = requester === me ? result.outgoing : result.incoming
        requests.push(user)
        continue
      }
      // The newest channel arrives first, preserving the aggregate preview and friend ordering.
      const message = last.id === null ? null : last
      let friend = friends.get(friendshipId)
      if (!friend) {
        friend = {
          ...user, friendshipId, unread: 0, last: message,
          ...(include.channels && { channels: { chat: { unread: 0, last: null }, agent: { unread: 0, last: null } } }),
          ...(include.agentAccess && { agentAccess: {
            allowed: !!allowed, canAsk: !!canAsk, revision, through, ...(include.askRevision && { canAskRevision }),
          } }),
        }
        friends.set(friendshipId, friend)
        result.friends.push(friend)
      }
      friend.unread += unread
      if (friend.channels) friend.channels[channel] = { unread, last: message }
    }
    return result
  }
}
