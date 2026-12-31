import { z } from 'zod'
import { sensitive } from '../public-files.ts'
import { SendCorrection, WechatDenied, type Operation } from './access.ts'
import { WechatReadExhausted } from './login.ts'
import type { GroupMention } from './mention.ts'
import { chatNotFound } from './native.ts'
import { bodyHit, listPreview, messagePreview } from './previews.ts'
import type { WechatStorage } from './storage.ts'

type Row = Record<string, unknown>
type Listing = { limit?: number; search?: string }
export const messageDirections = ['incoming', 'outgoing'] as const
type Direction = typeof messageDirections[number]
type Directory = 'chats' | 'contacts' | 'groups'
export const attachmentKinds = ['image', 'file', 'voice', 'video', 'sticker'] as const
type AttachmentType = typeof attachmentKinds[number] | 'attachment'
type MessageListing = Listing & { sender_name?: string; direction?: Direction; attachment_type?: AttachmentType }
const downloadable = new Set<string>(attachmentKinds)
export type MediaSelection = {
  message_id?: string
  latest?: AttachmentType
  direction?: Direction
}
const recentLimit = 100
const chatLimit = 50
export const messageTextLimit = 1800
const identifier = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,159}(?:@chatroom)?$/
const conversationHint = 'conversation_id 请使用微信工具返回的会话 ID，不能填昵称或群名。'

export function validId(input: unknown): input is string {
  return typeof input === 'string' && identifier.test(input)
}

// Native message IDs encode a source record. They can be longer than chat IDs.
export function validMessageId(input: unknown): input is string {
  return validId(input) || (typeof input === 'string' && /^msg_[a-zA-Z0-9_-]{1,8188}$/.test(input))
}

export function fitsMessage(text: string) {
  // A Unicode scalar occupies at most two UTF-16 units. Don't expand an unbounded body.
  return text.length <= 2 * messageTextLimit && [...text].length <= messageTextLimit
}

// Check the target after rejecting unsafe input but before any file or WeChat access.
export function sendTargetCorrection(conversation: string) {
  if (!validId(conversation)) return new SendCorrection(conversationHint)
}

function conversationId(input: string) {
  if (!validId(input)) throw new WechatDenied(conversationHint)
  return input
}

export function id(input: unknown) {
  if (!validId(input)) throw new Error()
  return input
}

function count(input = 20, max = 100) {
  if (!Number.isInteger(input) || input < 1 || input > max) throw new WechatDenied('limit 请填写 1–' + max + ' 的整数。')
  return input
}

function query(input?: string) {
  if (input === undefined) return
  const value = input.trim()
  if (!value || !value.isWellFormed() || value.length > 100 || /^-|[\\/\p{Cc}\p{Cf}]|^[a-z]+:/iu.test(value)) {
    throw new WechatDenied('search 请填写 1–100 个字符的非空关键词，不以 - 开头，不含路径、网址或控制字符。')
  }
  return value
}

function page(data: Row): Row[] {
  if (!Array.isArray(data.items)) throw new Error()
  return data.items
}

function validRow(item: Row): item is Row & { id: string } {
  return item && typeof item === 'object' && !Array.isArray(item) && validId(item.id)
}

function rows(data: Row) {
  return page(data).filter(validRow)
}

// Never return raw chat/profile objects, cursor, read versions, URLs or device metadata.
function label(...choices: unknown[]) {
  for (const value of choices) {
    if (typeof value === 'string' && value.trim() && value.length <= 160 && value.isWellFormed() &&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|:\/\/|^(?:[\\/]|.:\\)/u.test(value) && !sensitive.test(value)) return value.trim()
  }
}

function contact(row: Row) {
  const remark = label(row.remark)
  return {
    conversation_id: id(row.id),
    name: remark ?? label(row.displayName, row.nickname),
    name_is_remark: remark ? true : undefined,
  }
}

// Marking a chat unread changes its badge, not the number of new messages.
function unreadState(row: Row) {
  const n = row.unreadCount
  return {
    unread: typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined,
    marked_unread: typeof row.markedUnread === 'boolean' ? row.markedUnread : undefined,
  }
}

