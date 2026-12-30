import { createHash } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sensitive } from '../public-files.ts'
import { SendCorrection, WechatDenied, type Operation } from './access.ts'
import type { MediaKind, Snapshot } from './attachments.ts'
import type { WechatSession } from './login.ts'
import type { MentionOptions } from './mention.ts'
import { mentionPermissionDenied } from './native.ts'
import { chatInfo, fitsMessage, id, messageTextLimit, oneMessage, resolveMention, sendTargetCorrection, validId } from './queries.ts'

type Item = {
  conversationId: string; kind: MediaKind | 'text'; content?: string; quoteMessageId?: string
  mediaPath?: string; fileName?: string
}
type Outcome = 'sent' | 'deferred' | 'blocked' | 'unknown'
type Outbox = {
  deliver(item: Item & { idempotencyKey: string }, send: (queued: Item & { requestId: string }) => Promise<void>): Promise<Outcome>
  close(): void
}
type Bridge = { createOutbox(directory: string): Outbox }

const followUp = '追问状态或说“没发出去再发”时也只说明结果未确认，不查聊天、不重发。'
export const unconfirmedSend = '发送结果未确认，不能判定成功或失败，请本人在微信核实，不要重试。' + followUp
const restrictedMention = '微信返回权限限制。发送结果未确认，不能判定成功或失败，请本人在微信核实群提醒权限及发送结果，不要重试或改发普通消息。' + followUp

const results = {
  sent: '微信已受理。收件方状态未知，不推断是否送达、已读或回复。除非用户明确要求，不要读取聊天记录核实。仅代发时，最终只回答「微信已受理。」',
  deferred: '当前时段暂不能发送。消息未发出，也不会自动补发。',
  blocked: '未发送。不要自动重试。',
  unknown: unconfirmedSend,
}

function checkMention(op: Operation, text: string, { mention_name, mention_all }: MentionOptions) {
  const requested = op.mention
  if (requested === undefined && mention_name === undefined && !mention_all) return
  if (!requested || (mention_all && requested.member !== undefined) ||
      (mention_name !== undefined && mention_name.trim().normalize() !== requested.member)) {
    throw new WechatDenied('未发送。提醒对象必须与本人本轮的明确指令一致。请询问群名及要 @ 的成员或全体，不要重试或改发普通文字。')
  }
  if (!mention_all && mention_name === undefined) {
    return new SendCorrection(requested.member ? '请用 mention_name 填写本人指定的群内全名。' : '请使用 mention_all=true。')
  }
  if (/^[@＠]/u.test(text)) return new SendCorrection('text 仅填写正文，去掉开头重复的 @ 提醒。')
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

  async function deliver(op: Operation, item: Item, check?: () => void) {
    if (item.kind !== 'text' && op.mention !== undefined) throw new WechatDenied('未发送。群提醒只支持文字消息。')
    const target = await chatInfo(op, item.conversationId)
    if (op.requiredRemark !== undefined && (!target.name_is_remark || target.name !== op.requiredRemark)) {
      throw new WechatDenied('未发送。收件人备注无法核实。请用一句话直接问清收件人，等本人的下一条消息，不要重试。')
    }
    const mention = op.mention ? await resolveMention(op, target, op.mention) : []
    if (!target.name || target.conversation_type === 'system') throw new Error()
    if (item.quoteMessageId) await oneMessage(op, item.conversationId, item.quoteMessageId)
    const queue = await outbox(op)
    op.check()
    check?.()
    // A model can reuse a tool call ID across turns. Only the admitted owner input authorizes a delivery.
    const idempotencyKey = createHash('sha256').update(JSON.stringify([op.agent.id, op.ownerMessageId])).digest('hex')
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
      const args = ['messages', 'send', queued.conversationId, ...data, ...mention, '--idempotency-key', id(queued.requestId)]
      dispatched = true
      const result = await op.run(args, check)
      restricted = mention.length > 0 && result.state === mentionPermissionDenied
      if (result.state !== 'accepted' || typeof result.serverId !== 'string' || !result.serverId.trim()) throw new Error()
      accepted = true
    }).catch(() => 'unknown' as const)
    const status = outcome === 'sent' && accepted ? 'sent' : dispatched || outcome === 'sent' ? 'unknown' : outcome
    return { status, message: restricted ? restrictedMention : results[status], retryable: false }
  }

  async function text(op: Operation, conversation: string, input: string, options: MentionOptions & { reply_to_message_id?: string }) {
    const quote = options.reply_to_message_id
    const content = input.replace(/\r\n/g, '\n').trim()
    if (/[^\P{Cc}\t\n]|[\u202a-\u202e\u2066-\u2069]/u.test(content) || sensitive.test(content)) {
      throw new WechatDenied('未发送。正文不符合安全要求，请勿重试。')
    }
    const correction = checkMention(op, content, options) ?? sendTargetCorrection(conversation)
    if (correction) return correction
    if (!content || !content.isWellFormed() || !fitsMessage(content)) {
      return new SendCorrection(`text 需为非空的有效正文，最多 ${messageTextLimit} 字，不要自行删改本人指定的内容。`)
    }
    if (quote !== undefined && !validId(quote)) return new SendCorrection('reply_to_message_id 需使用同一会话中的消息 ID。')
    return deliver(op, { conversationId: conversation, kind: 'text', content, quoteMessageId: quote })
  }

  function media(op: Operation, conversation: string, kind: MediaKind, file: Snapshot) {
    return deliver(op, { conversationId: conversation, kind, mediaPath: file.mediaPath, fileName: file.fileName }, file.check)
  }

  return { text, media }
}
