import { createHash } from 'node:crypto';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { Clock } from '../domain/clock.js';
import { conflict, notFound, tooMany, unprocessable } from '../domain/errors.js';
import { newId } from '../domain/ids.js';
import type { Account, OutboxItem, OutboxKind, OutboxSource, OutboxStatus } from '../domain/types.js';
import type { Db } from '../db/index.js';
import { computeTypingDelay, type SentRecord } from '../governor/policy.js';
import { effectiveLimits } from '../governor/profiles.js';
import type { AccountService } from './accounts.js';
import type { EventBus } from './events.js';
import { mapOutbox, type Row } from './mappers.js';
import { resolveSendableMedia, type ResolvedMedia } from './media.js';

export interface EnqueueInput {
  accountId: string;
  conversationId: string;
  content?: string;
  kind?: OutboxKind;
  /** image/file 的本地绝对路径；仅允许 Agent 工作目录与媒体目录内的文件 */
  mediaPath?: string;
  /** 上传时原始展示文件名（不改变磁盘路径；缺省使用路径基名） */
  fileName?: string;
  source: OutboxSource;
  priority?: number;
  idempotencyKey?: string;
  notBefore?: number;
  /** 规则自动回复：加入拟人打字延迟 */
  humanDelay?: boolean;
  meta?: Record<string, unknown>;
}

export interface ListOutboxOptions {
  accountId?: string;
  conversationId?: string;
  status?: OutboxStatus;
  statuses?: OutboxStatus[];
  before?: { createdAt: number; id: string };
  limit?: number;
}

const ALL_STATUSES: OutboxStatus[] = ['pending', 'sending', 'sent', 'failed', 'cancelled', 'expired', 'blocked'];

/**
 * outbox 状态机与审计记录的归属模块。
 * enqueue 负责入队校验（账号状态/媒体/长度/幂等）；发送节奏与风控由 SendScheduler + policy 完成。
 */
