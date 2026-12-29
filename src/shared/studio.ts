import { z } from 'zod'
import type { GO_DEFAULT_MODEL, OFFICIAL_PROVIDER } from './model-endpoint.ts'
import type { finishMobileCard, MobileAnswer, MobileTicket, presentMobileCard } from './mobile-prompts.ts'
import type {
  AccessRequestInput, AgentAccessInput, ConnectionState, Credentials, FriendAction, HistoryPage, LoginMethods, Message, Snapshot,
  SignedDevice, TaskAccessInput, TeamChannel, TeamMemberPage, TeamMemberQuery, User,
} from './team.ts'

export type Preferences = {
  baseUrl: string
  model: string
  workspace: string
  persona: string
  personaEnabled: boolean
  maxTokens: number
  contextWindow: number
  effort: '' | 'low' | 'medium' | 'high' | 'max'
  vision: boolean
}

export type ModelKeySource = 'dsh' | 'environment' | 'missing'

export type ModelEndpoint = {
  kind: 'go' | 'deepseek' | 'custom'
  provider: string
  baseUrl: string
  models: string[]
  /** A key entered in Spark only. The launch credential is separate. */
  configured: boolean
}

export type ModelApiState = {
  modelNeedsSetup?: true
  current: { provider: string; model: string }
  official: {
    provider: typeof OFFICIAL_PROVIDER
    model: typeof GO_DEFAULT_MODEL
    status: 'signed-out' | 'missing' | 'unavailable' | 'configured' | 'conflict'
  }
  launch: {
    provider: 'spark-model'; model: string; go: boolean; source: ModelKeySource
    additional?: { provider: string; models: string[] }
  }
  subscriptions: ModelEndpoint[]
  custom: ModelEndpoint[]
  revision: string
}

export type ModelTarget =
  | { kind: 'launch' }
  | { kind: 'go' | 'deepseek'; key?: string }
  | { kind: 'custom'; baseUrl: string; key?: string }

export type ModelApiChange = { ifMatch: string } & (
  | { kind: 'official'; model: typeof GO_DEFAULT_MODEL }
  | { kind: 'launch'; model?: string }
  | (Exclude<ModelTarget, { kind: 'launch' }> & { model: string })
)

export type ModelCheck = { ifMatch: string } & (
  | { action: 'list'; target: ModelTarget }
  | { action: 'test'; model: string; target: ModelTarget }
  | { action: 'test'; model: typeof GO_DEFAULT_MODEL; target: { kind: 'official' } }
)

export type AnswerStage =
  | { phase: 'generating'; runId: string }
  | { phase: 'stopping' | 'sending' }

export type TeamState = {
  user: User | null
  relay: string
  status: ConnectionState | 'signed-out'
  snapshot: Snapshot | null
  taskAccessSupported: boolean
  /** Ephemeral owner preference. A new login never accepts the previous window's revision. */
  friendSummaries: { enabled: boolean; revision: string } | null
  /** Friendship IDs with matching relay and local consent for this workspace. */
  localTaskAccess: string[]
  /** @deprecated Old clients cannot grant task access. Always empty. */
  auto: string[]
  pending: number[]
  /** Queued, active or awaiting result delivery. Failed and stopped tasks are not queued. */
  pendingByFriend: Record<string, number[]>
  answering: number[]
  /** The host runs one answer at a time. Only the generation step can be stopped. */
  answerStage: AnswerStage | null
  stopped: number[]
  failures: Record<number, string>
  /** Opaque handles for unconfirmed deliveries. Their text stays in this login's host memory. */
  resendIds: Record<number, string>
  error: string | null
}

export type UpdateVersion = { id: string; version: string }
export type UpdateState = {
  version: string
  desktopVersion?: string
  mode: 'production' | 'development'
  status: 'disabled' | 'checking' | 'current' | 'available' | 'installing' | 'pending' | 'restarting' | 'error'
  available?: UpdateVersion & { kind?: 'desktop'; notes: string; size: number }
  progress?: number
  pending?: UpdateVersion & { kind?: 'desktop' }
  message?: string
  startup?: string
}