function chat(row: Row) {
  const entry = contact(row)
  return {
    ...entry, conversation_type: row.kind === 'system' ? 'system'
      : entry.conversation_id.endsWith('@chatroom') ? 'group' : 'private',
    ...unreadState(row),
    muted: typeof row.muted === 'boolean' ? row.muted : undefined,
    pinned: typeof row.pinned === 'boolean' ? row.pinned : undefined,
  }
}

// A saved friend can have no thread yet. Unlike contacts find, contacts get
// also returns non-friends, so validate the exact record in the live login.
async function firstRecipient(op: Operation, conversation: string) {
  const unavailable = '未发送。无法核实微信收件人，请确认联系人和连接状态，不要自动重试。'
  if (conversation.endsWith('@chatroom') || conversation === 'filehelper' || conversation.startsWith('weixin') ||
      op.session.isSelf?.(conversation)) throw new WechatDenied(unavailable)
  const row = await op.run(['contacts', 'get', conversation]).catch(error => {
    if (error instanceof WechatReadExhausted || error instanceof WechatDenied) throw error
    throw new WechatDenied(unavailable)
  })
  const peer = row.classification as Row | undefined
  if (row.id !== conversation || row.username !== conversation || row.relation !== 'friend' || row.blocked !== false ||
      row.deleted || row.kind === 'system' || row.kind === 'group' || peer?.namespace !== 'wechat' || peer.category !== 'unknown') {
    throw new WechatDenied(unavailable)
  }
  const target = chat(row)
  if (!target.name || target.name === conversation) throw new WechatDenied(unavailable)
  return target
}

export async function chatInfo(op: Operation, conversation: string, purpose: 'query' | 'send' = 'query') {
  const row = await op.run(['chats', 'get', conversationId(conversation)])
  if (purpose === 'send' && row.state === chatNotFound) return firstRecipient(op, conversation)
  if (row.id !== conversation) throw new Error()
  return chat(row)
}

const lookupScope = {
  contacts: ['已保存的联系人', '准确备注或姓名'],
  groups: ['已保存的群聊', '准确群名'],
  chats: ['最近会话', '准确备注或会话名称'],
  members: ['指定群的成员', '群内昵称'],
} as const

function lookupPreview<T>(kind: Directory | 'members', word: string | undefined, items: T[]) {
  if (!word || items.length) return listPreview(items)
  const [source, clue] = lookupScope[kind]
  const fallback = kind === 'contacts' || kind === 'groups'
    ? '仅为联系该对象时，可用原完整关键词在 wx_list_conversations 补查一次。个人与群不可互相替代。'
    : '停止查找。'
  return {
    items,
    scope: source + '中无匹配项。单纯查询只报告结果。' + fallback +
      '仍需定位时请用户补充' + clue + '，不要缩短关键词、遍历名单、翻阅聊天或猜测。',
  }
}

function nameKey(entry: { name?: string; conversation_type?: string }) {
  return (entry.conversation_type ?? '') + ':' + (entry.name ?? '').normalize().toLowerCase()
}

export async function unreadChats(op: Operation, { limit, search }: Listing) {
  if (search !== undefined) throw new WechatDenied('未读概览请只用 unread_only=true，不要同时填写 search。')
  const size = count(limit ?? chatLimit, chatLimit)
  const recent = page(await op.run(['chats', 'list', '--limit', String(chatLimit)])).slice(0, chatLimit)
  const matches = []
  let unknown = 0
  for (const row of recent) {
    if (!validRow(row)) {
      unknown++
      continue
    }
    const state = unreadState(row)
    if (state.unread === undefined) unknown++
    if (!state.unread && !state.marked_unread) continue
    const { name } = contact(row)
    matches.push({ name: name === row.id ? undefined : name, ...state })
  }
  return {
    items: matches.slice(0, size),
    scope: `仅查最近 ${recent.length} 个会话，不代表全部。已确认 ${matches.length} 个会话有未读状态。` +
      (matches.some(item => item.marked_unread) ? 'marked_unread=true 表示手动标记，不增加未读消息数。' : '') +
      (unknown ? `共 ${unknown} 个会话的未读数未知。` : '') +
      (matches.length > size ? `仅预览前 ${size} 个未读会话。` : '') +
      '按此范围回答，不扩大查询，不打开聊天。',
  }
}

