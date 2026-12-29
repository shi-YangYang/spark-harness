import { quietWaitMs } from '../domain/time.js';
import type { AccountStatus, ConversationType } from '../domain/types.js';
import type { GovernorLimits } from './profiles.js';

/** 已成功发送的消息记录（由 outbox 中 status='sent' 的行投影而来）。 */
export interface SentRecord {
  conversationId: string;
  sentAt: number;
  asReply: boolean;
}

export interface WindowCounts {
  globalMinute: number;
  globalHour: number;
  globalDay: number;
  proactiveDay: number;
  conversationHour: number;
  conversationDay: number;
  oldestGlobalMinute: number | null;
  oldestGlobalHour: number | null;
  oldestGlobalDay: number | null;
  oldestProactiveDay: number | null;
  oldestConversationHour: number | null;
  oldestConversationDay: number | null;
}

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** 从最近 24 小时的发送记录计算窗口计数与各窗口内最早发送时间（用于计算额度释放时刻）。 */
export function buildWindowCounts(records: readonly SentRecord[], now: number, conversationId: string): WindowCounts {
  const counts: WindowCounts = {
    globalMinute: 0,
    globalHour: 0,
    globalDay: 0,
    proactiveDay: 0,
    conversationHour: 0,
    conversationDay: 0,
    oldestGlobalMinute: null,
    oldestGlobalHour: null,
    oldestGlobalDay: null,
    oldestProactiveDay: null,
    oldestConversationHour: null,
    oldestConversationDay: null,
  };
  const bump = (current: number | null, value: number): number => (current === null || value < current ? value : current);
  for (const record of records) {
    const age = now - record.sentAt;
    if (age < 0) continue;
    if (age < MINUTE) {
      counts.globalMinute += 1;
      counts.oldestGlobalMinute = bump(counts.oldestGlobalMinute, record.sentAt);
    }
    if (age < HOUR) {
      counts.globalHour += 1;
      counts.oldestGlobalHour = bump(counts.oldestGlobalHour, record.sentAt);
      if (record.conversationId === conversationId) {
        counts.conversationHour += 1;
        counts.oldestConversationHour = bump(counts.oldestConversationHour, record.sentAt);
      }
    }
    if (age < DAY) {
      counts.globalDay += 1;
      counts.oldestGlobalDay = bump(counts.oldestGlobalDay, record.sentAt);
      if (!record.asReply) {
        counts.proactiveDay += 1;
        counts.oldestProactiveDay = bump(counts.oldestProactiveDay, record.sentAt);
      }
      if (record.conversationId === conversationId) {
        counts.conversationDay += 1;
        counts.oldestConversationDay = bump(counts.oldestConversationDay, record.sentAt);
      }
    }
  }
  return counts;
}

export interface PolicyJob {
  createdAt: number;
  conversationId: string;
  conversationType: ConversationType;
}

export interface PolicyContext {
  limits: GovernorLimits;
  now: number;
  accountEnabled: boolean;
  accountStatus: AccountStatus;
  latestInboundAt: number | null;
  /** 以下字段仅为兼容旧调用方保留；发送不再受额度、冷却或全局节奏约束。 */
  warmupFactor?: number;
  riskUntil?: number | null;
  paceUntil?: number;
  lastSentToConversationAt?: number | null;
  counts?: WindowCounts;
}

export type PolicyAction = 'send' | 'defer' | 'expire' | 'block' | 'cancel';

export interface PolicyOutcome {
  action: PolicyAction;
  /** 稳定原因码：send 时为 reply / proactive；defer/expire/block 时为具体原因。 */
  reason: string;
  /** defer 时的最早可发送时间 */
  until?: number;
  /** 本次发送是否按「回复」对待（由策略按发送时刻判定） */
  isReply: boolean;
}

export const OFFLINE_RETRY_MS = 30_000;
export const PAUSED_RETRY_MS = 60_000;

/**
 * 纯策略：判断一条待发送任务在 now 时刻应发送、延迟到某时刻、过期还是拦截。
 * 发送只保留账号状态、免打扰与回复有效期约束；额度/冷却/全局节奏不再延迟任务，
 * 队列由 SendScheduler 逐条串行发送。不读写数据库、不调用适配器。
 */
export function evaluateSend(job: PolicyJob, ctx: PolicyContext): PolicyOutcome {
  const { limits, now } = ctx;
  const isReply = ctx.latestInboundAt !== null
    && ctx.latestInboundAt <= now
    && ctx.latestInboundAt >= job.createdAt - limits.window.replyWindowMs;
  const defer = (reason: string, until: number): PolicyOutcome => ({ action: 'defer', reason, until: Math.max(now + 1, Math.ceil(until)), isReply });
  const expire = (reason: string): PolicyOutcome => ({ action: 'expire', reason, isReply });
  const cancel = (reason: string): PolicyOutcome => ({ action: 'cancel', reason, isReply });

  if (!ctx.accountEnabled) return cancel('account_disabled');
  if (ctx.accountStatus === 'offline') return defer('adapter_offline', now + OFFLINE_RETRY_MS);
  if (ctx.accountStatus === 'paused') return defer('account_paused', now + PAUSED_RETRY_MS);

  // 回复有效期：超过有效期的回复不再补发
  if (isReply && now - job.createdAt > limits.window.replyTtlMs) return expire('reply_ttl_expired');

  // 免打扰时段：回复因 TTL 不足则直接过期；其余延迟到时段结束
  const quiet = quietWaitMs(now, limits.window.quietStart, limits.window.quietEnd, limits.window.timezone);
  if (quiet > 0) {
    if (isReply && now + quiet > job.createdAt + limits.window.replyTtlMs) return expire('quiet_hours_reply_expired');
    return defer('quiet_hours', now + quiet);
  }

  return { action: 'send', reason: isReply ? 'reply' : 'proactive', isReply };
}

/** 拟人打字延迟：随文本长度增长并加抖动，用于规则自动回复的 notBefore。 */
export function computeTypingDelay(limits: GovernorLimits, content: string, rng: () => number): number {
  const { typingBaseMs, typingPerCharMs, typingMinMs, typingMaxMs } = limits.pacing;
  const raw = typingBaseMs + typingPerCharMs * [...content].length;
  const base = Math.min(typingMaxMs, Math.max(typingMinMs, raw));
  return Math.round(base + rng() * limits.global.jitterMs);
}

/** 成功发送后的全局节奏：最小间隔 + 抖动；风控后按安全系数放慢，逐步恢复。 */
export function computePaceUntil(limits: GovernorLimits, now: number, rng: () => number, safetyMultiplier = 1): number {
  const factor = Math.max(1, Math.min(4, safetyMultiplier));
  const gap = Math.round(limits.global.minGapMs * factor);
  const jitter = Math.round(rng() * limits.global.jitterMs * factor);
  return now + gap + jitter;
}
