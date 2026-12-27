import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  TeamError, accessChanged, askDenied, type AccessRequestInput, type TaskAccessInput,
  type Friend, type FriendAction, type Message, type Snapshot, type User,
} from '../shared/team.ts'
import { transaction } from '../shared/database.ts'
import type { Principal } from './accounts.ts'

type Link = { id: string; requester: string; state: 'pending' | 'accepted' }
type Grant = { revision: number; through: number }
type AccessRequest = { requestId: string; state: 'pending' | 'declined' }
type SummaryRow = User & Omit<Link, 'id'> & Grant & {
  friendshipId: string; unread: number; canAsk: number; canAskRevision: number
  allowed: number; onThisDevice: number; incoming: string | null; outgoing: AccessRequest['state'] | null
} & (Message | { id: null })

// Account revisions follow the stable pair, independent of who requested access.
const requestAccounts = `
  FROM friendships f
  JOIN account_summary lo ON lo.handle = f.lo
  JOIN account_summary hi ON hi.handle = f.hi
`

// A manual toggle can resolve a request too. Omitting the ID must not let a phone decide it.
function requireDecision(session: Principal, request: AccessRequest | undefined, requestId?: string) {
  if (session.platform === 'Android' && (requestId !== undefined || request)) {
    throw new TeamError(403, 'desktop_only', '请在电脑上处理访问申请')
  }
  if (requestId !== undefined && (request?.state !== 'pending' || request.requestId !== requestId)) throw accessChanged()
}

// Called inside an account revocation. Close both directions without removing
// the friendship or its history; task_permissions advances each closed revision.
export function revokeTaskAccess(db: DatabaseSync, handle: string) {
  const links = db.prepare(`
    SELECT id, CASE WHEN lo = ? THEN hi ELSE lo END AS peer FROM friendships
    WHERE state = 'accepted' AND (lo = ? OR hi = ?)
  `).all(handle, handle, handle)
  const revoke = db.prepare('UPDATE task_access SET sessionHash = NULL WHERE friendshipId = ? AND sessionHash IS NOT NULL')
  const clear = db.prepare('DELETE FROM task_access_requests WHERE friendshipId = ?')
  return links.filter(link => {
    const removed = clear.run(link.id).changes
    return revoke.run(link.id).changes || removed
  }).map(link => String(link.peer))
}