export async function directory(op: Operation, kind: Directory, { limit, search }: Listing) {
  const word = query(search)
  const size = count(limit, kind === 'chats' ? chatLimit : 100)
  // Native find takes a keyword only. Bound its results here, without falling back to list.
  const result = await op.run(word ? [kind, 'find', word] : [kind, 'list', '--limit', String(size)])
  const matches = rows(result)
  const project = kind === 'chats' ? chat : contact
  const items = matches.slice(0, size).map(project)
  if (!word || !items.length) return lookupPreview(kind, word, items)
  const preview = listPreview(items, {
    total: matches.length,
    note: '预览不代表唯一。标记 ambiguous 的对象有同名匹配，联系前请用户补充' + lookupScope[kind][1] +
      '，不要默认第一项、扩大查找或查看聊天。',
  })
  if (Array.isArray(preview)) return preview

  // A caller limit or the inline budget can hide a namesake. Compare only
  // projected names and types, never return details of the omitted matches.
  const shown = new Map(preview.items.map(item => [nameKey(item), item.conversation_id]))
  const ambiguous = new Set<string>()
  for (const row of matches) {
    const key = nameKey(project(row))
    if (shown.has(key) && shown.get(key) !== row.id) ambiguous.add(key)
  }
  return {
    items: preview.items.map(item => ambiguous.has(nameKey(item))
      ? { ...item, conversation_id: undefined, ambiguous: true } : item),
    scope: preview.scope,
  }
}

function memberName(row: Row) {
  return label(row.roomDisplayName, row.displayName, row.nickname, row.mentionName)
}

function groupMembers(op: Operation, conversation: string, word: string | undefined, size: number) {
  return op.run(['groups', 'members', 'list', conversation, ...(word ? ['--search', word] : []), '--limit', String(size)])
}

export async function members(op: Operation, conversation: string, { search, limit = 100 }: Listing) {
  if (!validId(conversation) || !conversation.endsWith('@chatroom')) {
    throw new WechatDenied('conversation_id 请使用 wx_groups 或 wx_list_conversations 返回的群聊 ID，不要填群名或个人 ID。')
  }
  const word = query(search)
  const size = count(limit, 200)
  const result = await groupMembers(op, conversation, word, size)
  return lookupPreview('members', word, rows(result).slice(0, size).map(row => ({
    id: id(row.id), name: memberName(row),
  })))
}

// A displayed page is not evidence of a unique addressee. Keep all matching and
// identity checks local; no list of possible recipients is passed to the model.
function completeResults(result: Row) {
  const items = page(result)
  if (!result.nextCursor && !result.hasMore && items.every(validRow)) return items
}

// An NFD character can itself have other spellings. For the scripts below,
// the singleton aliases come from the Kelvin sign and the two CJK
// compatibility ideograph blocks. Index those small blocks once, not per call.
const memberAliases = new Set(['\u212A'.normalize()])
for (const [start, end] of [[0xf900, 0xfaff], [0x2f800, 0x2fa1f]]) {
  for (let i = start; i <= end; i++) memberAliases.add(String.fromCodePoint(i).normalize())
}
const literalMemberChar = /[\p{Unified_Ideograph}\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Hiragana}\p{Script=Katakana}\p{Extended_Pictographic}\p{N} _.-]/u

// --search is literal. Keep the longest run shared by all canonical spellings,
// excluding marks and the bases they may compose with. Without such a run,
// only a complete bounded page in this room can confirm a unique member.
function memberKeyword(name: string) {
  let best = ''
  let run = ''
  for (const char of name.normalize('NFD').replace(/.?\p{M}+/gu, '|')) {
    if (!literalMemberChar.test(char) || memberAliases.has(char)) {
      run = ''
      continue
    }
    if (!run && (char === '-' || char === ' ')) continue
    run += char
    if (char !== ' ' && run.length > best.length) best = run
  }
  return best || undefined
}

// null means a complete search found nobody; undefined means not verifiable.
async function exactMember(op: Operation, room: string, name: string, byId = false, nameSlot?: string) {
  const result = await groupMembers(op, room, memberKeyword(query(name)!), 200)
  const entries = completeResults(result)
  if (!entries || entries.length >= 200 || result.groupId !== undefined && result.groupId !== room) return
  let member: { id: string; name?: string } | null = null
  for (const row of entries) {
    const display = memberName(row)
    const nickname = display?.normalize()
    // A space before a likely message isn't proof of a name boundary.
    if (nickname && nickname.length > name.length && nameSlot?.startsWith(nickname)) return
    if (nickname !== name && !(byId && row.id === name)) continue
    if (row.id.endsWith('@chatroom') || (row.groupId !== undefined && row.groupId !== room) ||
        (row.username !== undefined && row.username !== row.id) || (member && member.id !== row.id)) return
    member ??= { id: row.id, name: display }
  }
  return member
}

