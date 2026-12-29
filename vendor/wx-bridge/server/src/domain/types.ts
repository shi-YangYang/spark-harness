export type AdapterType = 'mock' | 'native-api';
export type AccountStatus = 'online' | 'offline' | 'paused' | 'risk_paused';
export type MessageKind = 'text' | 'image' | 'file' | 'voice' | 'video' | 'sticker' | 'chat_history' | 'link' | 'system' | 'other';
export type MessageRole = 'user' | 'agent' | 'system';
export type MessageDirection = 'in' | 'out';
export type ConversationType = 'private' | 'group';
export type RuleMatchType = 'exact' | 'contains' | 'prefix' | 'regex' | 'any';
export type RuleScope = 'all' | 'private' | 'group';
export type OutboxSource = 'rule' | 'api' | 'dashboard' | 'system';
export type OutboxStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled' | 'expired' | 'blocked';

export interface NativeApiConfig {
  /**
   * 旧 HTTP 兼容模式地址：存在 baseUrl 时核心作为客户端连接独立 Native API。
   * 缺省时由核心为该账号托管 stdio Native Worker。
   */
  baseUrl?: string;
  apiKey?: string;
  /** Worker 模式：wx 账号 alias（通常来自 LocalLoginService 注册表）。 */
  alias?: string;
  /** Worker 模式：消息事件游标文件。 */
  cursorFile?: string;
  /** Worker 模式：false 表示仅创建了账号但尚未完成扫码登录，核心暂不启动 Worker。 */
  autoStart?: boolean;
}

export interface Account {
  id: string;
  name: string;
  adapter: AdapterType;
  adapterConfig: NativeApiConfig | Record<string, never>;
  enabled: boolean;
  status: AccountStatus;
  /** 适配器最近一次上报是否在线；与 paused/risk_paused 等控制状态独立。 */
  adapterOnline: boolean;
  wxid: string | null;
  nickname: string | null;
  profile: 'cautious' | 'balanced' | 'custom';
  limits: GovernorLimits | null;
  warmupStartedAt: number | null;
  riskStrikes: number;
  riskReason: string | null;
  riskUntil: number | null;
  lastRiskAt: number | null;
  paceUntil: number;
  createdAt: number;
  updatedAt: number;
}

export interface Contact {
  accountId: string;
  id: string;
  name: string;
  remark: string | null;
  kind: ConversationType;
  memberCount: number | null;
  updatedAt: number;
}

/** 自有 SQLite 用户目录：wxid 是主键，昵称/备注仅为显示辅助。 */
export interface UserIdentity {
  accountId: string;
  wxid: string;
  nickname: string | null;
  isSelf: boolean;
  firstSeenAt: number;
  lastSeenAt: number;
  lastMessageAt: number | null;
  messageCount: number;
}

export type UserMemorySource = 'command' | 'api' | 'cli' | 'system';

export interface UserMemory {
  id: string;
  accountId: string;
  wxid: string;
  key: string | null;
  content: string;
  source: UserMemorySource;
  createdAt: number;
  updatedAt: number;
}

export interface Message {
  id: string;
  accountId: string;
  conversationId: string;
  conversationName: string | null;
  conversationType: ConversationType;
  senderId: string;
  senderName: string | null;
  direction: MessageDirection;
  kind: MessageKind;
  content: string;
  mediaPath: string | null;
  externalId: string | null;
  isSelf: boolean;
  role: MessageRole;
  meta: Record<string, unknown>;
  createdAt: number;
}

export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  matchType: RuleMatchType;
  pattern: string;
  scope: RuleScope;
  scopeIds: string[];
  replyText: string;
  cooldownSec: number;
  maxPerDay: number;
  oncePerConversation: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface OutboxItem {
  id: string;
  accountId: string;
  conversationId: string;
  kind: OutboxKind;
  content: string;
  mediaPath: string | null;
  source: OutboxSource;
  priority: number;
  status: OutboxStatus;
  decision: string | null;
  reason: string | null;
  notBefore: number;
  nextAttemptAt: number;
  attempts: number;
  lastError: string | null;
  messageId: string | null;
  idempotencyKey: string | null;
  meta: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  sentAt: number | null;
}

export type OutboxKind = 'text' | 'sticker' | 'image' | 'file' | 'voice' | 'video';

export interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface Webhook {
  id: string;
  url: string;
  secret: string;
  events: string[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export type WebhookDeliveryStatus = 'pending' | 'delivered' | 'failed';

export interface WebhookDelivery {
  id: string;
  webhookId: string;
  event: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  createdAt: number;
  deliveredAt: number | null;
  /** 下一次重试时间（Unix 毫秒）；已送达/失败时为 null */
  nextAttemptAt: number | null;
}

export interface RiskEvent {
  id: string;
  accountId: string;
  type: string;
  level: 'info' | 'warning' | 'critical';
  message: string | null;
  meta: Record<string, unknown>;
  createdAt: number;
}

/** 入站消息（来自适配器）。 */
export interface InboundMessage {
  externalId?: string;
  conversationId: string;
  conversationName?: string;
  conversationType: ConversationType;
  senderId: string;
  senderName?: string;
  kind: MessageKind;
  content: string;
  isSelf?: boolean;
  timestamp?: number;
  meta?: Record<string, unknown>;
}

export interface AdapterAccountInfo {
  wxid?: string;
  nickname?: string;
}

export interface AdapterContact {
  id: string;
  name: string;
  remark?: string;
  kind: ConversationType;
  memberCount?: number;
}

export type RiskSignalType =
  | 'rate_limited'
  | 'verification_required'
  | 'environment_abnormal'
  | 'session_expired'
  | 'other';

export interface RiskSignal {
  type: RiskSignalType;
  message?: string;
}

export interface AdapterHandlers {
  onInbound(accountId: string, message: InboundMessage): void | Promise<void>;
  onStatus(accountId: string, online: boolean, info?: AdapterAccountInfo): void | Promise<void>;
  onRisk(accountId: string, signal: RiskSignal): void | Promise<void>;
  onContacts?(accountId: string, contacts: AdapterContact[]): void | Promise<void>;
  onSocial?(accountId: string, event: unknown): void | Promise<void>;
}

export type SendErrorCode = 'risk' | 'transient' | 'invalid' | 'offline' | 'unsupported';

export class AdapterSendError extends Error {
  readonly code: SendErrorCode;

  constructor(code: SendErrorCode, message: string) {
    super(message);
    this.name = 'AdapterSendError';
    this.code = code;
  }
}

export interface SendResult {
  messageId?: string;
}

/** 导入自 governor/profiles，仅类型使用，避免与 domain 形成运行时循环依赖。 */
import type { GovernorLimits, GovernorProfile } from '../governor/profiles.js';
export type { GovernorLimits, GovernorProfile };
