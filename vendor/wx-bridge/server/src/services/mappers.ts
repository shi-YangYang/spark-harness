import type {
  Account,
  ApiToken,
  Contact,
  Message,
  OutboxItem,
  RiskEvent,
  Rule,
  UserIdentity,
  UserMemory,
  Webhook,
  WebhookDelivery,
} from '../domain/types.js';

export type Row = Record<string, unknown>;

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || value === '') return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function mapAccount(row: Row): Account {
  return {
    id: row.id as string,
    name: row.name as string,
    adapter: row.adapter as Account['adapter'],
    adapterConfig: parseJson(row.adapter_config, {}),
    enabled: Boolean(row.enabled),
    status: row.status as Account['status'],
    adapterOnline: Boolean(row.adapter_online),
    wxid: (row.wxid as string | null) ?? null,
    nickname: (row.nickname as string | null) ?? null,
    profile: row.profile as Account['profile'],
    limits: row.limits_json ? parseJson(row.limits_json, null) : null,
    warmupStartedAt: (row.warmup_started_at as number | null) ?? null,
    riskStrikes: Number(row.risk_strikes),
    riskReason: (row.risk_reason as string | null) ?? null,
    riskUntil: (row.risk_until as number | null) ?? null,
    lastRiskAt: (row.last_risk_at as number | null) ?? null,
    paceUntil: Number(row.pace_until),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function mapContact(row: Row): Contact {
  return {
    accountId: row.account_id as string,
    id: row.id as string,
    name: row.name as string,
    remark: (row.remark as string | null) ?? null,
    kind: row.kind as Contact['kind'],
    memberCount: (row.member_count as number | null) ?? null,
    updatedAt: Number(row.updated_at),
  };
}

export function mapUserIdentity(row: Row): UserIdentity {
  return {
    accountId: row.account_id as string,
    wxid: row.wxid as string,
    nickname: (row.nickname as string | null) ?? null,
    isSelf: Boolean(row.is_self),
    firstSeenAt: Number(row.first_seen_at),
    lastSeenAt: Number(row.last_seen_at),
    lastMessageAt: (row.last_message_at as number | null) ?? null,
    messageCount: Number(row.message_count),
  };
}

export function mapUserMemory(row: Row): UserMemory {
  return {
    id: row.id as string,
    accountId: row.account_id as string,
    wxid: row.wxid as string,
    key: (row.key as string | null) ?? null,
    content: row.content as string,
    source: row.source as UserMemory['source'],
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function mapMessage(row: Row): Message {
  return {
    id: row.id as string,
    accountId: row.account_id as string,
    conversationId: row.conversation_id as string,
    conversationName: (row.conversation_name as string | null) ?? null,
    conversationType: row.conversation_type as Message['conversationType'],
    senderId: row.sender_id as string,
    senderName: (row.sender_name as string | null) ?? null,
    direction: Boolean(row.is_self) ? 'out' : (row.direction as Message['direction']),
    kind: row.kind as Message['kind'],
    content: row.content as string,
    mediaPath: (row.media_path as string | null) ?? null,
    externalId: (row.external_id as string | null) ?? null,
    isSelf: Boolean(row.is_self),
    role: row.role === 'agent' || row.role === 'system' ? row.role : 'user',
    meta: (() => { const value = parseJson<unknown>(row.meta_json, {}); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}; })(),
    createdAt: Number(row.created_at),
  };
}

export function mapRule(row: Row): Rule {
  return {
    id: row.id as string,
    name: row.name as string,
    enabled: Boolean(row.enabled),
    priority: Number(row.priority),
    matchType: row.match_type as Rule['matchType'],
    pattern: row.pattern as string,
    scope: row.scope as Rule['scope'],
    scopeIds: parseJson<string[]>(row.scope_ids, []),
    replyText: row.reply_text as string,
    cooldownSec: Number(row.cooldown_sec),
    maxPerDay: Number(row.max_per_day),
    oncePerConversation: Boolean(row.once_per_conversation),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function mapOutbox(row: Row): OutboxItem {
  return {
    id: row.id as string,
    accountId: row.account_id as string,
    conversationId: row.conversation_id as string,
    kind: row.kind as OutboxItem['kind'],
    content: row.content as string,
    mediaPath: (row.media_path as string | null) ?? null,
    source: row.source as OutboxItem['source'],
    priority: Number(row.priority),
    status: row.status as OutboxItem['status'],
    decision: (row.decision as string | null) ?? null,
    reason: (row.reason as string | null) ?? null,
    notBefore: Number(row.not_before),
    nextAttemptAt: Number(row.next_attempt_at),
    attempts: Number(row.attempts),
    lastError: (row.last_error as string | null) ?? null,
    messageId: (row.message_id as string | null) ?? null,
    idempotencyKey: (row.idempotency_key as string | null) ?? null,
    meta: (() => { const value = parseJson<unknown>(row.meta_json, {}); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}; })(),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    sentAt: (row.sent_at as number | null) ?? null,
  };
}

export function mapToken(row: Row): ApiToken {
  return {
    id: row.id as string,
    name: row.name as string,
    prefix: row.prefix as string,
    createdAt: Number(row.created_at),
    lastUsedAt: (row.last_used_at as number | null) ?? null,
  };
}

export function mapWebhook(row: Row): Webhook {
  return {
    id: row.id as string,
    url: row.url as string,
    secret: row.secret as string,
    events: parseJson<string[]>(row.events_json, []),
    enabled: Boolean(row.enabled),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function mapDelivery(row: Row): WebhookDelivery {
  return {
    id: row.id as string,
    webhookId: row.webhook_id as string,
    event: row.event as string,
    status: row.status as WebhookDelivery['status'],
    attempts: Number(row.attempts),
    lastStatusCode: (row.last_status_code as number | null) ?? null,
    lastError: (row.last_error as string | null) ?? null,
    createdAt: Number(row.created_at),
    deliveredAt: (row.delivered_at as number | null) ?? null,
    nextAttemptAt: (row.next_attempt_at as number | null) ?? null,
  };
}

export function mapRiskEvent(row: Row): RiskEvent {
  return {
    id: row.id as string,
    accountId: row.account_id as string,
    type: row.type as string,
    level: row.level as RiskEvent['level'],
    message: (row.message as string | null) ?? null,
    meta: (() => { const value = parseJson<unknown>(row.meta_json, {}); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}; })(),
    createdAt: Number(row.created_at),
  };
}