export async function resolveMention(op: Operation, target: Awaited<ReturnType<typeof chatInfo>>, request: GroupMention,
  expected?: readonly string[]) {
  const { conversation_id: room } = target
  const wrongGroup = '未发送。无法唯一核实目标群或存在同名群。只询问准确群名，请本人用「」标明；确实同名时请本人先在微信中区分群名。' +
    '不能根据群主或成员区分群，不要索取这些信息，不要改发私聊或普通消息。'
  const group = target.name?.normalize()
  if (target.conversation_type !== 'group' || !group || !request.groups.includes(group) ||
      (request.boundRoom && request.boundRoom !== room)) throw new WechatDenied(wrongGroup)
  const keyword = query(request.groups[0])!
  const find = async (kind: 'groups' | 'chats') => {
    const entries = completeResults(await op.run([kind, 'find', keyword]))
    if (!entries) throw new WechatDenied(wrongGroup)
    return entries.filter(row => row.id.endsWith('@chatroom')).map(row => {
      const title = contact(row).name?.normalize()
      if (!title) throw new WechatDenied(wrongGroup)
      return { id: row.id, title }
    })
  }
  // A same-name group may only be in recent chats. The same room in both
  // directories is one destination, not an ambiguity.
  const [saved, recent] = await Promise.all([find('groups'), find('chats')])
  const matches = [...saved, ...recent].filter(row => request.groups.includes(row.title))
  if (new Set(matches.map(row => row.id)).size !== 1 || !matches.some(row => row.id === room && row.title === group)) {
    throw new WechatDenied(wrongGroup)
  }
  if (!request.member) return ['--mention-all']

  const resolved = new Set<string>()
  for (const member of new Set([...(request.preceding ?? []), request.member])) {
    const user = await exactMember(op, room, member, !!expected, member === request.member ? request.nameSlot : undefined)
    if (!user) {
      if (!request.preceding) request.unresolvedRoom = { room, group }
      const missing = request.boundRoom ? '准确群名和完整群昵称' : '能区分的完整群昵称'
      throw new WechatDenied('未发送。群内未找到唯一成员或存在同名。请直接用一句话询问' + missing +
        '，等本人下一条消息。不用提问工具，不重试，不改发普通消息。')
    }
    resolved.add(user.id)
  }
  if (expected && (expected.length !== resolved.size || expected.some(member => !resolved.has(member)))) {
    throw new WechatDenied('未发送。成员 ID 与本人指定的群内成员不符，请先核实，不要改发普通消息。')
  }
  return (expected ?? [...resolved]).flatMap(member => ['--mention', member])
}

function kind(row: Row) {
  switch (row.type) {
    case 1: return 'text'
    case 3: return 'image'
    case 34: return 'voice'
    case 43: case 62: return 'video'
    case 47: return 'sticker'
    case 49: return row.appMessageType === 57 ? 'text' : row.appMessageType === 6 ? 'file' : 'other'
    case 10000: case 10002: return 'system'
    default: return 'other'
  }
}

function messageRef(row: Row, conversation: string) {
  if (!validMessageId(row.id) || (row.threadId ?? row.peerId) !== conversation) throw new Error()
  return {
    message_id: row.id, conversation_id: conversation, kind: kind(row),
    direction: row.direction === 'incoming' || row.direction === 'outgoing' ? row.direction : undefined,
    created_at: Number.isSafeInteger(row.createdAt) || (typeof row.createdAt === 'string' &&
      /^[\d:T.Z+-]{10,45}$/.test(row.createdAt)) ? row.createdAt : undefined,
  }
}

