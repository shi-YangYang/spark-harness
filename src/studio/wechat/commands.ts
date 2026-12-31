import { z } from 'zod'

// The CLI grammar belongs here, not in a tool argument. Only a pure lookup may
// be transparently retried. Cache refreshes and downloads also require a live
// owner but must not repeat a job, consume a bundle twice or replace an output.
export type CommandKind = 'read' | 'transfer' | 'write' | 'send'
const groups = {
  read: {
    chats: 'list find get', contacts: 'list find get lookup search', 'contacts labels': 'list',
    'contacts requests': 'list get', groups: 'list find get lookup', 'groups members': 'list get', 'groups pins': 'list',
    moments: 'list get status article notices', me: 'get qr-code', favorites: 'list get article', 'favorites tags': 'list',
    transfers: 'list', miniprogram: 'info', messages: 'list get article send-status', 'messages reminders': 'list',
    'messages sends': 'get lookup', 'messages voice': 'get', 'messages red-packet': 'show', 'messages downloads': 'get',
    stickers: 'list show', 'stickers packs': 'list browse show items', calls: 'status devices',
    'media-jobs': 'get', 'account-operations': 'get',
  },
  transfer: {
    contacts: 'avatar refresh sync remark-image', 'contacts labels': 'refresh', groups: 'qr-code refresh sync',
    moments: 'media download', 'me avatar': 'get', 'me cover': 'get', favorites: 'download media',
    miniprogram: 'fetch', messages: 'media download transcribe sync', 'messages downloads': 'save',
    stickers: 'preview download', 'stickers packs': 'download',
  },
  write: {
    chats: 'read unread mute unmute pin unpin fold unfold typing', contacts: 'set remove',
    'contacts labels': 'create rename delete', 'contacts requests': 'accept reject delete send',
    groups: 'create rename my-name remark leave join-approval announce clear-announcement save-to-contacts remove-from-contacts',
    'groups admins': 'add remove', 'groups members': 'add remove', 'groups pins': 'add remove',
    moments: 'read like unlike comment uncomment delete pin unpin post', me: 'set', 'me avatar': 'set', 'me cover': 'set',
    favorites: 'add set remove', 'favorites tags': 'rename remove', messages: 'translate recall',
    'messages reminders': 'add remove', 'messages downloads': 'cancel', 'messages sends': 'cancel',
    'messages voice': 'cancel retry', 'messages red-packet': 'open', 'messages transfer': 'accept refuse',
    stickers: 'prepare add remove move sync', 'stickers packs': 'add remove',
    'media-jobs': 'cancel retry repair-writeback', 'account-operations': 'cancel',
  },
  send: { messages: 'send forward', stickers: 'send' },
} satisfies Record<CommandKind, Record<string, string>>

const commands = new Map<string, CommandKind>()
for (const kind of Object.keys(groups) as CommandKind[]) {
  for (const [group, verbs] of Object.entries(groups[kind])) {
    for (const verb of verbs.split(' ')) commands.set(group + ' ' + verb, kind)
  }
}

// Include clap aliases as well as the primary names. Never inherit an alternate
// endpoint, token, account, file-backed profile or global output option.
const host = /^--(?:json|server|url|server-name|server-config|config|client-config|data-dir|token-file|token-stdin|account|local-profile|listen|network-listen|tls-cert-file|tls-key-file|ca-cert-file)(?:=|$)/

export function commandKind(args: readonly string[]) {
  const [group, verb, sub] = args
  const name = group + ' ' + verb
  const kind = commands.get(name) ?? commands.get(name + ' ' + sub)
  if (!kind || !/^[a-z-]+$/.test(group) || !/^[a-z-]+$/.test(verb) ||
      args.some(arg => typeof arg !== 'string' || arg.includes('\0') || host.test(arg))) {
    throw new Error('微信操作未完成。')
  }
  if ((name === 'messages download' && args.some(arg => /^--detach(?:=|$)/.test(arg))) ||
      (name === 'me qr-code' && args.includes('reset')) || (name === 'moments notices' && args.includes('read'))) return 'write'
  return kind
}

// Match the bridge worker's longer budgets for uploads, bundles and media jobs.
const slowCommands = new Map([
  ['favorites download', 300], ['messages download', 300], ['messages downloads save', 180],
  ['stickers prepare', 180], ['stickers add', 180], ['stickers packs download', 180],
  ['stickers sync', 120], ['stickers download', 120], ['stickers packs add', 120], ['stickers packs remove', 120],
  ['miniprogram fetch', 120], ['moments download', 120], ['moments post', 110], ['messages forward', 120],
])

