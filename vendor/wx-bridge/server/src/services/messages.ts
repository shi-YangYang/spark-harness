import type { Clock } from '../domain/clock.js';
import { newId } from '../domain/ids.js';
import { unprocessable } from '../domain/errors.js';
import type {
  Account,
  AdapterContact,
  ConversationType,
  InboundMessage,
  Message,
  MessageDirection,
  MessageKind,
  MessageRole,
  UserIdentity,
} from '../domain/types.js';
import type { Db } from '../db/index.js';
import type { EventBus } from './events.js';
import { mapContact, mapMessage, mapUserIdentity, type Row } from './mappers.js';

const MESSAGE_KINDS: readonly MessageKind[] = ['text', 'image', 'file', 'voice', 'video', 'sticker', 'chat_history', 'link', 'system', 'other'];

export interface IngestResult {
  message: Message;
  duplicate: boolean;
}

export interface ConversationSummary {
  conversationId: string;
  name: string;
  conversationType: ConversationType;
  lastMessage: Message;
  lastAt: number;
  memberCount: number | null;
}

export interface ListMessagesOptions {
  accountId?: string;
  conversationId?: string;
  direction?: MessageDirection;
  search?: string;
  since?: number;
  before?: number;
  limit?: number;
}

export interface ListUsersOptions {
  accountId: string;
  search?: string;
  includeSelf?: boolean;
  limit?: number;
}

export interface DirectorySyncOptions {
  /**
   * true 表示传入的是完整联系人目录快照：本地该账号下不在快照内的联系人缓存会被删除。
   * 部分结果（单页、搜索、find/get）必须保持 false，避免误删其他联系人。
   */
  complete?: boolean;
}

/** 微信自身回声可能晚到/秒级取整；用于与已发送记录匹配并去重的时间窗口。 */
const ECHO_MATCH_WINDOW_MS = 30_000;

function normalizeMessageMeta(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function parseStoredMeta(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    return normalizeMessageMeta(JSON.parse(value));
  } catch {
    return {};
  }
}