function message(row: Row, conversation: string, includeBody: boolean) {
  const { direction, created_at, ...ref } = messageRef(row, conversation)
  const body = includeBody && (ref.kind === 'text' || ref.kind === 'system') && typeof row.body === 'string'
    ? row.body : undefined
  const content = body && !sensitive.test(body) ? body.toWellFormed() : undefined
  return {
    ...ref, sender_id: validId(row.senderId) ? row.senderId : undefined,
    sender_name: label(row.senderName), direction, created_at,
    content, truncated: body && body !== content ? true : undefined,
  }
}

export async function oneMessage(op: Operation, conversation: string | undefined, messageId: string) {
  if (!validMessageId(messageId)) throw new WechatDenied('message_id 请使用微信工具返回的同一会话中的消息 ID。')
  const scope = conversation === undefined ? [] : [conversationId(conversation)]
  const result = await op.run(['messages', 'get', ...scope, messageId])
  if (result.id !== messageId) throw new Error()
  return {
    ...messageRef(result, conversation ?? id(result.threadId)),
    server_id: result.serverId, sender_id: result.senderId,
  }
}

async function recentRows(op: Operation, conversation: string, limit: number) {
  const result = await op.run(['messages', 'list', conversationId(conversation), '--limit', String(limit)])
  return page(result).slice(0, limit)
}

function scope(size: number) {
  return size ? '本会话本次登录已同步的最近 ' + size + ' 条消息' : '本会话本次登录暂无已同步消息'
}

function noMatch(size: number) {
  return scope(size) + (size ? '中未找到匹配项' : '') + '，历史可能不完整。请按此范围回答，不要扩大查询、下载或导出。'
}

function timestamp({ created_at }: ReturnType<typeof messageRef>) {
  if (typeof created_at === 'number') return created_at
  return typeof created_at === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(created_at) ? Date.parse(created_at) : NaN
}

// Date.parse alone can silently roll an impossible date into the next month.
const zonedTime = z.iso.datetime({ offset: true }).or(z.iso.datetime({ offset: true, precision: -1 }))

function localTime(item: ReturnType<typeof messageRef>, formatter: Intl.DateTimeFormat) {
  if (typeof item.created_at === 'string' && !zonedTime.safeParse(item.created_at).success) return
  const date = new Date(timestamp(item))
  if (Number.isFinite(date.getTime())) return formatter.format(date)
}

function matchesAttachment(kind: string, type: AttachmentType) {
  return downloadable.has(kind) && (type === 'attachment' || kind === type)
}

export async function attachmentMessage(op: Operation, conversation: string, { message_id, latest, direction }: MediaSelection) {
  if (latest === undefined) {
    if (message_id === undefined || direction !== undefined) {
      throw new WechatDenied('请选择 message_id 或 latest 其中一项，direction 仅用于 latest。')
    }
    const detail = await oneMessage(op, conversation, message_id)
    if (!downloadable.has(detail.kind)) throw new Error()
    return detail
  }
  if (message_id !== undefined) throw new WechatDenied('message_id 和 latest 不能同时指定。')

  // Resolve locally without projecting bodies or invoking message storage.
  const recent = await recentRows(op, conversation, recentLimit)
  const matches = recent.map(row => messageRef(row, conversation)).filter(item =>
    matchesAttachment(item.kind, latest) && (!direction || item.direction === direction))
  if (!matches.length) return { status: 'not_found', scope: noMatch(recent.length) }
  // Use the native order for ties or incomplete timestamps.
  const times = matches.map(timestamp)
  const selected = matches[times.every(Number.isFinite) ? times.indexOf(Math.max(...times)) : 0]
  const detail = await oneMessage(op, conversation, selected.message_id)
  if (detail.kind !== selected.kind || (direction && detail.direction !== direction)) throw new Error()
  return detail
}

// Resolve the author before applying direction, attachment, text or count
// filters. A partial roster or contradictory IDs cannot prove uniqueness.
async function authorRows(op: Operation, room: string, recent: Row[], author: string) {
  const people = recent.filter(row => kind(row) !== 'system')
  const sameName = (row: Row) => label(row.senderName)?.normalize() === author
  const unnamed = (row: Row) => row.senderName == null || typeof row.senderName === 'string' && !row.senderName.trim()
  const named = people.filter(sameName)
  if (named.length > 1 && named.some(row => !validId(row.senderId) || row.senderId.endsWith('@chatroom') ||
      row.senderId !== named[0].senderId)) return
  if (!people.some(row => unnamed(row) && validId(row.senderId) && !row.senderId.endsWith('@chatroom'))) return named

  const member = await exactMember(op, room, author)
  if (member === null && !named.length) return []
  if (!member || named.some(row => row.senderId !== member.id)) return
  return people.filter(row => row.senderId === member.id && (sameName(row) || unnamed(row)))
    .map(row => unnamed(row) ? { ...row, senderName: member.name } : row)
}

