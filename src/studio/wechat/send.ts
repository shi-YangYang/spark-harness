import { lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sensitive } from '../public-files.ts'
import { deliveryText, SendCorrection, WechatDenied, type Operation } from './access.ts'
import type { MediaKind, Snapshot } from './attachments.ts'
import type { WechatSession } from './login.ts'
import type { MentionOptions } from './mention.ts'
import { mentionPermissionDenied } from './native.ts'
import { chatInfo, fitsMessage, id, messageTextLimit, oneMessage, resolveMention, sendTargetCorrection, validId, validMessageId } from './queries.ts'

type Item = {
  conversationId: string; kind: MediaKind | 'text'; content?: string; quoteMessageId?: string
  mediaPath?: string; fileName?: string
}
type NativeArgs = (requestId: string) => string[]
type Accepted = (result: Record<string, unknown>) => boolean
type DeliveryOptions = {
  check?: () => void; makeArgs?: NativeArgs; confirmed?: Accepted
  target?: Awaited<ReturnType<typeof chatInfo>>
  mentions?: readonly string[]; quoteChecked?: boolean; verify?: () => Promise<void>
}
type Outcome = 'sent' | 'deferred' | 'blocked' | 'unknown'
type Outbox = {
  deliver(item: Item & { idempotencyKey: string }, send: (queued: Item & { requestId: string }) => Promise<void>): Promise<Outcome>
  close(): void
}
type Bridge = { createOutbox(directory: string): Outbox }

const followUp = '追问状态或说“没发出去再发”时，有本次登录的原发送键才用 wx_manage_messages 的 sends-lookup 只查回执。' +
  '查不到仍是未确认，不查聊天、不重发。'
export const unconfirmedSend = '发送结果未确认，不能判定成功或失败，请本人在微信核实，不要重试。' + followUp
const restrictedMention = '微信返回权限限制。发送结果未确认，不能判定成功或失败，请本人在微信核实群提醒权限及发送结果，不要重试或改发普通消息。' + followUp

const results = {
  sent: '微信已受理。收件方状态未知，不推断是否送达、已读或回复。除非用户明确要求，不要读取聊天记录核实。仅代发时，最终只回答「微信已受理。」',
  deferred: '当前时段暂不能发送。消息未发出，也不会自动补发。',
  blocked: '未发送。不要自动重试。',
  unknown: unconfirmedSend,
}

function checkMention(op: Operation, text: string, { mention_name, mention_all, mentions }: MentionOptions) {
  const requested = op.mention
  if (requested?.unresolvedRoom) throw new WechatDenied('未发送。请询问完整群昵称并等本人下一条消息。')
  if (requested === undefined && mention_name === undefined && !mention_all && !mentions) return
  if (!requested || (mention_all && requested.member !== undefined) ||
      (mentions && (!requested.member || mention_name !== undefined || mention_all)) ||
      (mention_name !== undefined && (requested.preceding || mention_name.trim().normalize() !== requested.member))) {
    throw new WechatDenied('未发送。提醒对象必须与本人本轮的明确指令一致。请询问群名及要 @ 的成员或全体，不要重试或改发普通文字。')
  }
  if (mentions && (!mentions.length || mentions.length > 20 || mentions.some(value => !validId(value) || value.endsWith('@chatroom')))) {
    return new SendCorrection('mentions 请填写同一群内 1–20 个已核实的成员 ID。')
  }
  if (!mention_all && mention_name === undefined && !mentions) {
    if (requested.preceding) return new SendCorrection('请用 mentions 填写本人指定的全部群成员 ID。')
    return new SendCorrection(requested.member ? '请用 mention_name 填写本人指定的群内全名。' : '请使用 mention_all=true。')
  }
  if (/^[@＠]/u.test(text)) return new SendCorrection('text 仅填写正文，去掉开头重复的 @ 提醒。')
}

function body(input: string, field: 'text' | 'caption') {
  const content = deliveryText(input)
  if (/[^\P{Cc}\t\n]|[\u202a-\u202e\u2066-\u2069]/u.test(content) || sensitive.test(content)) {
    throw new WechatDenied('未发送。正文不符合安全要求，请勿重试。')
  }
  if (!content || !content.isWellFormed() || !fitsMessage(content)) {
    return new SendCorrection(`${field} 需为非空的有效正文，最多 ${messageTextLimit} 字，不要自行删改本人指定的内容。`)
  }
  return content
}

