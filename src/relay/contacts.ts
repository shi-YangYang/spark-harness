import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  TeamError, accessChanged, askDenied, type TaskAccessInput, type Friend, type FriendAction, type Message, type Snapshot,
  type TeamChannel, type User,
} from '../shared/team.ts'
import { transaction } from '../shared/database.ts'
import type { Principal } from './accounts.ts'

type Link = { id: string; requester: string; state: 'pending' | 'accepted' }
type Grant = { revision: number; through: number }
type SummaryRow = User & Omit<Link, 'id'> & Grant & {
  friendshipId: string; channel: TeamChannel; unread: number; canAsk: number; canAskRevision: number
  allowed: number; onThisDevice: number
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
      -- Legacy agent_access rows describe questions only. Never import them.
      CREATE TABLE IF NOT EXISTS task_access (
        friendshipId TEXT NOT NULL REFERENCES friendships, recipient TEXT NOT NULL REFERENCES users,
        sessionHash BLOB REFERENCES sessions(hash) ON DELETE SET NULL,
        grantRevision INTEGER NOT NULL CHECK(grantRevision > 0), through INTEGER NOT NULL,
        PRIMARY KEY (friendshipId, recipient)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS task_session ON task_access(sessionHash) WHERE sessionHash IS NOT NULL;
      -- A grant closes exactly once, whether disabled, expired or logged out. Session
      -- cleanup cannot roll the version back or restore an expired login's tasks.
      CREATE VIEW IF NOT EXISTS task_permissions AS
        SELECT a.friendshipId, a.recipient, s.hash AS sessionHash, a.through,
          a.grantRevision + (s.hash IS NULL) AS revision
        FROM task_access a
        JOIN friendships f ON f.id = a.friendshipId AND f.state = 'accepted'
        LEFT JOIN sessions s ON s.hash = a.sessionHash AND s.handle = a.recipient
          AND s.expires > unixepoch('subsec') * 1000;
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
    return this.#db.prepare(`
      SELECT sessionHash, revision, through FROM task_permissions WHERE friendshipId = ? AND recipient = ?
    `).get(friendshipId, recipient) as (Grant & { sessionHash: Uint8Array | null }) | undefined
  }

  requireTaskAccess(friendshipId: string, recipient: string, revision: number) {
    const rule = this.#access(friendshipId, recipient)
    if (!rule?.sessionHash) throw askDenied()
    if (rule.revision !== revision) throw accessChanged()
  }

  grantPeers(session: Principal) {
    return this.#db.prepare(`
      SELECT CASE WHEN f.lo = a.recipient THEN f.hi ELSE f.lo END AS peer
      FROM task_access a JOIN friendships f ON f.id = a.friendshipId
      WHERE a.sessionHash = ? AND a.recipient = ? AND f.state = 'accepted'
    `).all(session.hash, session.handle).map(row => String(row.peer))
  }

  taskAccess(session: Principal, { peer, friendshipId, allowed, revision }: TaskAccessInput): Grant {
    const db = this.#db
    const me = session.handle
    return transaction(db, () => {
      this.requireFriend(me, peer, friendshipId)
      const current = this.#access(friendshipId, me) ?? { sessionHash: null, revision: 0, through: 0 }
      if (revision !== current.revision) throw accessChanged()
      if (allowed && current.sessionHash && !Buffer.from(current.sessionHash).equals(session.hash)) {
        throw new TeamError(409, 'agent_access_elsewhere', '已在另一台设备授权，请先关闭再在本机开启')
      }
      if (allowed === !!current.sessionHash) return { revision, through: current.through }
      const through = Number(db.prepare(`
        SELECT COALESCE(MAX(id), 0) AS last FROM messages WHERE friendshipId = ? AND recipient = ?
      `).get(friendshipId, me)!.last)
      if (allowed) {
        db.prepare(`
          INSERT INTO task_access (friendshipId, recipient, sessionHash, grantRevision, through) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (friendshipId, recipient) DO UPDATE SET
            sessionHash = excluded.sessionHash, grantRevision = excluded.grantRevision, through = excluded.through
        `).run(friendshipId, me, session.hash, revision + 1, through)
      } else {
        db.prepare('UPDATE task_access SET sessionHash = NULL, through = ? WHERE friendshipId = ? AND recipient = ?')
          .run(through, friendshipId, me)
      }
      return { revision: revision + 1, through }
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

  snapshot(session: Principal, include: {
    agentAccess: boolean; taskAccess: boolean; askRevision: boolean; channels: boolean
  }): Snapshot {
    const me = session.handle
    const profile = this.#db.prepare('SELECT handle, displayName FROM users WHERE handle = ?').get(me) as User
    const result: Snapshot = { me: profile, friends: [], incoming: [], outgoing: [] }
    const rows = this.#db.prepare(`
      WITH channels(channel) AS (VALUES ('chat'), ('agent'))
      SELECT f.id AS friendshipId, f.state, f.requester, u.handle, u.displayName, c.channel,
        mine.sessionHash IS NOT NULL AS allowed, mine.sessionHash IS $login AS onThisDevice,
        theirs.sessionHash IS NOT NULL AS canAsk,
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
      LEFT JOIN task_permissions mine ON mine.friendshipId = f.id AND mine.recipient = $me
      LEFT JOIN task_permissions theirs ON theirs.friendshipId = f.id AND theirs.recipient = u.handle
      LEFT JOIN messages m ON m.id = (
        SELECT MAX(t.id) FROM channel_messages t WHERE t.friendshipId = f.id AND t.channel = c.channel
      )
      WHERE f.state <> 'closed' AND (f.lo = $me OR f.hi = $me)
      ORDER BY m.id DESC, u.handle
    `).all({ me, login: session.hash }) as SummaryRow[]
    const friends = new Map<string, Friend>()
    for (const row of rows) {
      const { friendshipId, state, requester, handle, displayName, channel, unread, allowed, onThisDevice, canAsk,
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
        }
        if (include.taskAccess) {
          friend.agentAccess = { allowed: !!allowed, onThisDevice: !!onThisDevice, canAsk: !!canAsk,
            revision, through, canAskRevision }
        } else if (include.agentAccess) {
          friend.agentAccess = { allowed: false, canAsk: false, revision: 0, through: 0,
            ...(include.askRevision && { canAskRevision: 0 }) }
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
