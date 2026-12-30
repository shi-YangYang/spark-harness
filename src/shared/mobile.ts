import { z } from 'zod'
import { usageQuery as usage } from './studio.ts'
import { MOBILE_BYTES } from './mobile-wire.ts'
import { mobileAnswer, mobileCard } from './mobile-prompts.ts'
import { handleSchema, idSchema, messageText } from './team.ts'

// Workbench-local references, never paths, URLs, provider configuration or a
// method name supplied by the phone. The host resolves them in its own catalog.
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const label = z.string().min(1).max(160).regex(/^[^\p{Cc}]+$/u)
const item = z.strictObject({ id, name: label })
const offset = z.int().nonnegative()
const limit = z.int().min(1).max(50).optional()
const workspace = z.strictObject({ workspaceId: id })
const target = workspace.extend({ sessionId: id })
const event = target.extend({
  kind: z.enum(['changed', 'output', 'running', 'question', 'approval', 'settled', 'completed', 'interrupted']),
})
export type MobileEvent = z.infer<typeof event>
const page = z.strictObject({ offset: offset.optional(), limit })
const friend = z.strictObject({ friendId: id })
const requestRevision = z.int().nonnegative()
const friendAccessRequest = friend.extend({ action: z.literal('friendAccessRequest'), requestRevision })
const promptText = messageText.refine(text => text.isWellFormed() && !/dsh-(?:session|plugin):/i.test(text))
export const mobileImageBytes = 40 * 1024
const image = z.strictObject({
  mediaType: z.literal('image/jpeg'),
  data: z.base64().min(4).max(4 * Math.ceil(mobileImageBytes / 3)),
})
const mutations = ['create', 'selectModel', 'send', 'stop', 'rename', 'pin', 'archive'] as const

export const mobileAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('overview') }),
  z.strictObject({
    action: z.literal('watch'), cursor: id.optional(), focus: target.optional(), background: z.boolean().optional(),
    friends: z.literal(true).optional(),
  }).refine(({ background, focus, friends }) => [background, focus, friends].filter(Boolean).length <= 1),
  workspace.extend({
    action: z.literal('sessions'), query: z.string().max(160).optional(),
    offset: offset.optional(), limit, archived: z.boolean().optional(),
  }),
  target.extend({
    action: z.literal('history'), before: offset.optional(), after: offset.optional(), limit,
    officialFailures: z.literal(true).optional(), sendReceipt: z.uuidv4().optional(),
  }).refine(input => input.before === undefined || input.after === undefined),
  workspace.extend({ action: z.literal('create'), modelId: id.optional(), presetId: id.optional() }),
  target.extend({ action: z.literal('selectModel'), modelId: id }),
  target.extend({
    action: z.literal('send'), text: promptText, modelId: id.optional(), attachmentId: id.optional(), image: image.optional(),
  }).refine(input => !input.attachmentId || !input.image),
  workspace.extend({
    action: z.literal('files'), directoryId: id.optional(), query: z.string().max(160).optional(), ...page.shape,
  }),
  workspace.extend({ action: z.literal('preview'), fileId: id }),
  target.extend({ action: z.literal('pending'), draftKeys: z.literal(true).optional() }),
  target.extend({ action: z.literal('respond'), promptId: id, answer: mobileAnswer }),
  page.extend({
    action: z.literal('friends'), accessRequests: z.literal(true).optional(),
    // Match Android's UTF-16 length; Zod max counts Unicode code points.
    query: z.string().refine(text => text.length <= 160).optional(),
  }),
  friendAccessRequest,
  friend.extend({ action: z.literal('friendHistory'), before: idSchema.optional(), limit }),
  friend.extend({ action: z.literal('friendSend'), text: messageText.refine(text => text.isWellFormed()),
    clientId: z.uuidv4(), taskRevision: idSchema }),
  friend.extend({ action: z.literal('friendRead'), through: idSchema }),
  usage.extend({ action: z.literal('usage'), ...page.shape }),
  target.extend({ action: z.literal('stop') }),
  target.extend({ action: z.literal('rename'), title: label.refine(text => !!text.trim()) }),
  target.extend({ action: z.literal('pin'), pinned: z.boolean() }),
  target.extend({ action: z.literal('archive'), archived: z.boolean() }),
])