export type DesktopMobileState = {
  name: string
  revision: string
  status: 'connecting' | 'online' | 'retrying' | 'offline' | 'unsupported' | 'blocked' | 'storage'
  connections: number
}

export type StudioState = {
  mobile?: DesktopMobileState
  mobileTickets?: MobileTicket[]
  model: string
  modelNeedsSetup?: boolean
  officialStatus?: ModelApiState['official']['status']
  officialProbeEpoch?: number
  wechatConnected?: boolean
  updates?: UpdateState
  team: TeamState
}

/** The pre-login page has no access to StudioState or team details. */
export type DesktopAccessState = {
  status: 'signin' | 'resume' | 'offline' | 'expired' | 'failed'
  message?: string
}

/** The native thread's recipient, not a grant to send a task. */
export type FriendRecipient =
  | { status: 'unbound' }
  | { status: 'bound'; friendshipId: string }
  | { status: 'unavailable' }

/** The local login page is the only consumer of the short-lived scan image. */
export const wechatLoginState = z.discriminatedUnion('status', [
  z.object({ status: z.enum(['signed-out', 'expired', 'failed', 'disconnected']) }),
  z.object({ status: z.enum(['starting', 'scanned']), attempt: z.uuid() }),
  z.object({
    status: z.literal('waiting'), attempt: z.uuid(), expiresAt: z.int().positive(),
    qrPng: z.base64().max(512 * 1024).startsWith('iVBORw0KGgo'),
  }),
  z.object({ status: z.literal('connected'), revision: z.uuid(), displayName: z.string().max(256).optional() }),
])
export type WechatLoginState = z.infer<typeof wechatLoginState>
export type WechatLoginView = WechatLoginState | { status: 'pending' }
export const wechatStartQuery = z.strictObject({ attempt: z.uuidv4().optional() })
export const wechatStatusQuery = z.strictObject({
  attempt: z.uuid().optional(),
  phase: z.enum(['starting', 'waiting', 'scanned']).optional(),
  immediate: z.literal(true).optional(),
}).refine(query => (!query.phase || !!query.attempt) && (!query.immediate || !!query.phase))
export type WechatStatusQuery = z.infer<typeof wechatStatusQuery>
type WechatResult = WechatLoginState | Promise<WechatLoginState>

export interface WechatLogin {
  readonly connected: boolean
  status(query?: WechatStatusQuery, signal?: AbortSignal): WechatResult
  /** Start a fresh attempt only. Do not return another caller's active attempt. */
  start(attempt?: string): WechatResult
  cancel(attempt: string): WechatResult
  logout(revision: string): WechatResult
}

export type RuntimeReport = {
  time: number
  webVersion: string
  nodeVersion: string
  storage: 'readable' | 'error'
  relay: 'healthy' | 'unavailable' | 'invalid' | 'timeout'
  team: TeamState['status']
  model: 'configured' | 'missing'
}