export function hasReceipt(value: unknown) {
  return typeof value === 'string' && !!value.trim()
}

export function mediaAccepted(result: Record<string, unknown>) {
  const chunks = (result.result as { chunks?: unknown } | undefined)?.chunks
  return result.state === 'accepted' && hasReceipt(result.serverMessageId) &&
    (chunks === undefined || (Array.isArray(chunks) && chunks.length > 0 &&
      chunks.every(chunk => chunk?.state === 'accepted' && hasReceipt(chunk.serverMessageId))))
}

export function sender(root: string) {
  const queues = new WeakMap<WechatSession, Outbox>()

  async function outbox(op: Operation) {
    const path = join(root, 'dist', 'wechat', 'outbox.mjs')
    if (!lstatSync(path).isFile() || realpathSync.native(path) !== join(realpathSync.native(root), 'dist', 'wechat', 'outbox.mjs')) {
      throw new Error()
    }
    const bridge: Bridge = await import(pathToFileURL(path).href)
    op.check()
    let queue = queues.get(op.session)
    if (!queue) {
      queue = bridge.createOutbox(op.session.directory)
      queues.set(op.session, queue)
      op.session.signal.addEventListener('abort', queue.close, { once: true })
    }
    return queue
  }

  async function deliver(op: Operation, item: Item, options: DeliveryOptions = {}) {
    const { check, makeArgs, confirmed } = options
    const target = options.target ?? await chatInfo(op, item.conversationId, 'send')
    // The opening address qualifies that recipient, not a later independent
    // address. Recheck both the same conversation and any same-name candidate.
    const remark = op.requiredRemark
    const addressed = remark && (!remark.confirmed || remark.confirmed === item.conversationId || target.name === remark.name)
    if (addressed && (!target.name_is_remark || target.name !== remark.name)) {
      throw new WechatDenied('未发送。收件人备注无法核实。请用一句话直接问清收件人，等本人的下一条消息，不要重试。')
    }
    const mention = op.mention ? await resolveMention(op, target, op.mention, options.mentions) : []
    if (!target.name || target.conversation_type === 'system') throw new Error()
    if (item.quoteMessageId && !options.quoteChecked) await oneMessage(op, item.conversationId, item.quoteMessageId)
    if (options.verify) await options.verify()
    const queue = await outbox(op)
    op.check()
    check?.()
    const idempotencyKey = op.requestId
    let lookup: string | undefined
    let dispatched = false
    let accepted = false
    let restricted = false
    const outcome = await queue.deliver({ ...item, idempotencyKey }, async queued => {
      op.check()
      check?.()
      if (dispatched || queued.conversationId !== item.conversationId || queued.kind !== item.kind ||
          queued.quoteMessageId !== item.quoteMessageId || queued.mediaPath !== item.mediaPath ||
          queued.fileName !== item.fileName || (item.kind === 'text' && queued.content !== item.content)) throw new Error()
      const data = item.kind === 'text' ? ['--text=' + queued.content] : ['--' + item.kind, queued.mediaPath!]
      if (queued.quoteMessageId) data.push('--quote-message-id', queued.quoteMessageId)
      const requestId = id(queued.requestId)
      const args = makeArgs ? makeArgs(requestId)
        : ['messages', 'send', queued.conversationId, ...data, ...mention, '--idempotency-key', requestId]
      const sticker = args[0] === 'stickers' && args[1] === 'send' && args[2] === '--to'
      const message = args[0] === 'messages' && (args[1] === 'send' || args[1] === 'forward')
      if ((!message && !sticker) || args[sticker ? 3 : 2] !== queued.conversationId ||
          args[args.indexOf('--idempotency-key') + 1] !== requestId) throw new Error()
      dispatched = true
      const result = await op.run(args, () => {
        check?.()
        if (args[0] === 'messages' && args[1] === 'send') {
          op.recordSendKey(idempotencyKey, requestId)
          lookup = idempotencyKey
        }
      })
      restricted = mention.length > 0 && result.state === mentionPermissionDenied
      if (result.clientWaitExpired || result.clientInterrupted || result.cancelRequested || result.partial ||
          result.success === false || result.ok === false ||
          (result.threadId !== undefined && result.threadId !== item.conversationId) ||
          (result.destination !== undefined && result.destination !== item.conversationId)) throw new Error()
      const received = confirmed ? confirmed(result) : result.state === 'accepted' && hasReceipt(result.serverId)
      if (!received) throw new Error()
      accepted = true
    }).catch(() => 'unknown' as const)
    const status = outcome === 'sent' && accepted ? 'sent' : dispatched || outcome === 'sent' ? 'unknown' : outcome
    if (remark && status === 'sent') remark.confirmed ??= item.conversationId
    return { status, message: restricted ? restrictedMention : results[status], retryable: false, idempotency_key: lookup }
  }

  async function text(op: Operation, conversation: string | undefined, input: string,
    options: MentionOptions & { reply_to_message_id?: string }) {
    const quote = options.reply_to_message_id
    const content = body(input, 'text')
    if (content instanceof SendCorrection) return content
    if (quote !== undefined && !validMessageId(quote)) return new SendCorrection('reply_to_message_id 需使用同一会话中的消息 ID。')
    const quoteChecked = conversation === undefined
    if (conversation === undefined) {
      if (!quote) return new SendCorrection('请指定会话或要回复的消息。')
      conversation = (await oneMessage(op, undefined, quote)).conversation_id
    }
    const mentions = options.mentions && [...new Set(options.mentions.map(value => value.trim()))]
    let target
    if (op.mention !== undefined && op.otherRecipients && validId(conversation)) {
      target = await chatInfo(op, conversation, 'send')
      if (target.name && op.otherRecipients.has(target.name.normalize())) op = { ...op, mention: undefined }
    }
    const correction = checkMention(op, content, { ...options, mentions })
    if (correction) return correction
    return sendTargetCorrection(conversation) ?? deliver(op, {
      conversationId: conversation, kind: 'text', content, quoteMessageId: quote,
    }, { mentions, quoteChecked, target })
  }

  // Outbox accepts one operation at a time. Validate both before the first
  // dispatch, then enqueue the caption only after a verified media receipt.
  async function withCaption(op: Operation, conversationId: string, caption: string | undefined,
    first: () => ReturnType<typeof deliver>) {
    if (!caption?.trim()) return first()
    const content = body(caption, 'caption')
    if (content instanceof SendCorrection) return content
    const media = await first()
    if (media.status !== 'sent') return {
      ...media, media_status: media.status, caption_status: 'skipped', message: media.message + '附言未发送。',
    }
    const follow = await deliver({ ...op, requestId: 'cap:' + op.requestId },
      { conversationId, kind: 'text', content }).catch(() => ({ status: 'unknown' as const, idempotency_key: undefined }))
    const statuses = { media_status: media.status, caption_status: follow.status,
      idempotency_key: media.idempotency_key, caption_idempotency_key: follow.idempotency_key }
    if (follow.status === 'sent') return { ...media, ...statuses }
    return {
      ...statuses, status: 'unknown', retryable: false,
      message: '微信已受理媒体，附言' + (follow.status === 'unknown' ? '结果未确认' : '未发送') + '。请本人核实，不要重发。',
    }
  }

  function media(op: Operation, conversationId: string, kind: MediaKind, file: Snapshot, caption?: string) {
    return withCaption(op, conversationId, caption, () => deliver(op, {
      conversationId, kind, mediaPath: file.mediaPath, fileName: file.fileName,
    }, { check: file.check, confirmed: mediaAccepted }))
  }

  function native(op: Operation, conversationId: string, summary: string, makeArgs: NativeArgs, check?: () => void,
    accepted?: Accepted, verify?: () => Promise<void>) {
    return deliver(op, { conversationId, kind: 'text', content: summary }, { check, makeArgs, confirmed: accepted, verify })
  }

  return { text, media, native, withCaption }
}