const session = z.strictObject({
  id, title: label, updatedAt: offset, running: z.boolean(), modelId: id.optional(),
  pinned: z.boolean().optional(), archived: z.boolean().optional(),
  outcome: z.enum(['completed', 'stopped', 'interrupted', 'failed', 'limited']).optional(),
})
const message = z.strictObject({
  index: offset, role: z.enum(['user', 'assistant']), text: z.string(),
  partial: z.boolean().optional(), truncated: z.boolean().optional(),
})
const historySession = session.extend({
  officialFailure: z.enum(['login', 'missing', 'balance', 'limited', 'unavailable']).optional(),
}).refine(row => !row.officialFailure || (!row.running && row.outcome === 'failed'))
const history = z.strictObject({
  action: z.literal('history'), session: historySession, messages: z.array(message).max(50), hasMore: z.boolean(),
  sendReceipt: z.uuidv4().optional(),
})
const prompt = z.strictObject({ id, card: mobileCard, draftKey: id.length(43).optional() })
  .refine(({ id, card, draftKey }) => draftKey === undefined ||
    (draftKey !== id && card.kind === 'question' && !card.continued))
export type MobilePrompt = z.infer<typeof prompt>
const entry = z.strictObject({
  id, name: label, kind: z.enum(['file', 'directory']), path: z.string().min(1).max(384),
})
const friendMessage = z.strictObject({
  id: idSchema, kind: z.enum(['ask', 'reply']), mine: z.boolean(), createdAt: idSchema,
  replyTo: idSchema.optional(), text: z.string().max(16384), truncated: z.boolean().optional(),
})
const contact = item.extend({
  handle: handleSchema, canAsk: z.boolean(), taskRevision: idSchema.optional(),
  requestRevision: requestRevision.optional(), accessRequest: z.enum(['pending', 'declined']).optional(),
  unread: offset, last: friendMessage.optional(),
}).refine(row => {
  if (row.requestRevision === undefined && !row.accessRequest) return true
  if (row.canAsk || row.taskRevision !== undefined) return false
  return row.requestRevision === undefined || !row.accessRequest
})
const counters = z.strictObject({
  requests: offset, uncachedInputTokens: offset, outputTokens: offset, cacheReadTokens: offset, cacheWriteTokens: offset,
})
export const mobileResult = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('overview'), workspaces: z.array(item).max(200), models: z.array(item.extend({ vision: z.boolean().optional() })).max(200),
    presets: z.array(item).max(100), defaultModelId: id.optional(), defaultWorkspaceId: id.optional(),
  }),
  z.strictObject({
    action: z.literal('watch'), cursor: id, events: z.array(event).max(48), reset: z.boolean(), deferred: z.literal(true).optional(),
    friendsChanged: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal('sessions'), sessions: z.array(session).max(50), total: offset }),
  history,
  workspace.extend({
    action: z.literal('files'), entries: z.array(entry).max(50), total: offset, incomplete: z.boolean(),
  }),
  workspace.extend({
    action: z.literal('preview'), fileId: id, path: entry.shape.path, bytes: offset,
    text: z.string().max(12000), truncated: z.boolean(), attachmentId: id,
  }),
  z.strictObject({ action: z.literal('pending'), session, prompt: prompt.optional() }),
  z.strictObject({ action: z.literal('respond'), session, promptId: id }),
  z.strictObject({ action: z.literal('friends'), friends: z.array(contact).max(50), total: offset }),
  friendAccessRequest,
  friend.extend({ action: z.literal('friendHistory'), messages: z.array(friendMessage).max(50), hasMore: z.boolean() }),
  friend.extend({ action: z.literal('friendSend'), clientId: z.uuidv4(), messageId: idSchema }),
  friend.extend({ action: z.literal('friendRead'), through: idSchema }),
  usage.extend({
    action: z.literal('usage'), totals: counters, models: z.array(counters.extend({ label })).max(50),
    total: offset, partial: offset,
  }),
  z.strictObject({ action: z.enum(mutations), session }),
  z.strictObject({
    action: z.literal('error'),
    code: z.enum(['invalid_input', 'not_found', 'busy', 'unavailable', 'denied', 'too_large', 'unsupported', 'failed']),
  }),
])

