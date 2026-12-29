import type { AppConfig } from '../config.js';
import type { Clock } from '../domain/clock.js';
import { conflict, notFound, unprocessable } from '../domain/errors.js';
import { newId } from '../domain/ids.js';
import type {
  Account,
  AdapterAccountInfo,
  AdapterContact,
  AdapterType,
  GovernorLimits,
  GovernorProfile,
  RiskEvent,
  RiskSignalType,
} from '../domain/types.js';
import type { Db } from '../db/index.js';
import { applyProtectionSettings, defaultProtectionSettings, effectiveLimits, getProfileLimits, protectionSettingsFromLimits, warmupInfo, type ProtectionSettings, type WarmupInfo } from '../governor/profiles.js';
import type { EventBus } from './events.js';
import { mapAccount, mapContact, mapRiskEvent, type Row } from './mappers.js';

export interface CreateAccountInput {
  name: string;
  adapter: AdapterType;
  adapterConfig: Record<string, unknown>;
  profile: GovernorProfile;
  limits: GovernorLimits | null;
  warmupStartedAt?: number | null;
}

export interface UpdateAccountInput {
  name?: string;
  adapterConfig?: Record<string, unknown>;
  warmupStartedAt?: number | null;
}

export interface GovernorSettings {
  profile: GovernorProfile;
  limits?: GovernorLimits;
}

export interface GovernorSnapshot {
  profile: GovernorProfile;
  limits: GovernorLimits;
  warmup: WarmupInfo;
}

export interface RiskReportInput {
  type: RiskSignalType;
  message?: string;
  source: string;
}