export function commandTimeout(args: readonly string[], kind: CommandKind) {
  const waitIndex = args.findIndex(arg => /^--wait(?:=|$)/.test(arg))
  const seconds = waitIndex === -1 ? 0 : Number(args[waitIndex].split('=')[1] ?? args[waitIndex + 1])
  if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > 300) throw new Error('微信操作未完成。')
  const name = args[0] + ' ' + args[1]
  const note = (name === 'favorites add' || name === 'favorites set') &&
    args.some(arg => /^--(?:note|image|video|file|from-message|keep)(?:=|$)/.test(arg))
  const base = note ? 300 : slowCommands.get(name) ?? slowCommands.get(name + ' ' + args[2]) ?? (kind === 'read' ? 60 : 90)
  return Math.max(base, seconds + 15) * 1000
}

type Reply = Record<string, unknown>
// Only the host can mark a checked nonzero CLI receipt as valid without a file.
export const noFileReceipt = Symbol('noFileReceipt')
export const downloadSummary = z.object({
  totalItems: z.uint32(), includedItems: z.uint32(), skippedItems: z.uint32(), failedItems: z.uint32(),
  fallbackItems: z.uint32(), totalPosts: z.uint32(), unknownSizeCount: z.uint32(), fetchCount: z.uint32(),
  cachedBytes: z.int().nonnegative(), fetchBytes: z.int().nonnegative(), downloadedBytes: z.int().nonnegative(),
}).partial()
const failureSummary = downloadSummary.required({ totalItems: true, includedItems: true, skippedItems: true, failedItems: true })

function mediaReceipt(args: string[], code: number | null, reply: Reply) {
  const { state, id } = reply
  if (args[0] === 'favorites') {
    const item = args.indexOf('--item')
    const quality = args.indexOf('--quality')
    if (reply.messageId != null || reply.favoriteId != null && reply.favoriteId !== Number(args[2]) ||
        item >= 0 && reply.itemId != null && reply.itemId !== args[item + 1] ||
        reply.quality != null && reply.quality !== (quality >= 0 ? args[quality + 1] : 'best')) return
    // Channels favorites do not have an itemId. An explicitly selected attachment does.
    if (code === 9 && state === 'not_cached' && !reply.clientWaitExpired && args.includes('--cached-only') &&
        reply.favoriteId != null && (item < 0 || reply.itemId != null)) {
      return { [noFileReceipt]: true, state, message: '此收藏附件没有缓存，未下载。' }
    }
  } else if (reply.favoriteId != null || reply.threadId != null && reply.threadId !== args[2] ||
      reply.messageId != null && reply.messageId !== args[3]) return
  if (code === 7 && reply.clientWaitExpired === true && !args.includes('--cached-only') &&
      (state === 'queued' || state === 'running') && (reply.kind == null || reply.kind === 'download') &&
      typeof id === 'string' && /^job_[a-zA-Z0-9_-]{1,196}$/.test(id)) {
    return { [noFileReceipt]: true, state, id }
  }
}

function failedDownload(args: string[], reply: Reply) {
  const parsed = failureSummary.safeParse(reply.summary)
  if (!parsed.success) return
  const summary = parsed.data
  const { totalItems, includedItems, skippedItems, failedItems, totalPosts } = summary
  const domain = args[0]
  const ids = new Set(args.slice(2, args.findIndex(arg => arg.startsWith('--'))))
  if (!ids.size || totalItems !== includedItems + skippedItems + failedItems ||
      includedItems > 0 && !(domain === 'messages' && reply.reason === 'download_finalize_failed') ||
      domain === 'messages' && totalItems !== ids.size ||
      totalPosts !== undefined && (domain !== 'moments' || totalPosts !== ids.size)) return
  // Message items are in chronological order. Match the selection, not its order.
  const [groups, field] = domain === 'messages' ? ['items', 'messageId'] :
    domain === 'favorites' ? ['favorites', 'favoriteId'] : ['moments', 'id']
  if (['items', 'favorites', 'moments'].some(key => key !== groups && key in reply)) return
  const entries = reply[groups]
  if (entries !== undefined) {
    if (!Array.isArray(entries) || entries.length !== ids.size) return
    for (const row of entries) {
      const id = row?.[field]
      if (typeof id !== (domain === 'favorites' ? 'number' : 'string') || !ids.delete(String(id))) return
    }
  }
  const reason = typeof reply.reason === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(reply.reason) ? reply.reason : undefined
  return { [noFileReceipt]: true, state: 'failed', summary, reason }
}

const mediaStates = ['failed', 'cancelled', 'expired', 'unsupported', 'partial', 'needs_review', 'unknown']
const taskStates = new Map([
  ['messages sends', mediaStates], ['messages send-status', mediaStates],
  ['media-jobs', mediaStates], ['messages voice', mediaStates],
  ['messages downloads', ['failed', 'cancelled']],
  ['account-operations', ['failed', 'cancelled', 'expired', 'rejected', 'needs_review', 'unknown']],
])