export type MobileAction = z.infer<typeof mobileAction>
export type MobileResult = z.infer<typeof mobileResult>
export type MobileSession = z.infer<typeof session>
export type MobileHistorySession = z.infer<typeof historySession>
export type MobileMessage = z.infer<typeof message>

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

// Keep a contiguous page from the requested end. A single large message must
// still advance the cursor; mark its excerpt instead of silently losing text.
function fitHistory<T extends { text: string; truncated?: boolean }, P extends { messages: T[]; hasMore: boolean }>(
  page: P & { messages: T[] }, forward: boolean,
): P {
  const messages: T[] = []
  let room = MOBILE_BYTES - size({ ...page, messages, hasMore: false })
  for (const row of forward ? page.messages : page.messages.toReversed()) {
    const bytes = size(row) + Number(messages.length > 0)
    if (bytes > room) {
      if (!messages.length) {
        const excerpt = { ...row, text: '', truncated: true }
        let end = Math.min(row.text.length, room)
        let start = 0
        while (start < end) {
          const mid = Math.ceil((start + end) / 2)
          excerpt.text = row.text.slice(0, mid).toWellFormed()
          if (size(excerpt) <= room) start = mid
          else end = mid - 1
        }
        excerpt.text = row.text.slice(0, start).toWellFormed()
        messages.push(excerpt)
      }
      break
    }
    room -= bytes
    messages.push(row)
  }
  return { ...page, messages: forward ? messages : messages.reverse(), hasMore: page.hasMore || messages.length < page.messages.length }
}

export function matchesMobileResult(input: MobileAction, result: MobileResult) {
  if (result.action === 'error') return true
  if (input.action !== result.action ||
      ('sessionId' in input && (!('session' in result) || result.session.id !== input.sessionId))) return false
  if (input.action === 'watch' && result.action === 'watch') {
    if (!!input.friends !== (result.friendsChanged !== undefined)) return false
    if (result.reset || !input.cursor || result.deferred || result.cursor === input.cursor) {
      return !result.events.length && !result.friendsChanged
    }
    return result.events.every(e => e.kind === 'output'
      ? e.sessionId === input.focus?.sessionId && e.workspaceId === input.focus.workspaceId
      : !input.background || e.kind !== 'changed')
  }
  if (input.action === 'friends' && result.action === 'friends' && !input.accessRequests) {
    return result.friends.every(row => row.requestRevision === undefined && !row.accessRequest)
  }
  if (input.action === 'history' && result.action === 'history') {
    return (input.officialFailures || result.session.officialFailure === undefined) &&
      (result.sendReceipt === undefined || result.sendReceipt === input.sendReceipt)
  }
  if (input.action === 'pending' && result.action === 'pending' && !input.draftKeys) {
    return result.prompt?.draftKey === undefined
  }
  for (const key of ['workspaceId', 'fileId', 'friendId', 'requestRevision', 'clientId', 'through', 'channel', 'days', 'promptId'] as const) {
    if (key in result && Reflect.get(result, key) !== Reflect.get(input, key)) return false
  }
  return true
}

/** Fail closed if a host accidentally returns a full internal model, tool
 * record, configuration, exception, or another session instead of its DTO. */
export function mobileOutput(input: MobileAction, value: unknown): MobileResult {
  const checked = mobileResult.safeParse(value)
  if (!checked.success || !matchesMobileResult(input, checked.data)) return { action: 'error', code: 'failed' }
  const result = checked.data
  if (result.action === 'history') return fitHistory(result, input.action === 'history' && input.after !== undefined)
  if (result.action === 'friendHistory') return fitHistory(result, false)
  return size(result) <= MOBILE_BYTES ? result : { action: 'error', code: 'too_large' }
}