/** 入站/出站消息的唯一写入方，负责 externalId 去重与联系人缓存更新。 */
export class MessageService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly events: EventBus,
  ) {}

  ingest(accountId: string, inbound: InboundMessage): IngestResult {
    const now = this.clock.now();
    const kind: MessageKind = MESSAGE_KINDS.includes(inbound.kind) ? inbound.kind : 'other';
    const conversationType: ConversationType = inbound.conversationType === 'group' ? 'group' : 'private';
    const conversationId = String(inbound.conversationId ?? '').trim();
    const senderId = String(inbound.senderId ?? '').trim() || conversationId;
    if (!conversationId) throw unprocessable('invalid_message', '缺少 conversationId');
    let content = String(inbound.content ?? '');
    let externalId = inbound.externalId ? String(inbound.externalId) : null;
    // 规范身份：发送者 ID 等于当前账号 wxid 即为本账号发出（手机端发出也一样）。
    // 原生内核/旧Native API只按 direction=outgoing 给出的 isSelf 仅作为补充，不再作为唯一依据。
    const accountRow = this.db.prepare('SELECT wxid FROM accounts WHERE id = ?').get(accountId) as { wxid?: unknown } | undefined;
    const ownWxid = typeof accountRow?.wxid === 'string' ? accountRow.wxid.trim() : '';
    const isSelf = Boolean(inbound.isSelf) || (ownWxid !== '' && senderId === ownWxid);
    const direction: MessageDirection = isSelf ? 'out' : 'in';
    const meta = normalizeMessageMeta(inbound.meta);

    // 撤回事件由 Native API 随同消息 ID 送达：原消息（正文、类型、本地归档附件）保持不变，
    // 只合并 meta.recall；若原消息从未入库，则保存一条独立撤回提示（externalId 加前缀避免抢占原消息 ID）。
    const recallInput = meta.recall && typeof meta.recall === 'object' && !Array.isArray(meta.recall)
      ? meta.recall as Record<string, unknown>
      : null;
    if (recallInput && externalId) {
      const targetExternalId = typeof recallInput.targetExternalId === 'string' && recallInput.targetExternalId.trim()
        ? recallInput.targetExternalId.trim()
        : externalId;
      const existing = this.db.prepare('SELECT * FROM messages WHERE account_id = ? AND external_id = ?')
        .get(accountId, targetExternalId) as Row | undefined;
      if (existing) {
        const existingMeta = parseStoredMeta(existing.meta_json);
        const previous = normalizeMessageMeta(existingMeta.recall);
        const recallMeta = {
          ...previous,
          ...recallInput,
          targetExternalId,
          ...(previous.firstRecalledAt !== undefined ? { firstRecalledAt: previous.firstRecalledAt } : {}),
        };
        this.db.prepare('UPDATE messages SET meta_json = ? WHERE id = ?')
          .run(JSON.stringify({ ...existingMeta, recall: recallMeta }), String(existing.id));
        const updated = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(String(existing.id)) as Row;
        const message = mapMessage(updated);
        this.events.emit('message', { message, action: 'updated' });
        return { message, duplicate: true };
      }
      meta.recall = { ...recallInput, targetExternalId };
      externalId = `recall:${targetExternalId}`;
      if (!content.trim()) content = '消息已撤回';
    }

    if (externalId) {
      const existing = this.db.prepare('SELECT * FROM messages WHERE account_id = ? AND external_id = ?')
        .get(accountId, externalId) as Row | undefined;
      if (existing) return { message: mapMessage(existing), duplicate: true };
    }

    let createdAt = now;
    if (typeof inbound.timestamp === 'number' && Number.isFinite(inbound.timestamp) && inbound.timestamp > 0) {
      // 不使用未来时间，避免打乱排序与回复窗口判断
      createdAt = Math.min(Math.round(inbound.timestamp), now);
    }

    // 自己发送的微信回声可能与刚写入的出站记录并发/乱序到达：
    // 若存在时间窗口内匹配、尚无 externalId 的出站记录，则把回声的 externalId 合并到出站记录，而不是重复入库。
    if (isSelf && externalId) {
      const matched = this.db.prepare(`
        SELECT * FROM messages
        WHERE account_id = ? AND conversation_id = ? AND direction = 'out' AND is_self = 1
          AND external_id IS NULL AND kind = ? AND (kind <> 'text' OR content = ?)
          AND ABS(created_at - ?) <= ?
        ORDER BY ABS(created_at - ?), rowid DESC LIMIT 1
      `).get(accountId, conversationId, kind, content, createdAt, ECHO_MATCH_WINDOW_MS, createdAt) as Row | undefined;
      if (matched) {
        const existingMeta = normalizeMessageMeta((matched as Record<string, unknown>).meta_json ? JSON.parse(String((matched as Record<string, unknown>).meta_json || '{}')) : {});
        const mergedMeta = Object.keys(normalizeMessageMeta(inbound.meta)).length > 0 && Object.keys(existingMeta).length === 0 ? meta : existingMeta;
        this.db.prepare(`
          UPDATE messages
          SET external_id = ?, sender_id = ?, sender_name = COALESCE(?, sender_name),
              conversation_name = COALESCE(conversation_name, ?), meta_json = ?
          WHERE id = ?
        `).run(externalId, senderId, inbound.senderName ?? null, inbound.conversationName ?? null, JSON.stringify(mergedMeta), String(matched.id));
        const merged = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(String(matched.id)) as Row;
        const message = mapMessage(merged);
        this.events.emit('message', { message, action: 'updated' });
        return { message, duplicate: true };
      }
    }

    const id = newId('msg');
    this.db.prepare(`
      INSERT INTO messages (id, account_id, conversation_id, conversation_name, conversation_type, sender_id, sender_name,
                            direction, kind, content, external_id, is_self, role, meta_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      accountId,
      conversationId,
      inbound.conversationName ?? null,
      conversationType,
      senderId,
      inbound.senderName ?? null,
      direction,
      kind,
      content,
      externalId,
      isSelf ? 1 : 0,
      'user',
      JSON.stringify(meta),
      createdAt,
    );

    // 缓存联系人名称/类型，供会话列表、规则 @ 判断与类型判定使用（不覆盖已有备注名）
    if (conversationType === 'group') {
      if (!isSelf && senderId !== conversationId) {
        this.upsertContact(accountId, { id: senderId, name: inbound.senderName || senderId, kind: 'private' });
      }
      const existingGroup = this.getContact(accountId, conversationId);
      this.upsertContact(accountId, {
        id: conversationId,
        name: inbound.conversationName || existingGroup?.name || conversationId,
        kind: 'group',
      });
    } else {
      const existing = this.getContact(accountId, conversationId);
      this.upsertContact(accountId, {
        id: conversationId,
        name: inbound.conversationName || inbound.senderName || existing?.name || conversationId,
        kind: 'private',
      });
    }

    const message: Message = {
      id,
      accountId,
      conversationId,
      conversationName: inbound.conversationName ?? null,
      conversationType,
      senderId,
      senderName: inbound.senderName ?? null,
      direction,
      kind,
      content,
      mediaPath: null,
      externalId,
      isSelf,
      role: 'user',
      meta,
      createdAt,
    };
    this.events.emit('message', { message, action: 'created' });
    return { message, duplicate: false };
  }

  recordOutbound(account: Account, input: {
    conversationId: string;
    conversationType: ConversationType;
    conversationName?: string | null;
    content: string;
    kind?: MessageKind;
    mediaPath?: string | null;
    timestamp?: number;
    role?: MessageRole;
    meta?: Record<string, unknown>;
    /** 默认 true；事务内写入时可传 false，待事务提交后再由调用方广播，避免回滚产生幽灵事件。 */
    emitEvent?: boolean;
  }): Message {
    const now = input.timestamp ?? this.clock.now();
    const senderId = account.wxid ?? 'self';
    const senderName = account.nickname ?? account.name;
    const kind: MessageKind = input.kind ?? 'text';
    const role: MessageRole = input.role === 'agent' || input.role === 'system' ? input.role : 'user';
    const meta = normalizeMessageMeta(input.meta);
    // 若微信回声先于调度器写入出站记录到达，则直接接管该回声记录，避免同一消息出现入站/出站两条。
    const existingEcho = this.db.prepare(`
      SELECT * FROM messages
      WHERE account_id = ? AND conversation_id = ? AND direction = 'out' AND is_self = 1
        AND external_id IS NOT NULL AND kind = ? AND (kind <> 'text' OR content = ?)
        AND ABS(created_at - ?) <= ?
      ORDER BY ABS(created_at - ?), rowid DESC LIMIT 1
    `).get(account.id, input.conversationId, kind, input.content, now, ECHO_MATCH_WINDOW_MS, now) as Row | undefined;
    if (existingEcho) {
      this.db.prepare(`
        UPDATE messages
        SET direction = 'out', conversation_type = ?, conversation_name = COALESCE(?, conversation_name),
            sender_id = ?, sender_name = ?, kind = ?, content = ?, media_path = COALESCE(?, media_path),
            is_self = 1, created_at = ?, role = ?, meta_json = CASE WHEN ? <> '{}' THEN ? ELSE meta_json END
        WHERE id = ?
      `).run(input.conversationType, input.conversationName ?? null, senderId, senderName, kind, input.content, input.mediaPath ?? null, now, role, JSON.stringify(meta), JSON.stringify(meta), String(existingEcho.id));
      const adopted = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(String(existingEcho.id)) as Row;
      const message = mapMessage(adopted);
      if (input.emitEvent !== false) this.events.emit('message', { message, action: 'updated' });
      return message;
    }
    const id = newId('msg');
    this.db.prepare(`
      INSERT INTO messages (id, account_id, conversation_id, conversation_name, conversation_type, sender_id, sender_name,
                            direction, kind, content, media_path, external_id, is_self, role, meta_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'out', ?, ?, ?, NULL, 1, ?, ?, ?)
    `).run(id, account.id, input.conversationId, input.conversationName ?? null, input.conversationType, senderId, senderName, kind, input.content, input.mediaPath ?? null, role, JSON.stringify(meta), now);
    const message: Message = {
      id,
      accountId: account.id,
      conversationId: input.conversationId,
      conversationName: input.conversationName ?? null,
      conversationType: input.conversationType,
      senderId,
      senderName,
      direction: 'out',
      kind,
      content: input.content,
      mediaPath: input.mediaPath ?? null,
      externalId: null,
      isSelf: true,
      role,
      meta,
      createdAt: now,
    };
    if (input.emitEvent !== false) this.events.emit('message', { message, action: 'created' });
    return message;
  }

  upsertContact(accountId: string, contact: AdapterContact & { memberCount?: number }): void {
    if (!contact.id) return;
    this.db.prepare(`
      INSERT INTO contacts (account_id, id, name, remark, kind, member_count, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, id) DO UPDATE SET
        name = excluded.name,
        remark = COALESCE(excluded.remark, contacts.remark),
        kind = excluded.kind,
        member_count = COALESCE(excluded.member_count, contacts.member_count),
        updated_at = excluded.updated_at
    `).run(accountId, contact.id, contact.name || contact.id, contact.remark ?? null, contact.kind, contact.memberCount ?? null, this.clock.now());
  }

  /**
   * 把实时联系人目录同步进本地缓存：备注名只在这里覆盖，并回写到已存消息的
   * conversation_name / sender_name，保证消息、概览、风控排行、Agent/OneBot 等
   * 所有读取面都优先显示备注名，而不是真实微信昵称。
   */
  syncDirectoryContacts(
    accountId: string,
    contacts: Array<{ id: string; name?: string | null; remark?: string | null; kind?: string | null }>,
    options: DirectorySyncOptions = {},
  ): number {
    const now = this.clock.now();
    const upsert = this.db.prepare(`
      INSERT INTO contacts (account_id, id, name, remark, kind, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, id) DO UPDATE SET
        name = excluded.name,
        remark = excluded.remark,
        kind = excluded.kind,
        updated_at = excluded.updated_at
    `);
    const findContact = this.db.prepare('SELECT name, remark, kind FROM contacts WHERE account_id = ? AND id = ?');
    const updateConversation = this.db.prepare(
      "UPDATE messages SET conversation_name = ? WHERE account_id = ? AND conversation_id = ? AND COALESCE(conversation_name, '') <> ?",
    );
    const updateSender = this.db.prepare(
      "UPDATE messages SET sender_name = ? WHERE account_id = ? AND sender_id = ? AND is_self = 0 AND COALESCE(sender_name, '') <> ?",
    );
    // 同一目录可能跨页返回同一 id，先按 id 归并；不再截断为前 500 条。
    const normalized = new Map<string, { id: string; name: string; remark: string | null; kind: 'group' | 'private' }>();
    for (const contact of contacts) {
      const id = String(contact.id ?? '').trim();
      if (!id) continue;
      const remark = typeof contact.remark === 'string' && contact.remark.trim() ? contact.remark.trim().slice(0, 500) : null;
      const rawName = String(contact.name ?? '').trim() || remark || id;
      const kind: 'group' | 'private' = contact.kind === 'group' || id.endsWith('@chatroom') ? 'group' : 'private';
      normalized.set(id, { id, name: rawName, remark, kind });
    }

    let changed = 0;
    this.db.exec('SAVEPOINT contacts_directory_sync');
    try {
      if (options.complete) {
        // 权威快照：本次完整同步未返回的本地联系人缓存视为远端已删除/移出目录，直接清理。
        const existingIds = this.db.prepare('SELECT id FROM contacts WHERE account_id = ?').all(accountId) as Array<{ id: string }>;
        const remove = this.db.prepare('DELETE FROM contacts WHERE account_id = ? AND id = ?');
        for (const row of existingIds) {
          if (!normalized.has(String(row.id))) changed += Number(remove.run(accountId, String(row.id)).changes ?? 0);
        }
      }
      for (const contact of normalized.values()) {
        const { id, name: rawName, remark, kind } = contact;
        const existing = findContact.get(accountId, id) as { name: string; remark: string | null; kind: string } | undefined;
        // 仅真实字段变化才写联系人/计入 changed：避免重复同步同一目录时不断触发 social 事件（前端会据此刷新查询）。
        if (!existing || existing.name !== rawName || (existing.remark ?? null) !== remark || existing.kind !== kind) {
          changed += Number(upsert.run(accountId, id, rawName, remark, kind, now).changes ?? 0);
        }
        const display = remark || rawName;
        changed += Number(updateConversation.run(display, accountId, id, display).changes ?? 0);
        if (kind === 'private') changed += Number(updateSender.run(display, accountId, id, display).changes ?? 0);
      }
      this.db.exec('RELEASE contacts_directory_sync');
    } catch (error) {
      this.db.exec('ROLLBACK TO contacts_directory_sync');
      this.db.exec('RELEASE contacts_directory_sync');
      throw error;
    }
    if (changed > 0) this.events.emit('social', { accountId, domain: 'contacts', action: 'directory.updated', changed });
    return changed;
  }

  /** 当前账号有效的联系人备注目录（仅包含设置了备注的 id → remark）。 */
  remarkDirectory(accountId: string): Map<string, string> {
    const rows = this.db.prepare(
      "SELECT id, remark FROM contacts WHERE account_id = ? AND remark IS NOT NULL AND TRIM(remark) <> ''",
    ).all(accountId) as Array<{ id: string; remark: string }>;
    return new Map(rows.map((row) => [String(row.id), String(row.remark).trim()]));
  }

  getContact(accountId: string, id: string) {
    const row = this.db.prepare('SELECT * FROM contacts WHERE account_id = ? AND id = ?').get(accountId, id) as Row | undefined;
    return row ? mapContact(row) : null;
  }

  listContacts(accountId: string) {
    return (this.db.prepare('SELECT * FROM contacts WHERE account_id = ? ORDER BY updated_at DESC').all(accountId) as Row[]).map(mapContact);
  }

  /** 自有用户目录（由 messages 触发器维护，按 wxid 唯一归并）。 */
  listUsers(options: ListUsersOptions): UserIdentity[] {
    const where = ['account_id = ?'];
    const params: (string | number)[] = [options.accountId];
    if (options.includeSelf === false) where.push('is_self = 0');
    if (options.search) {
      const escaped = options.search.replace(/[\\%_]/g, (m) => `\\${m}`);
      where.push("(wxid LIKE ? ESCAPE '\\' OR nickname LIKE ? ESCAPE '\\')");
      params.push(`%${escaped}%`, `%${escaped}%`);
    }
    const limit = Math.min(Math.max(1, options.limit ?? 100), 500);
    const rows = this.db.prepare(`
      SELECT * FROM users
      WHERE ${where.join(' AND ')}
      ORDER BY COALESCE(last_message_at, last_seen_at) DESC, message_count DESC, wxid ASC
      LIMIT ?
    `).all(...params, limit) as Row[];
    return rows.map(mapUserIdentity);
  }

  findById(id: string): Message | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
    return row ? mapMessage(row) : null;
  }

  /** 合并消息结构元数据（如首次下载文件时缓存文件名/大小/类型），不改正文与角色。 */
  patchMeta(id: string, patch: Record<string, unknown>): Message | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
    if (!row) return null;
    let existing: Record<string, unknown> = {};
    try {
      existing = normalizeMessageMeta(JSON.parse(String(row.meta_json || '{}')));
    } catch {
      existing = {};
    }
    const meta = { ...existing, ...patch };
    this.db.prepare('UPDATE messages SET meta_json = ? WHERE id = ?').run(JSON.stringify(meta), id);
    const updated = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row;
    const message = mapMessage(updated);
    this.events.emit('message', { message, action: 'updated' });
    return message;
  }

  /** 为入站消息附加项目本地归档的附件路径与结构元数据（保留原正文，不改变类型/方向）。 */
  attachMedia(id: string, mediaPath: string, metaPatch: Record<string, unknown> = {}): Message | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
    if (!row) return null;
    const existing = parseStoredMeta(row.meta_json);
    const meta = { ...existing, ...metaPatch };
    this.db.prepare('UPDATE messages SET media_path = ?, meta_json = ? WHERE id = ?')
      .run(mediaPath, JSON.stringify(meta), id);
    const updated = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row;
    const message = mapMessage(updated);
    this.events.emit('message', { message, action: 'updated' });
    return message;
  }

  list(options: ListMessagesOptions): Message[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (options.accountId) {
      where.push('account_id = ?');
      params.push(options.accountId);
    }
    if (options.conversationId) {
      where.push('conversation_id = ?');
      params.push(options.conversationId);
    }
    if (options.direction) {
      where.push('direction = ?');
      params.push(options.direction);
    }
    if (options.search) {
      where.push('(content LIKE ? ESCAPE \'\\\' OR sender_name LIKE ? ESCAPE \'\\\')');
      const escaped = options.search.replace(/[\\%_]/g, (m) => `\\${m}`);
      params.push(`%${escaped}%`, `%${escaped}%`);
    }
    if (options.since !== undefined) {
      where.push('created_at > ?');
      params.push(options.since);
    }
    if (options.before !== undefined) {
      where.push('created_at < ?');
      params.push(options.before);
    }
    const limit = Math.min(Math.max(1, options.limit ?? 80), 300);
    const sql = `SELECT * FROM (
        SELECT * FROM messages ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY created_at DESC, id DESC LIMIT ?
      ) ORDER BY created_at ASC, id ASC`;
    const rows = this.db.prepare(sql).all(...params, limit) as Row[];
    return rows.map(mapMessage);
  }

  listConversations(accountId: string, limit = 100): ConversationSummary[] {
    const rows = this.db.prepare(`
      SELECT * FROM (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY created_at DESC, id DESC) AS rn
        FROM messages WHERE account_id = ?
      ) WHERE rn = 1 ORDER BY created_at DESC, id DESC LIMIT ?
    `).all(accountId, limit) as Row[];
    return rows.map((row) => {
      const lastMessage = mapMessage(row);
      const contact = this.getContact(accountId, lastMessage.conversationId);
      return {
        conversationId: lastMessage.conversationId,
        name: contact?.remark || contact?.name || lastMessage.conversationName || lastMessage.conversationId,
        conversationType: contact?.kind ?? lastMessage.conversationType,
        lastMessage,
        lastAt: lastMessage.createdAt,
        memberCount: contact?.memberCount ?? null,
      };
    });
  }

  conversationType(accountId: string, conversationId: string): ConversationType {
    const contact = this.getContact(accountId, conversationId);
    if (contact) return contact.kind;
    const row = this.db.prepare('SELECT conversation_type FROM messages WHERE account_id = ? AND conversation_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(accountId, conversationId) as { conversation_type: ConversationType } | undefined;
    return row?.conversation_type ?? 'private';
  }

  latestInboundAt(accountId: string, conversationId: string): number | null {
    const row = this.db.prepare(
      "SELECT MAX(created_at) AS latest FROM messages WHERE account_id = ? AND conversation_id = ? AND direction = 'in' AND is_self = 0",
    ).get(accountId, conversationId) as { latest: number | null } | undefined;
    return row?.latest ?? null;
  }

  countSince(accountId: string, since: number): { inbound: number; outbound: number } {
    const row = this.db.prepare(`
      SELECT
        SUM(CASE WHEN direction = 'in' AND is_self = 0 THEN 1 ELSE 0 END) AS inbound,
        SUM(CASE WHEN direction = 'out' THEN 1 ELSE 0 END) AS outbound
      FROM messages WHERE account_id = ? AND created_at > ?
    `).get(accountId, since) as { inbound: number | null; outbound: number | null };
    return { inbound: row.inbound ?? 0, outbound: row.outbound ?? 0 };
  }

  conversationCount(accountId: string): number {
    const row = this.db.prepare('SELECT COUNT(DISTINCT conversation_id) AS c FROM messages WHERE account_id = ?').get(accountId) as { c: number };
    return row.c;
  }
}
