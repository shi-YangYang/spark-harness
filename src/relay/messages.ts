import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../shared/database.ts'
import {
  TeamError, type AgentReply, type HistoryPage, type Message, type PendingMessage, type SendMessage, type TeamChannel,
} from '../shared/team.ts'
import type { Contacts } from './contacts.ts'

const fields = 'id, sender AS "from", recipient AS "to", kind, text, createdAt, clientId, replyTo'
const channelExpression = "CASE kind WHEN 'text' THEN 'chat' ELSE 'agent' END"

export class Messages {
  readonly #db: DatabaseSync
  readonly #contacts: Contacts

  constructor(db: DatabaseSync, contacts: Contacts) {
    this.#db = db
    this.#contacts = contacts
    db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY, friendshipId TEXT NOT NULL REFERENCES friendships,
        sender TEXT NOT NULL REFERENCES users, recipient TEXT NOT NULL REFERENCES users,
        text TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('text', 'ask', 'reply')),
        replyTo INTEGER UNIQUE REFERENCES messages, clientId TEXT NOT NULL, createdAt INTEGER NOT NULL,
        CHECK(sender <> recipient), CHECK((kind = 'reply') = (replyTo IS NOT NULL)),
        UNIQUE(sender, clientId)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS conversation ON messages(friendshipId, id);
      CREATE INDEX IF NOT EXISTS unread ON messages(friendshipId, recipient, id);
      CREATE INDEX IF NOT EXISTS asks ON messages(recipient, id) WHERE kind = 'ask';
      CREATE VIEW IF NOT EXISTS channel_messages AS SELECT *, ${channelExpression} AS channel FROM messages;
      CREATE INDEX IF NOT EXISTS channel_history ON messages(friendshipId, ${channelExpression}, id);
      CREATE INDEX IF NOT EXISTS channel_unread ON messages(friendshipId, recipient, ${channelExpression}, id);
      CREATE TABLE IF NOT EXISTS channel_reads (
        friendshipId TEXT NOT NULL REFERENCES friendships, recipient TEXT NOT NULL REFERENCES users,
        channel TEXT NOT NULL CHECK(channel IN ('chat', 'agent')), through INTEGER NOT NULL,
        PRIMARY KEY (friendshipId, recipient, channel)
      ) STRICT;
    `)
  }

  send(me: string, body: SendMessage) {
    const { to, text, kind, clientId } = body
    const replyTo = body.replyTo ?? null
    if ((kind === 'reply') !== (replyTo !== null)) {
      throw new TeamError(400, 'invalid_reply', '只有助手答复需要关联原始请求')
    }
    if (body.askRevision !== undefined && (kind !== 'ask' || !body.friendshipId)) {
      throw new TeamError(400, 'invalid_revision', '提问授权版本仅适用于指定好友关系的助手请求')
    }
    const db = this.#db
    return transaction(db, () => {
      const friendshipId = this.#contacts.requireFriend(me, to, body.friendshipId)
      const previous = db.prepare(`SELECT friendshipId, ${fields} FROM messages WHERE sender = ? AND clientId = ?`)
        .get(me, clientId) as (Message & { friendshipId: string }) | undefined
      if (previous) {
        const { friendshipId: link, ...message } = previous
        if (link !== friendshipId || message.text !== text || message.kind !== kind || message.replyTo !== replyTo) {
          throw new TeamError(409, 'id_conflict', '发送标识已用于其他消息')
        }
        return { message, created: false }
      }
      if (kind === 'ask') this.#contacts.requireAskAccess(friendshipId, to, body.askRevision)
      if (replyTo !== null) {
        const ask = db.prepare(`
          SELECT 1 FROM messages
          WHERE id = ? AND friendshipId = ? AND recipient = ? AND sender = ? AND kind = 'ask'
        `).get(replyTo, friendshipId, me, to)
        if (!ask) throw new TeamError(404, 'unknown_request', '未找到可答复的助手请求')
        if (!this.#contacts.hasAgentAccess(friendshipId, me, replyTo)) {
          throw new TeamError(409, 'agent_request_revoked', '这条助手请求已失效，不能再答复')
        }
        if (db.prepare('SELECT 1 FROM messages WHERE replyTo = ?').get(replyTo)) {
          throw new TeamError(409, 'answered', '该请求已有答复')
        }
      }
      const message = db.prepare(`
        INSERT INTO messages (friendshipId, sender, recipient, text, kind, replyTo, clientId, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${fields}
      `).get(friendshipId, me, to, text, kind, replyTo, clientId, Date.now()) as Message
      return { message, created: true }
    })
  }

  history(me: string, peer: string, limit: number, before?: number, expectedId?: string, channel?: TeamChannel): HistoryPage {
    const friendshipId = this.#contacts.requireFriend(me, peer, expectedId)
    const rows = this.#db.prepare(`
      SELECT ${fields} FROM channel_messages WHERE friendshipId = ? AND id < ?
        ${channel ? 'AND channel = ?' : ''}
      ORDER BY id DESC LIMIT ?
    `).all(friendshipId, before ?? Number.MAX_SAFE_INTEGER, ...(channel ? [channel] : []), limit + 1) as Message[]
    return { messages: rows.slice(0, limit).reverse(), hasMore: rows.length > limit }
  }

  agentReply(me: string, peer: string, friendshipId: string, clientId: string): AgentReply {
    this.#contacts.requireFriend(me, peer, friendshipId)
    const row = this.#db.prepare(`
      SELECT q.id, r.text FROM messages q
      LEFT JOIN messages r ON r.replyTo = q.id AND r.friendshipId = q.friendshipId
        AND r.sender = q.recipient AND r.recipient = q.sender AND r.kind = 'reply'
      WHERE q.sender = ? AND q.clientId = ? AND q.recipient = ? AND q.friendshipId = ? AND q.kind = 'ask'
    `).get(me, clientId, peer, friendshipId) as { id: number; text: string | null } | undefined
    if (!row) throw new TeamError(404, 'unknown_request', '未找到已发送的助手请求')
    const { id, text } = row
    // Revocation closes unanswered asks, not the recipient's already delivered messages.
    if (text !== null) return { id, status: 'answered', text }
    return { id, status: this.#contacts.hasAgentAccess(friendshipId, peer, id) ? 'pending' : 'revoked' }
  }

  pending(me: string, after: number, limit: number, supportsAccess: boolean) {
    // A row exists only after revocation. Older hosts cannot retire their cached automatic consent.
    return this.#db.prepare(`
      SELECT friendshipId, ${fields} FROM messages m
      WHERE m.recipient = ? AND m.kind = 'ask' AND m.id > ?
        AND EXISTS (SELECT 1 FROM friendships f WHERE f.id = m.friendshipId AND f.state = 'accepted')
        AND NOT EXISTS (
          SELECT 1 FROM agent_access a WHERE a.friendshipId = m.friendshipId AND a.recipient = m.recipient
            AND (? = 0 OR a.allowed = 0 OR m.id <= a.through)
        )
        AND NOT EXISTS (SELECT 1 FROM messages reply WHERE reply.replyTo = m.id)
      ORDER BY m.id LIMIT ?
    `).all(me, after, Number(supportsAccess), limit) as PendingMessage[]
  }

  read(me: string, peer: string, through: number, expectedId?: string, channel?: TeamChannel) {
    const db = this.#db
    return transaction(db, () => {
      const id = this.#contacts.requireFriend(me, peer, expectedId)
      const message = db.prepare('SELECT channel FROM channel_messages WHERE id = ? AND friendshipId = ?').get(through, id)
      if (!message || (channel && message.channel !== channel)) {
        throw new TeamError(404, 'unknown_message', '会话中没有这条消息')
      }
      const column = me < peer ? 'readLo' : 'readHi'
      // Legacy clients advance the common floor. A channel read can only move beyond it.
      if (channel) {
        return db.prepare(`
          INSERT INTO channel_reads (friendshipId, recipient, channel, through)
          SELECT id, ?, ?, ? FROM friendships WHERE id = ? AND ${column} < ?
          ON CONFLICT (friendshipId, recipient, channel) DO UPDATE SET through = excluded.through
            WHERE channel_reads.through < excluded.through
        `).run(me, channel, through, id, through).changes > 0
      }
      return db.prepare(`
        UPDATE friendships SET ${column} = ? WHERE id = ? AND ${column} < ?
      `).run(through, id, through).changes > 0
    })
  }
}