export function grantPeers(db: DatabaseSync, session: Principal) {
  return db.prepare(`
    SELECT CASE WHEN f.lo = a.recipient THEN f.hi ELSE f.lo END AS peer
    FROM task_access a JOIN friendships f ON f.id = a.friendshipId
    WHERE a.sessionHash = ? AND a.recipient = ? AND f.state = 'accepted'
  `).all(session.hash, session.handle).map(row => String(row.peer))
}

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
      CREATE TABLE IF NOT EXISTS task_access_requests (
        friendshipId TEXT NOT NULL REFERENCES friendships, recipient TEXT NOT NULL REFERENCES users,
        loRevision TEXT NOT NULL, hiRevision TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision >= 0), requestId TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending', 'declined')),
        PRIMARY KEY (friendshipId, recipient)
      ) STRICT;
      -- A previous relay can reset or disable accounts without knowing about requests.
      DELETE FROM task_access_requests AS r WHERE NOT EXISTS (
        SELECT 1 ${requestAccounts}
        WHERE f.id = r.friendshipId AND lo.revision = r.loRevision AND hi.revision = r.hiRevision
      );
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

  #requireEnabled(peer: string) {
    if (!this.#db.prepare('SELECT 1 FROM account_summary WHERE handle = ? AND enabled').get(peer)) {
      throw new TeamError(409, 'account_disabled', '对方账号已停用')
    }
  }

  #request(friendshipId: string, recipient: string, revision: number) {
    return this.#db.prepare(`
      SELECT requestId, state FROM task_access_requests WHERE friendshipId = ? AND recipient = ? AND revision = ?
    `).get(friendshipId, recipient, revision) as AccessRequest | undefined
  }

  accessRequest(session: Principal, input: AccessRequestInput) {
    const db = this.#db
    const { peer, friendshipId, revision } = input
    const recipient = input.action === 'request' ? peer : session.handle
    return transaction(db, () => {
      this.requireFriend(session.handle, peer, friendshipId)
      this.#requireEnabled(peer)
      const access = this.#access(friendshipId, recipient)
      if (access?.sessionHash || revision !== (access?.revision ?? 0)) throw accessChanged()
      const request = this.#request(friendshipId, recipient, revision)
      if (input.action === 'decline') {
        requireDecision(session, request, input.requestId)
        db.prepare("UPDATE task_access_requests SET state = 'declined' WHERE friendshipId = ? AND recipient = ?")
          .run(friendshipId, recipient)
        return true
      }
      if (request?.state === 'declined') {
        throw new TeamError(409, 'access_request_declined', '对方已拒绝访问申请')
      }
      if (request) return false
      db.prepare(`
        INSERT INTO task_access_requests (friendshipId, recipient, revision, requestId, state, loRevision, hiRevision)
        SELECT f.id, ?, ?, ?, 'pending', lo.revision, hi.revision ${requestAccounts} WHERE f.id = ?
        ON CONFLICT (friendshipId, recipient) DO UPDATE SET
          loRevision = excluded.loRevision, hiRevision = excluded.hiRevision,
          revision = excluded.revision, requestId = excluded.requestId, state = 'pending'
      `).run(recipient, revision, randomUUID(), friendshipId)
      return true
    })
  }

  taskAccess(session: Principal, { peer, friendshipId, allowed, revision, requestId }: TaskAccessInput): Grant {
    const db = this.#db
    const me = session.handle
    return transaction(db, () => {
      this.requireFriend(me, peer, friendshipId)
      if (allowed) {
        this.#requireEnabled(peer)
        requireDecision(session, this.#request(friendshipId, me, revision), requestId)
      }
      const current = this.#access(friendshipId, me) ?? { sessionHash: null, revision: 0, through: 0 }
      if (revision !== current.revision) throw accessChanged()
      if (allowed && current.sessionHash && !Buffer.from(current.sessionHash).equals(session.hash)) {
        throw new TeamError(409, 'agent_access_elsewhere', '已在另一台设备授权，请先关闭再在本机开启')
      }
      if (allowed === !!current.sessionHash) return { revision, through: current.through }
      const through = Number(db.prepare(`
        SELECT COALESCE(MAX(id), 0) AS last FROM channel_messages
        WHERE friendshipId = ? AND recipient = ? AND channel = 'agent'
      `).get(friendshipId, me)!.last)
      if (allowed) {
        db.prepare('DELETE FROM task_access_requests WHERE friendshipId = ? AND recipient = ?').run(friendshipId, me)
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
        db.prepare('DELETE FROM task_access_requests WHERE friendshipId = ?').run(id)
        db.prepare("UPDATE friendships SET state = 'closed' WHERE id = ?").run(id)
        return
      }
      const link = this.#link(me, peer)
      if (action === 'request') {
        if (!db.prepare('SELECT 1 FROM account_summary WHERE handle = ? AND enabled').get(peer)) {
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
    agentAccess: boolean; taskAccess: boolean; askRevision: boolean; channels: boolean; accessRequest: boolean
  }): Snapshot {
    const me = session.handle
    const profile = this.#db.prepare('SELECT handle, displayName FROM users WHERE handle = ?').get(me) as User
    const result: Snapshot = { me: profile, friends: [], incoming: [], outgoing: [] }
    const rows = this.#db.prepare(`
      SELECT f.id AS friendshipId, f.state, f.requester, u.handle, u.displayName,
        mine.sessionHash IS NOT NULL AS allowed, mine.sessionHash IS $login AS onThisDevice,
        theirs.sessionHash IS NOT NULL AS canAsk,
        COALESCE(theirs.revision, 0) AS canAskRevision,
        received.requestId AS incoming, sent.state AS outgoing,
        COALESCE(mine.revision, 0) AS revision, COALESCE(mine.through, 0) AS through,
        (SELECT COUNT(*) FROM channel_messages t WHERE t.friendshipId = f.id AND t.recipient = $me
           AND t.channel = 'agent'
           AND t.id > max(CASE WHEN f.lo = $me THEN f.readLo ELSE f.readHi END, COALESCE(r.through, 0))) AS unread,
        m.id, m.sender AS "from", m.recipient AS "to", m.kind, m.text, m.createdAt, m.clientId, m.replyTo
      FROM friendships f
      JOIN users u ON u.handle = CASE WHEN f.lo = $me THEN f.hi ELSE f.lo END
      LEFT JOIN channel_reads r ON r.friendshipId = f.id AND r.recipient = $me AND r.channel = 'agent'
      LEFT JOIN task_permissions mine ON mine.friendshipId = f.id AND mine.recipient = $me
      LEFT JOIN task_permissions theirs ON theirs.friendshipId = f.id AND theirs.recipient = u.handle
      LEFT JOIN task_access_requests received ON received.friendshipId = f.id AND received.recipient = $me
        AND received.revision = COALESCE(mine.revision, 0) AND received.state = 'pending'
      LEFT JOIN task_access_requests sent ON sent.friendshipId = f.id AND sent.recipient = u.handle
        AND sent.revision = COALESCE(theirs.revision, 0)
      LEFT JOIN messages m ON m.id = (
        SELECT MAX(t.id) FROM channel_messages t WHERE t.friendshipId = f.id AND t.channel = 'agent'
      )
      WHERE f.state <> 'closed' AND (f.lo = $me OR f.hi = $me)
      ORDER BY m.id DESC, u.handle
    `).all({ me, login: session.hash }) as SummaryRow[]
    for (const row of rows) {
      const { friendshipId, state, requester, handle, displayName, unread, allowed, onThisDevice, canAsk,
        revision, canAskRevision, through, incoming, outgoing, ...last } = row
      const user = { handle, displayName }
      if (state !== 'accepted') {
        const requests = requester === me ? result.outgoing : result.incoming
        requests.push(user)
        continue
      }
      const agent = { unread, last: last.id === null ? null : last }
      const friend: Friend = { ...user, friendshipId, ...agent }
      if (include.channels) friend.channels = { agent }
      if (include.taskAccess) {
        friend.agentAccess = { allowed: !!allowed, onThisDevice: !!onThisDevice, canAsk: !!canAsk,
          revision, through, canAskRevision }
        if (include.accessRequest) {
          friend.accessRequest = {}
          if (incoming && session.platform !== 'Android') friend.accessRequest.incoming = incoming
          if (outgoing) friend.accessRequest.outgoing = outgoing
        }
      } else if (include.agentAccess) {
        friend.agentAccess = { allowed: false, canAsk: false, revision: 0, through: 0,
          ...(include.askRevision && { canAskRevision: 0 }) }
      }
      result.friends.push(friend)
    }
    return result
  }
}