/** 账号状态机与风控审计的唯一归属地；风控信号不再自动暂停账号。 */
export class AccountService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: AppConfig,
    private readonly events: EventBus,
  ) {}

  list(): Account[] {
    const rows = this.db.prepare('SELECT * FROM accounts ORDER BY created_at ASC, id ASC').all() as Row[];
    return rows.map(mapAccount);
  }

  find(id: string): Account | null {
    const row = this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as Row | undefined;
    return row ? mapAccount(row) : null;
  }

  get(id: string): Account {
    const account = this.find(id);
    if (!account) throw notFound('account_not_found', '账号不存在');
    return account;
  }

  create(input: CreateAccountInput): Account {
    const name = input.name.trim();
    if (!name) throw unprocessable('invalid_account', '账号名称不能为空');
    if (input.profile === 'custom' && !input.limits) {
      throw unprocessable('limits_required', '自定义档案必须提供完整限额');
    }
    const now = this.clock.now();
    const id = newId('acc');
    const warmupStartedAt = input.warmupStartedAt === undefined ? now : input.warmupStartedAt;
    this.db.prepare(`
      INSERT INTO accounts (id, name, adapter, adapter_config, enabled, status, profile, limits_json, warmup_started_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, 'offline', ?, ?, ?, ?, ?)
    `).run(
      id,
      name,
      input.adapter,
      JSON.stringify(input.adapterConfig ?? {}),
      input.profile,
      input.profile === 'custom' ? JSON.stringify(input.limits) : null,
      warmupStartedAt,
      now,
      now,
    );
    const account = this.get(id);
    this.events.emit('account', { account: this.publicView(account) });
    return account;
  }

  update(id: string, patch: UpdateAccountInput): Account {
    const existing = this.get(id);
    const name = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (!name) throw unprocessable('invalid_account', '账号名称不能为空');
    const adapterConfig = patch.adapterConfig !== undefined ? patch.adapterConfig : existing.adapterConfig;
    const warmupStartedAt = patch.warmupStartedAt !== undefined ? patch.warmupStartedAt : existing.warmupStartedAt;
    this.db.prepare(`
      UPDATE accounts SET name = ?, adapter_config = ?, warmup_started_at = ?, updated_at = ? WHERE id = ?
    `).run(name, JSON.stringify(adapterConfig), warmupStartedAt, this.clock.now(), id);
    const account = this.get(id);
    this.events.emit('account', { account: this.publicView(account) });
    return account;
  }

  setGovernor(id: string, settings: GovernorSettings): Account {
    this.get(id);
    const limitsJson = settings.profile === 'custom' ? JSON.stringify(settings.limits) : null;
    if (settings.profile === 'custom' && !settings.limits) {
      throw unprocessable('limits_required', '自定义档案必须提供完整限额');
    }
    this.db.prepare('UPDATE accounts SET profile = ?, limits_json = ?, updated_at = ? WHERE id = ?')
      .run(settings.profile, limitsJson, this.clock.now(), id);
    const account = this.get(id);
    this.events.emit('account', { account: this.publicView(account) });
    return account;
  }

  /** 读取可配置的自动保护设置及内建默认值。 */
  protectionSettings(id: string): { protections: ProtectionSettings; defaults: ProtectionSettings } {
    const account = this.get(id);
    const limits = effectiveLimits(account, this.config.timezone);
    return {
      protections: protectionSettingsFromLimits(limits),
      defaults: defaultProtectionSettings(this.config.timezone),
    };
  }

  /** 保存自动保护设置：保留现有节奏/配额等内部字段，仅覆盖保护相关配置。 */
  setProtections(id: string, settings: ProtectionSettings): { account: Account; protections: ProtectionSettings; defaults: ProtectionSettings } {
    const account = this.get(id);
    const limits = effectiveLimits(account, this.config.timezone);
    const nextLimits = applyProtectionSettings(limits, settings);
    const updated = this.setGovernor(id, { profile: 'custom', limits: nextLimits });
    return { account: updated, ...this.protectionSettings(id) };
  }

  setEnabled(id: string, enabled: boolean): Account {
    this.get(id);
    const now = this.clock.now();
    if (enabled) {
      this.db.prepare("UPDATE accounts SET enabled = 1, updated_at = ? WHERE id = ?").run(now, id);
    } else {
      // 停用时一并清理暂停/风控计时与节奏，避免残留旧 reason 或旧的 pace 约束
      this.db.prepare(`
        UPDATE accounts SET enabled = 0, status = 'offline', adapter_online = 0, risk_until = NULL, risk_reason = NULL,
               pace_until = 0, updated_at = ? WHERE id = ?
      `).run(now, id);
    }
    const account = this.get(id);
    this.events.emit('account', { account: this.publicView(account) });
    return account;
  }

  /** 适配器连接状态变化 → 账号状态机（不覆盖 paused / risk_paused）。 */
  applyAdapterStatus(id: string, online: boolean, info?: AdapterAccountInfo): Account | null {
    const existing = this.find(id);
    if (!existing) return null;
    const now = this.clock.now();
    const wxid = info?.wxid ?? existing.wxid;
    const nickname = info?.nickname ?? existing.nickname;
    let status = existing.status;
    let riskReason = existing.riskReason;
    const adapterOnline = online && existing.enabled;
    if (online) {
      if (existing.enabled && (status === 'offline' || status === 'online')) {
        status = 'online';
        riskReason = riskReason === 'session_expired' ? null : riskReason;
      }
    } else if (status === 'online') {
      status = 'offline';
    }
    const changed = status !== existing.status || adapterOnline !== existing.adapterOnline
      || wxid !== existing.wxid || nickname !== existing.nickname || riskReason !== existing.riskReason;
    if (!changed) return existing;
    this.db.prepare('UPDATE accounts SET status = ?, adapter_online = ?, wxid = ?, nickname = ?, risk_reason = ?, updated_at = ? WHERE id = ?')
      .run(status, adapterOnline ? 1 : 0, wxid, nickname, riskReason, now, id);
    const account = this.get(id);
    this.events.emit('account', { account: this.publicView(account) });
    return account;
  }

  setPaceUntil(id: string, paceUntil: number): void {
    this.db.prepare('UPDATE accounts SET pace_until = ?, updated_at = ? WHERE id = ?').run(paceUntil, this.clock.now(), id);
  }

  /** 进程重启时清空适配器在线标记，等待各适配器重新上报真实状态。 */
  resetAdapterPresence(): void {
    const result = this.db.prepare(`
      UPDATE accounts SET adapter_online = 0,
             status = CASE WHEN status = 'online' THEN 'offline' ELSE status END
      WHERE adapter_online <> 0 OR status = 'online'
    `).run();
    if (Number(result.changes) === 0) return;
    for (const account of this.list()) {
      this.events.emit('account', { account: this.publicView(account) });
    }
  }

  pause(id: string): Account {
    const account = this.get(id);
    if (account.status === 'paused') return account;
    if (account.status === 'risk_paused') {
      throw conflict('account_risk_paused', '账号处于风控暂停中；恢复后再手动暂停');
    }
    const now = this.clock.now();
    this.db.prepare("UPDATE accounts SET status = 'paused', updated_at = ? WHERE id = ?").run(now, id);
    this.recordEvent(id, 'manual_paused', 'info', '手动暂停发送');
    const updated = this.get(id);
    this.events.emit('account', { account: this.publicView(updated) });
    return updated;
  }

  /** 完成恢复：由 AccountRuntime 在确认适配器连接状态后调用。 */
  completeResume(id: string, online: boolean, mode: 'auto' | 'manual'): Account {
    const account = this.get(id);
    const wasRisk = account.status === 'risk_paused';
    const now = this.clock.now();
    const status = online && account.enabled && account.adapterOnline ? 'online' : 'offline';
    this.db.prepare("UPDATE accounts SET status = ?, risk_until = NULL, risk_reason = NULL, pace_until = 0, updated_at = ? WHERE id = ?")
      .run(status, now, id);
    this.recordEvent(id, mode === 'auto' ? 'auto_resumed' : 'manual_resumed', 'info', wasRisk ? '风控暂停结束，恢复发送' : '手动恢复发送');
    const updated = this.get(id);
    this.events.emit('account', { account: this.publicView(updated) });
    return updated;
  }

  /** 显式登出后的账号状态：无论之前是暂停还是风控暂停，都回到离线并清除活动计时。 */
  markLoggedOut(id: string): Account {
    const account = this.get(id);
    const now = this.clock.now();
    this.db.prepare(`
      UPDATE accounts SET status = 'offline', adapter_online = 0, risk_until = NULL, risk_reason = NULL,
             pace_until = 0, updated_at = ? WHERE id = ?
    `).run(now, id);
    const updated = this.get(id);
    this.events.emit('account', { account: this.publicView(updated) });
    return updated;
  }

  /** 风控暂停冷却已停用：返回历史遗留的 risk_paused 账号，由调度器在下一次 tick 前立即恢复。 */
  listRiskDue(_now: number): Account[] {
    const rows = this.db.prepare("SELECT * FROM accounts WHERE status = 'risk_paused'").all() as Row[];
    return rows.map(mapAccount);
  }

  /** 记录风控信号用于审计、界面展示与 Webhook 通知；不暂停账号、不计冷却等级。 */
  reportRisk(id: string, input: RiskReportInput): Account {
    const account = this.get(id);
    const message = input.message ?? `收到风控信号：${input.type}`;
    this.recordEvent(id, 'risk_signal', 'warning', message, {
      signalType: input.type,
      source: input.source,
    });
    this.events.emit('risk', {
      action: 'triggered',
      accountId: id,
      accountName: account.name,
      signalType: input.type,
      source: input.source,
      message,
    });
    return account;
  }

  /**
   * Native API 报告会话失效：
   * - online / offline：置离线并记录 risk_reason=session_expired，等待重新登录后上线；
   * - paused / risk_paused：保留暂停状态与风控计时（不能被随后的上线信号覆盖为 online），只记录事件。
   */
  markSessionExpired(id: string, message?: string): Account | null {
    const account = this.find(id);
    if (!account) return null;
    const now = this.clock.now();
    if (account.status === 'paused' || account.status === 'risk_paused') {
      this.db.prepare('UPDATE accounts SET adapter_online = 0, updated_at = ? WHERE id = ?').run(now, id);
      this.recordEvent(id, 'session_expired', 'warning', message ?? '微信会话已失效，需要重新登录 Native API（保留当前暂停状态）', {
        preservedStatus: account.status,
      });
      const updated = this.get(id);
      this.events.emit('account', { account: this.publicView(updated) });
      return updated;
    }
    this.recordEvent(id, 'session_expired', 'warning', message ?? '微信会话已失效，需要重新登录 Native API');
    this.db.prepare("UPDATE accounts SET status = 'offline', adapter_online = 0, risk_reason = 'session_expired', updated_at = ? WHERE id = ?").run(now, id);
    const updated = this.get(id);
    this.events.emit('account', { account: this.publicView(updated) });
    return updated;
  }

  /**
   * 删除账号并清理本账号的规则命中状态（rule_hits/rule_once 已按 account_id 隔离，并随账号外键级联）。
   * 联系人、消息、发送队列、风控事件由外键 ON DELETE CASCADE 清理；规则本身是全局的，保留。
   */
  delete(id: string): void {
    const account = this.get(id);
    const now = this.clock.now();
    // 仅清理本账号的冷却/一次性状态，不能按 conversation_id 误清其他账号的同会话记录。
    this.db.prepare('DELETE FROM rule_hits WHERE account_id = ?').run(account.id);
    this.db.prepare('DELETE FROM rule_once WHERE account_id = ?').run(account.id);
    const result = this.db.prepare('DELETE FROM accounts WHERE id = ?').run(account.id);
    if (Number(result.changes) === 0) throw notFound('account_not_found', '账号不存在');
    this.events.emit('account', { deletedId: account.id, at: now });
  }

  recordEvent(
    accountId: string,
    type: string,
    level: RiskEvent['level'],
    message: string | null,
    meta: Record<string, unknown> = {},
  ): RiskEvent {
    const now = this.clock.now();
    const id = newId('risk');
    this.db.prepare('INSERT INTO risk_events (id, account_id, type, level, message, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, accountId, type, level, message, JSON.stringify(meta), now);
    this.events.emit('risk', { action: 'event', accountId, type, level, message, meta, id, createdAt: now });
    return { id, accountId, type, level, message, meta, createdAt: now };
  }

  listRiskEvents(accountId: string, limit = 50): RiskEvent[] {
    const rows = this.db.prepare('SELECT * FROM risk_events WHERE account_id = ? ORDER BY created_at DESC, id DESC LIMIT ?')
      .all(accountId, limit) as Row[];
    return rows.map(mapRiskEvent);
  }

  /** 治理快照：当前生效限额 + 养号进度。 */
  governorSnapshot(account: Account): GovernorSnapshot {
    const limits = effectiveLimits(account, this.config.timezone);
    return {
      profile: account.profile,
      limits,
      warmup: warmupInfo(limits, account.warmupStartedAt, this.clock.now()),
    };
  }

  /** 内置档案的默认限额（供 UI 在切换档案时预览）。 */
  profileDefaults(profile: 'cautious' | 'balanced'): GovernorLimits {
    return getProfileLimits(profile, this.config.timezone);
  }

  contacts(accountId: string): AdapterContact[] {
    const rows = this.db.prepare('SELECT * FROM contacts WHERE account_id = ?').all(accountId) as Row[];
    return rows.map((row) => {
      const contact = mapContact(row);
      return {
        id: contact.id,
        name: contact.name,
        remark: contact.remark ?? undefined,
        kind: contact.kind,
        memberCount: contact.memberCount ?? undefined,
      };
    });
  }

  /** 对外返回的账号视图（SSE/API 使用）；保留 adapterConfig 供管理端编辑。 */
  publicView(account: Account): Account {
    return account;
  }
}
