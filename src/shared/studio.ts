import type { SdkEncodedImageBlock, SdkUserQuestionRequest, SdkUserQuestionResult } from '../sdk/index.ts'
import type { ApprovalRequestParams, ApprovalRequestResult } from '../sdk/protocol.ts'
import type {
  ConnectionState, Credentials, FriendAction, HistoryPage, Message, Registration, Snapshot, User,
} from './team.ts'

export type Preferences = {
  baseUrl: string
  model: string
  workspace: string
  persona: string
  personaEnabled: boolean
  maxTokens: number
  contextWindow: number
  effort: '' | 'low' | 'medium' | 'high'
  vision: boolean
}

export type PersonalSession = {
  id: string
  title: string
  workspace: string
  updatedAt: number
}

export type Entry = {
  id: number
  role: 'user' | 'assistant' | 'error'
  text: string
  time: number
  image?: SdkEncodedImageBlock
}

export type Interaction = { id: string } & (
  | { kind: 'approval'; request: ApprovalRequestParams }
  | { kind: 'question'; request: SdkUserQuestionRequest }
)

export type Progress = {
  sessionId: string
  status: string
  events: string[]
  partial: string
  interactions: Interaction[]
}

export type TeamState = {
  user: User | null
  relay: string
  status: ConnectionState | 'signed-out'
  snapshot: Snapshot | null
  auto: string[]
  pending: number[]
  answering: number[]
  failures: Record<number, string>
  error: string | null
}

export type StudioState = {
  preferences: Preferences
  hasKey: boolean
  sessions: PersonalSession[]
  active: Progress | null
  team: TeamState
}

export type Counts = {
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export type UsageRow = Counts & { label: string; requests: number }
export type UsageRequest = Counts & {
  time: number
  session: string
  model: string
  speed: number | null
  firstToken: number | null
}

export type UsageReport = {
  totals: UsageRow
  days: UsageRow[]
  models: UsageRow[]
  sessions: UsageRow[]
  recent: UsageRequest[]
}
type Result = { ok: true }
type Peer = { peer: string; friendshipId: string }
type Empty = Record<string, never>

/** Same-origin RPC surface. Team tokens, provider credentials and SDK handles never cross it. */
export type StudioApi = {
  state: [Empty, StudioState]
  settings: [Preferences & { apiKey?: string }, Result]
  usage: [{ days: 1 | 7 | 30 | 365 | 0 }, UsageReport]
  run: [{ sessionId?: string; text: string; image?: SdkEncodedImageBlock }, { sessionId: string }]
  personal: [{ sessionId: string }, Entry[]]
  stop: [{ sessionId: string }, Result]
  interact: [{ id: string; answer: SdkUserQuestionResult | ApprovalRequestResult }, Result]
  login: [Credentials, Result]
  register: [Registration, Result]
  logout: [Empty, Result]
  friend: [{ handle: string; action: FriendAction }, Result]
  history: [Peer & { before?: number }, HistoryPage]
  read: [Peer & { through: number }, Result]
  send: [Peer & { text: string; kind: 'ask' | 'text'; clientId: string }, Message]
  auto: [Peer & { enabled: boolean }, Result]
  answer: [Peer & { id: number }, Result]
}