export class OutboxService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly events: EventBus,
    private readonly accounts: AccountService,
    private readonly config: AppConfig,
    private readonly rng: () => number,
  ) {}

  enqueue(input: EnqueueInput): OutboxItem {
    const now = this.clock.now();
    const account = this.accounts.get(input.accountId);
    const idempotencyKey = input.idempotencyKey?.trim() || null;
    if (idempotencyKey && idempotencyKey.length > 200) {
      throw unprocessable('invalid_idempotency_key', 'idempotencyKey 不能超过 200 个字符');
    }
    if (idempotencyKey) {
      const existing = this.findByIdempotencyKey(account.id, idempotencyKey);
      if (existing) {
        if (existing.status === 'blocked') {
          // 同一幂等键对应的请求此前已被守卫拦截：重放同样的 429，不新建第二条 blocked 记录
          throw tooMany(existing.reason ?? 'blocked', '该幂等键对应的请求已被守卫拦截', { outboxId: existing.id, idempotent: true });
        }
        return existing;
      }
    }
    const requestedKind = input.kind ?? 'text';
    const rawCaption = String(input.content ?? '').replace(/\r\n/g, '\n').trim();
    if (requestedKind !== 'text' && rawCaption) return this.enqueueMediaWithCaption(input, requestedKind, rawCaption);
    if (!account.enabled) throw conflict('account_disabled', '账号已停用');
    if (account.status === 'paused') {
      throw conflict('account_paused', '账号已暂停发送，请先恢复', { status: account.status });
    }
    const conversationId = input.conversationId.trim();
    if (!conversationId) throw unprocessable('invalid_conversation', 'conversationId 不能为空');
    const limits = effectiveLimits(account, this.config.timezone);
    const kind: OutboxKind = input.kind ?? 'text';
    if (!['text', 'sticker', 'image', 'file', 'voice', 'video'].includes(kind)) throw unprocessable('invalid_message_kind', 'kind 只能是 text / sticker / image / file / voice / video');
    let media: ResolvedMedia | null = null;
    let sticker: { id: string; pack?: string } | null = null;
    if (kind === 'text' && input.mediaPath) throw unprocessable('media_path_not_allowed', '文本消息不能携带 mediaPath');
    if (kind === 'sticker') {
      if (input.mediaPath) throw unprocessable('media_path_not_allowed', '表情消息使用 stickerId，不能携带 mediaPath');
      const rawSticker = input.meta?.sticker && typeof input.meta.sticker === 'object' ? input.meta.sticker as Record<string, unknown> : {};
      const stickerId = String(rawSticker.id ?? '').trim();
      if (!stickerId || stickerId.length > 200) throw unprocessable('sticker_id_required', '表情消息必须提供有效的 stickerId');
      const pack = typeof rawSticker.pack === 'string' ? rawSticker.pack.trim() : '';
      sticker = { id: stickerId, ...(pack ? { pack: pack.slice(0, 200) } : {}) };
    } else if (kind !== 'text') {
      media = resolveSendableMedia(
        String(input.mediaPath ?? ''),
        kind,
        [this.config.agentWorkspace, this.config.mediaDir],
        this.config.mediaMaxBytes,
      );
    }
    let content = String(input.content ?? '').replace(/\r\n/g, '\n').trim();
    const displayName = media && typeof input.fileName === 'string' && input.fileName.trim()
      ? path.basename(input.fileName.trim()).slice(0, 200)
      : media?.name;
    if (!content && sticker) content = '[表情]';
    if (!content && media) content = `[${kind === 'image' ? '图片' : kind === 'file' ? '文件' : kind === 'voice' ? '语音' : '视频'}] ${displayName}`;
    if (!content) throw unprocessable('empty_content', '消息内容不能为空');
    const length = [...content].length;
    if (length > limits.content.maxChars) {
      throw unprocessable('content_too_long', `消息内容超过上限 ${limits.content.maxChars} 个字符`, { maxChars: limits.content.maxChars, length });
    }
    const meta: Record<string, unknown> = { ...(input.meta ?? {}) };
    if (media) {
      meta.media = { kind: media.kind, path: media.path, name: media.name, ...(displayName && displayName !== media.name ? { displayName } : {}), size: media.size, sha256: media.sha256 };
    }
    if (sticker) meta.sticker = sticker;

    let notBefore = Math.max(now, input.notBefore ?? now);
    if (input.humanDelay) {
      const mediaExtra = kind === 'sticker' ? 1500 : kind === 'image' ? 1500 : kind === 'file' ? 3000 : kind === 'voice' ? 3000 : kind === 'video' ? 4000 : 0;
      notBefore += computeTypingDelay(limits, content, this.rng) + mediaExtra;
    }
    const id = newId('out');
    this.db.prepare(`
      INSERT INTO outbox (id, account_id, conversation_id, kind, content, media_path, source, priority, status, not_before, next_attempt_at,
                         idempotency_key, meta_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      account.id,
      conversationId,
      kind,
      content,
      media?.path ?? null,
      input.source,
      input.priority ?? 5,
      notBefore,
      notBefore,
      idempotencyKey,
      JSON.stringify(meta),
      now,
      now,
    );
    const item = this.get(id);
    this.events.emit('outbox', { item });
    return item;
  }

  /**
   * 媒体 + caption：caption 作为独立文本消息入队（同样经过入队校验与 Governor 约束），
   * 媒体项使用占位内容保存；caption 被守卫拒绝时取消刚入队的媒体项，保持语义原子性。
   */
  private enqueueMediaWithCaption(input: EnqueueInput, kind: OutboxKind, caption: string): OutboxItem {
    if (kind === 'text') return this.enqueue({ ...input, content: caption });
    const priority = input.priority ?? 5;
    const media = this.enqueue({
      ...input,
      kind,
      content: '',
      meta: { ...(input.meta ?? {}), caption },
    });
    try {
      const captionKey = input.idempotencyKey
        ? `cap:${createHash('sha256').update(input.idempotencyKey).digest('hex')}`
        : undefined;
      const captionItem = this.enqueue({
        ...input,
        kind: 'text',
        content: caption,
        mediaPath: undefined,
        priority: Math.max(1, priority - 1),
        humanDelay: false,
        idempotencyKey: captionKey,
        meta: { ...(input.meta ?? {}), mediaCaptionOf: media.id },
      });
      const updatedMeta = { ...media.meta, captionOutboxId: captionItem.id };
      this.db.prepare('UPDATE outbox SET meta_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(updatedMeta), this.clock.now(), media.id);
      const updated = this.get(media.id);
      this.events.emit('outbox', { item: updated });
      return updated;
    } catch (error) {
      try {
        if (this.get(media.id).status === 'pending') this.cancel(media.id);
      } catch {
        // 保留原始错误
      }
      throw error;
    }
  }

  findByIdempotencyKey(accountId: string, key: string): OutboxItem | null {
    const row = this.db.prepare('SELECT * FROM outbox WHERE account_id = ? AND idempotency_key = ?').get(accountId, key) as Row | undefined;
    return row ? mapOutbox(row) : null;
  }

  get(id: string): OutboxItem {
    const row = this.db.prepare('SELECT * FROM outbox WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw notFound('outbox_not_found', '发送记录不存在');
    return mapOutbox(row);
  }

  list(options: ListOutboxOptions = {}): OutboxItem[] {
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
    if (options.status) {
      where.push('status = ?');
      params.push(options.status);
    }
    const statuses = options.statuses?.length ? options.statuses : undefined;
    if (statuses) {
      where.push(`status IN (${statuses.map(() => '?').join(', ')})`);
      params.push(...statuses);
    }
    if (options.before) {
      where.push('(created_at < ? OR (created_at = ? AND id < ?))');
      params.push(options.before.createdAt, options.before.createdAt, options.before.id);
    }
    const limit = Math.min(Math.max(1, options.limit ?? 100), 301);
    const sql = `SELECT * FROM outbox ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ?`;
    return (this.db.prepare(sql).all(...params, limit) as Row[]).map(mapOutbox);
  }

  countByStatus(accountId?: string): Record<OutboxStatus, number> {
    const result = Object.fromEntries(ALL_STATUSES.map((s) => [s, 0])) as Record<OutboxStatus, number>;
    const rows = (accountId
      ? this.db.prepare('SELECT status, COUNT(*) AS c FROM outbox WHERE account_id = ? GROUP BY status').all(accountId)
      : this.db.prepare('SELECT status, COUNT(*) AS c FROM outbox GROUP BY status').all()) as { status: OutboxStatus; c: number }[];
    for (const row of rows) result[row.status] = row.c;
    return result;
  }

  cancel(id: string): OutboxItem {
    const item = this.get(id);
    if (item.status !== 'pending') throw conflict('outbox_not_pending', '只有排队中的消息可以取消');
    const now = this.clock.now();
    this.db.prepare("UPDATE outbox SET status = 'cancelled', decision = 'cancel', reason = 'cancelled_by_user', updated_at = ? WHERE id = ? AND status = 'pending'")
      .run(now, id);
    const updated = this.get(id);
    this.events.emit('outbox', { item: updated });
    return updated;
  }

  retry(id: string): OutboxItem {
    const item = this.get(id);
    if (item.status !== 'failed') throw conflict('outbox_not_failed', '只有失败的消息可以重试');
    const account = this.accounts.get(item.accountId);
    if (!account.enabled) throw conflict('account_disabled', '账号已停用，无法重试发送');
    const now = this.clock.now();
    this.db.prepare(`
      UPDATE outbox SET status = 'pending', attempts = 0, created_at = ?, not_before = ?, next_attempt_at = ?, last_error = NULL,
                        decision = NULL, reason = NULL, updated_at = ? WHERE id = ? AND status = 'failed'
    `).run(now, now, now, now, id);
    const updated = this.get(id);
    this.events.emit('outbox', { item: updated });
    return updated;
  }

  // ---- SendScheduler 专用操作 ----

  duePending(now: number, limit = 50): OutboxItem[] {
    const rows = this.db.prepare(`
      SELECT * FROM outbox WHERE status = 'pending' AND next_attempt_at <= ? AND not_before <= ?
      ORDER BY priority DESC, created_at ASC, rowid ASC LIMIT ?
    `).all(now, now, limit) as Row[];
    return rows.map(mapOutbox);
  }

  sentRecordsSince(accountId: string, since: number): SentRecord[] {
    const rows = this.db.prepare(
      "SELECT conversation_id, sent_at, sent_as_reply FROM outbox WHERE account_id = ? AND status = 'sent' AND sent_at > ?",
    ).all(accountId, since) as { conversation_id: string; sent_at: number; sent_as_reply: number | null }[];
    return rows.map((row) => ({ conversationId: row.conversation_id, sentAt: row.sent_at, asReply: row.sent_as_reply === 1 }));
  }

  latestSentToConversation(accountId: string, conversationId: string): number | null {
    const row = this.db.prepare(
      "SELECT MAX(sent_at) AS latest FROM outbox WHERE account_id = ? AND conversation_id = ? AND status = 'sent'",
    ).get(accountId, conversationId) as { latest: number | null } | undefined;
    return row?.latest ?? null;
  }

  markSending(id: string, now: number): boolean {
    const result = this.db.prepare(
      "UPDATE outbox SET status = 'sending', attempts = attempts + 1, decision = 'send', updated_at = ? WHERE id = ? AND status = 'pending'",
    ).run(now, id);
    return Number(result.changes) === 1;
  }

  markSent(id: string, now: number, messageId: string, isReply: boolean): void {
    this.db.prepare(`
      UPDATE outbox SET status = 'sent', sent_at = ?, sent_as_reply = ?, message_id = ?, decision = 'send', reason = ?,
                        last_error = NULL, next_attempt_at = ?, updated_at = ? WHERE id = ?
    `).run(now, isReply ? 1 : 0, messageId, isReply ? 'reply' : 'proactive', now, now, id);
  }

  markDeferred(id: string, action: 'defer' | 'expire' | 'block', reason: string, until: number, now: number): void {
    if (action === 'defer') {
      this.db.prepare("UPDATE outbox SET decision = 'defer', reason = ?, next_attempt_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'")
        .run(reason, until, now, id);
      return;
    }
    const status: OutboxStatus = action === 'expire' ? 'expired' : 'blocked';
    this.db.prepare(`
      UPDATE outbox SET status = ?, decision = ?, reason = ?, next_attempt_at = ?, updated_at = ?
      WHERE id = ? AND status = 'pending'
    `).run(status, action, reason, now, now, id);
  }

  /** 账号被停用后，策略返回 cancel：任务作废为 cancelled，原因 account_disabled。 */
  markCancelled(id: string, reason: string, now: number): void {
    this.db.prepare(`
      UPDATE outbox SET status = 'cancelled', decision = 'cancel', reason = ?, next_attempt_at = ?, updated_at = ?
      WHERE id = ? AND status = 'pending'
    `).run(reason, now, now, id);
  }

  /** 账号登出时取消尚未完成的排队/发送中任务，避免重登或重启后补发旧内容。 */
  cancelPendingForAccount(accountId: string, reason = 'account_logged_out'): number {
    const now = this.clock.now();
    const rows = this.db.prepare(
      "SELECT id FROM outbox WHERE account_id = ? AND status IN ('pending', 'sending')",
    ).all(accountId) as Array<{ id: string }>;
    for (const row of rows) {
      this.db.prepare(`
        UPDATE outbox SET status = 'cancelled', decision = 'cancel', reason = ?, next_attempt_at = ?, updated_at = ?
        WHERE id = ? AND status IN ('pending', 'sending')
      `).run(reason, now, now, row.id);
      this.events.emit('outbox', { item: this.get(row.id) });
    }
    return rows.length;
  }

  /** 取消某次 Agent 运行产生的待发消息，避免工具在账号登出后才完成时留下迟到外发。 */
  cancelPendingForAgentRun(runId: string, reason = 'agent_run_cancelled'): number {
    const now = this.clock.now();
    const rows = this.db.prepare(`
      SELECT id FROM outbox
      WHERE status IN ('pending', 'sending')
        AND json_extract(meta_json, '$.agent.runId') = ?
    `).all(runId) as Array<{ id: string }>;
    for (const row of rows) {
      this.db.prepare(`
        UPDATE outbox SET status = 'cancelled', decision = 'cancel', reason = ?, next_attempt_at = ?, updated_at = ?
        WHERE id = ? AND status IN ('pending', 'sending')
      `).run(reason, now, now, row.id);
      this.events.emit('outbox', { item: this.get(row.id) });
    }
    return rows.length;
  }

  markRetry(id: string, now: number, error: string, until: number, kind: 'transient' | 'offline' | 'risk'): void {
    this.db.prepare(`
      UPDATE outbox SET status = 'pending', decision = 'retry', reason = ?, next_attempt_at = ?, last_error = ?, updated_at = ?
      WHERE id = ? AND status = 'sending'
    `).run(`send_${kind === 'risk' ? 'risk_paused' : `retry_${kind}`}`, until, error, now, id);
  }

  /** 在单个 SQLite 事务中执行发送后记账（出站消息与 outbox 终态必须一起提交）。 */
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // 保留原始错误
      }
      throw error;
    }
  }

  markFailed(id: string, now: number, error: string): void {
    this.db.prepare(`
      UPDATE outbox SET status = 'failed', decision = 'fail', reason = 'send_error', last_error = ?, updated_at = ?
      WHERE id = ? AND status = 'sending'
    `).run(error, now, id);
  }

  resetStuckSending(now: number): number {
    // 进程崩溃/重启时仍处于 sending 的任务可能已经到达 Native API：延迟 2–5 秒再复用同一
    // requestId 重试，让已发送回声先入库；Native API 端幂等键可阻止重复外发。
    const settleMs = 2_000 + Math.round(this.rng() * 3_000);
    const result = this.db.prepare(
      "UPDATE outbox SET status = 'pending', decision = 'retry', reason = 'recovered_after_restart', next_attempt_at = ?, updated_at = ? WHERE status = 'sending'",
    ).run(now + settleMs, now);
    return Number(result.changes);
  }

  wakeAccount(accountId: string, now: number): void {
    const result = this.db.prepare(
      `UPDATE outbox SET next_attempt_at = MAX(not_before, ?), updated_at = ?
       WHERE account_id = ? AND status = 'pending' AND next_attempt_at > ?
         AND reason IN ('adapter_offline', 'account_paused', 'risk_paused', 'send_risk_paused', 'send_retry_offline')`,
    ).run(now, now, accountId, now);
    if (Number(result.changes) > 0) this.events.emit('outbox', { wokeAccountId: accountId });
  }
}