export async function messages(op: Operation, conversation: string, filters: MessageListing, storage: WechatStorage) {
  const { limit, search, sender_name, direction, attachment_type } = filters
  if (attachment_type && search !== undefined) {
    throw new WechatDenied('attachment_type 与 search 不能同时使用，不支持检索附件文件名或内容。')
  }
  const word = query(search)?.toLowerCase()
  const size = count(limit)
  const author = label(sender_name)?.normalize()
  if (sender_name !== undefined && (!author || !conversation.endsWith('@chatroom'))) {
    throw new WechatDenied('sender_name 仅用于群聊，请填写完整的群内发送者名称。')
  }
  // messages list has no server-side search. Be explicit about the bounded window.
  const result = await recentRows(op, conversation, word || author || direction || attachment_type ? recentLimit : size)
  const recent = result.filter(row => validMessageId(row?.id))
  const rows = author ? await authorRows(op, conversation, recent, author) : recent
  if (!rows) {
    return {
      items: [],
      scope: '群内同名或成员信息不完整，无法唯一核实发送者。规范等价的写法按同一昵称处理。' +
        '直接用一句话请用户补充能区分的完整群昵称，等本人回复。不要换写法重查、猜测、扩大查询或读取其他聊天。',
    }
  }
  const matches = rows.map(row => message(row, conversation, !attachment_type))
  const searchSender = !author && !direction
  const selected = []
  for (const item of matches) {
    if (direction && (item.kind === 'system' || item.direction !== direction)) continue
    if (attachment_type && !matchesAttachment(item.kind, attachment_type)) continue
    const hit = word && item.content ? bodyHit(item.content, word) : undefined
    if (word && !hit) {
      if (!searchSender || ![item.sender_name, item.sender_id].some(field => field?.toLowerCase().includes(word))) continue
    }
    selected.push({ item, hit })
    if (selected.length === size) break
  }
  if (!selected.length) return {
    items: [],
    scope: noMatch(recent.length) + (direction === 'incoming' ? '' : '未查到不代表发送失败，不据此重发。'),
  }
  const items = selected.map(({ item }) => item)
  const saved = await storage.save(op, 'messages', Buffer.from(JSON.stringify({ items }, null, 2) + '\n'), 'json')
  const hasMedia = items.some(item => downloadable.has(item.kind))
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset',
  })
  const preview = selected.map(({ item, hit }) => ({ item: { ...item, local_time: localTime(item, formatter) }, hit }))
  // One match in a search or batch is still a preview, not a request for the original.
  const single = limit === 1 && !word && items[0].kind === 'text' ? items[0] : undefined
  const original = single?.truncated ? undefined : single?.content
  const wholeText = !!original && fitsMessage(original)
  let warning = ''
  if (single && !wholeText) {
    warning = (original
      ? `原文超过 Spark 微信工具的单条发送上限 ${messageTextLimit} 字，不能原样发送。若要求原样转发，只说明超长和未发送，不复述片段、不要求重贴或重新同步、不承诺后续投递。`
      : '正文不完整，不能原样发送。') + '请说明限制并停止，不要猜词拼接、拆分或用命令及文件工具补读私存。'
  }
  return messagePreview(preview, {
    ...saved,
    scope: '仅限' + scope(recent.length) + '，历史可能不完整。“明天”等相对日期按该条消息的本机日期 local_time 理解，' +
      '无需终端换算；缺失时不推算。' +
      (direction === 'incoming' ? '最近收到的消息不一定是对刚发消息的回复。' : '') +
      (items.some(item => item.direction === 'outgoing')
        ? '历史记录不是发送回执。即使最新一条同文，也不能证明本次投递成功、失败或对方已收到、已读。' : '') +
      warning +
      (hasMedia ? '只问文字时不要下载附件。仅在本人明确要求附件时下载，勿用通用工具打开私存的 dsh_path。' : ''),
  }, wholeText)
}