export type Counts = {
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export const usageQuery = z.strictObject({
  channel: z.enum(['owner', 'personal', 'peer']),
  days: z.literal([0, 1, 7, 30]),
})
export type UsageQuery = z.infer<typeof usageQuery>
export const usageSummaryQuery = usageQuery.pick({ days: true })
export type UsageRow = Counts & {
  label: string
  requests: number
  costUsd: number | null
  unpriced: number
}
export type UsageRequest = Counts & {
  time: number
  session: string
  model: string
  speed: number | null
  firstToken: number | null
  costUsd: number | null
}

export type UsageActivity = {
  /** Sparse, positive local calendar days in the selected reporting window. */
  daily: Record<string, number>
  today: string
  total: number
  peak: number
  longestTaskMs: number | null
  longestStreak: number
  currentStreak: number
}

/** USD per token, except request which is USD per call. Null means no fixed price. */
export type UsageRate = { input: number; output: number; cacheRead: number; cacheWrite: number; request: number }
export type UsagePricing = { rates: Record<string, UsageRate | null>; expiresAt: number }

export type UsageReport = {
  /** Only returned by the owner view, never the legacy source reports. */
  activity?: UsageActivity
  totals: UsageRow
  days: UsageRow[]
  hours: UsageRow[]
  models: UsageRow[]
  sessions: UsageRow[]
  /** All billed attempts in the selected window, newest first. */
  recent: UsageRequest[]
  partial: number
  pricingDate: string
}
export type UsageSummary = Required<Pick<UsageReport, 'activity' | 'totals' | 'models' | 'partial'>>
type Result = { ok: true }
type Peer = { peer: string; friendshipId: string }
type FriendChange =
  | { handle: string; action: Exclude<FriendAction, 'remove'>; friendshipId?: never }
  | { handle: string; action: 'remove'; friendshipId: string }
type Question = Peer & { id: number }
type Empty = Record<string, never>

/** Local owner RPC. Manually entered model keys are write-only; responses never carry credentials. */
export type StudioApi = {
  state: [Empty, StudioState]
  wechatStatus: [WechatStatusQuery, WechatLoginView | { status: 'unchanged' }]
  wechatStart: [z.infer<typeof wechatStartQuery>, WechatLoginView]
  wechatCancel: [{ attempt: string }, WechatLoginView]
  wechatLogout: [{ revision: string }, WechatLoginView]
  presentMobileCard: [z.infer<typeof presentMobileCard>, { answer?: MobileAnswer; expiresAt?: number }]
  finishMobileCard: [z.infer<typeof finishMobileCard>, Result]
  setMobile: [{ ifMatch: string; name: string }, Result]
  signedDevices: [Empty, SignedDevice[]]
  checkUpdate: [Empty, UpdateState]
  installUpdate: [{ id: string; confirmed: true }, UpdateState]
  restartUpdate: [{ id: string; confirmed: true }, UpdateState]
  cancelUpdate: [{ id: string }, UpdateState]
  inspectRuntime: [Empty, RuntimeReport]
  modelApi: [Empty, ModelApiState]
  checkModel: [ModelCheck, { models: string[] } | { ok: true }]
  saveModelApi: [ModelApiChange, ModelApiState]
  clearModelKey: [{ provider: string; ifMatch: string }, ModelApiState]
  usage: [UsageQuery, UsageReport]
  usageSummary: [z.infer<typeof usageSummaryQuery>, UsageSummary]
  usagePricing: [Empty, UsagePricing]
  setFriendSummaries: [{ enabled: boolean; ifMatch: string }, Result]
  friendRecipient: [{ sessionId: string }, FriendRecipient]
  loginMethods: [Empty, LoginMethods & { developmentHandle?: string }]
  login: [Credentials, Result]
  loginDingTalk: [{ attempt: string }, Result]
  cancelDingTalk: [{ attempt: string }, Result]
  logout: [Empty, Result]
  teamMembers: [TeamMemberQuery, TeamMemberPage]
  friend: [FriendChange, Result]
  history: [Peer & { before?: number; channel?: TeamChannel }, HistoryPage]
  read: [Peer & { through: number; channel?: TeamChannel }, Result]
  send: [Peer & { text: string; kind: 'ask'; clientId: string; taskRevision?: number }, Message]
  accessRequest: [AccessRequestInput, Result]
  taskAccess: [TaskAccessInput, Result]
  /** @deprecated Returns task_upgrade_required. */
  agentAccess: [AgentAccessInput, Result]
  /** @deprecated Returns task_upgrade_required. */
  auto: [Peer & { enabled: boolean; revision?: number }, Result]
  pendingQuestion: [Question, Pick<Message, 'id' | 'text' | 'createdAt'>]
  /** Only an existing resendId can deliver the original result; never starts a task. */
  answer: [Question & { resendId: string }, Result]
  cancelAnswer: [Question & { runId: string }, Result]
}