// wx can record a business outcome on stdout even when it exits nonzero.
// Accept only the matching command, exit code and receipt, never a generic error.
export function nativeOutcome(args: string[], code: number | null, reply: Reply): Reply | undefined {
  const [domain, verb, sub] = args
  const command = domain + ' ' + verb
  const { state, id, errorCode } = reply
  if ('error' in reply || reply.ok === false || reply.success === false || reply.clientInterrupted) return
  if (errorCode == null && args.includes('--output') && !args.includes('--dry-run') && !args.includes('--detach') &&
      reply.output === undefined && reply.contentBytes == null && reply.byteLength == null) {
    if (command === 'favorites media' || command === 'messages media') return mediaReceipt(args, code, reply)
    if (code === 9 && state === 'failed' && !reply.clientWaitExpired && verb === 'download' &&
        ['messages', 'favorites', 'moments'].includes(domain)) return failedDownload(args, reply)
  }
  if (code === 7 && reply.clientWaitExpired === true && !errorCode) {
    if (state === 'preparing' && (command === 'messages download' || command === 'favorites download')) return reply
    if ((command === 'stickers download' || command === 'stickers packs' && sub === 'download') &&
        (state === 'queued' || state === 'running') && typeof id === 'string' && id.startsWith('job_')) return reply
  }
  if (reply.clientWaitExpired || (code !== 8 && code !== 9)) return
  if (!errorCode && (command === 'messages red-packet' && sub === 'open' ||
      command === 'messages transfer' && ['accept', 'refuse'].includes(sub)) &&
      reply.outcome === (code === 8 ? 'unknown' : 'refused')) return reply
  if (typeof state !== 'string' || (code === 8) !== (state === 'needs_review' || state === 'unknown')) return
  if (state === 'partial' && (command === 'moments download' || command === 'favorites download')) {
    const output = args.indexOf('--output')
    if (!errorCode && output >= 0 && typeof reply.output === 'string' && reply.output === args[output + 1]) return reply
    return
  }
  const task = domain === 'messages' ? command : domain
  if (!taskStates.get(task)?.includes(state) || typeof id !== 'string' || !/^[^\s/\\]{1,200}$/u.test(id)) return
  const grouped = domain === 'messages' && verb !== 'send-status'
  const action = grouped ? sub : verb === 'send-status' ? 'get' : verb
  if (task === 'messages sends' && action === 'lookup') {
    if (args[3] !== '--idempotency-key' || !args[4]) return
  } else {
    if (id !== args[grouped ? 3 : 2]) return
    if (!(action === 'get' || action === 'cancel' && state === 'cancelled')) return
  }

  // NativeSendIntent.errorCode describes the recorded attempt, not a failure
  // of this read. Never pass an error envelope or a raw diagnostic as a result.
  const result: Reply = { id, state }
  if (errorCode != null) {
    if (!(task === 'messages sends' || task === 'messages send-status') ||
        !(state === 'failed' || state === 'needs_review') || typeof errorCode !== 'string') return
    if (/^[a-z][a-z0-9_]{0,79}$/.test(errorCode)) result.reason = errorCode
  }
  for (const key of ['kind', 'phase', 'attempts', 'destination', 'threadId', 'assetId', 'completedBytes', 'totalBytes',
    'createdAt', 'updatedAt', 'summary', 'items', 'result']) {
    if (key in reply) result[key] = reply[key]
  }
  if (typeof reply.reason === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(reply.reason)) result.reason = reply.reason
  result.retryable = state === 'failed' && reply.retryable === true
  return result
}

export class WechatWriteOutcome extends Error {
  readonly status: 'unknown' | 'refused'
  constructor(status: 'unknown' | 'refused' = 'unknown') {
    super(status === 'refused' ? '微信操作被拒绝，请勿重试。' : '微信操作未确认或仅部分完成，请先核实结果，勿自动重试。')
    this.status = status
  }
}

export function checkWrite(data: Record<string, unknown>) {
  const favorite = data.favorite as Record<string, unknown> | undefined
  const codes = [data.state, data.outcome, data.status, favorite?.outcome].map(value => String(value ?? '').trim().toLowerCase())
  if (codes.some(code => ['refused', 'rejected', 'denied', 'failed', 'error'].includes(code))) throw new WechatWriteOutcome('refused')
  if (!Object.keys(data).length || data.clientWaitExpired === true || data.success === false || data.ok === false ||
      codes.some(code => ['unknown', 'unconfirmed', 'needs_review', 'partial'].includes(code))) throw new WechatWriteOutcome()
}
