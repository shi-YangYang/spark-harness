import { createHash } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sensitive } from '../public-files.ts'
import { SendCorrection, WechatDenied, type Operation } from './access.ts'
import type { MediaKind, Snapshot } from './attachments.ts'
import type { WechatSession } from './login.ts'
import { chatInfo, fitsMessage, id, messageTextLimit, oneMessage, sendTargetCorrection, validId } from './queries.ts'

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

export const unconfirmedSend = '发送结果未确认，不能判定成功或失败，请本人在微信核实，不要重试。' +
  '追问状态或说“没发出去再发”时也只说明结果未确认，不查聊天、不重发。'

const results = {
  sent: '微信已受理。收件方状态未知，不推断是否送达、已读或回复。除非用户明确要求，不要读取聊天记录核实。仅代发时，最终只回答「微信已受理。」',
  deferred: '当前时段暂不能发送。消息未发出，也不会自动补发。',
  blocked: '未发送。不要自动重试。',
  unknown: unconfirmedSend,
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
    const target = await chatInfo(op, item.conversationId)
    if (op.requiredRemark !== undefined && (!target.name_is_remark || target.name !== op.requiredRemark)) {
      throw new WechatDenied('未发送。收件人备注无法核实。请用一句话直接问清收件人，等本人的下一条消息，不要重试。')
    }
    if (!target.name || target.conversation_type === 'system') throw new Error()
    if (item.quoteMessageId) await oneMessage(op, item.conversationId, item.quoteMessageId)
    const queue = await outbox(op)
    op.check()
    check?.()
    // A model can reuse a tool call ID across turns. Only the admitted owner input authorizes a delivery.
    const idempotencyKey = createHash('sha256').update(JSON.stringify([op.agent.id, op.ownerMessageId])).digest('hex')
    let dispatched = false
    let accepted = false
    const outcome = await queue.deliver({ ...item, idempotencyKey }, async queued => {
      op.check()
      check?.()
      if (dispatched || queued.conversationId !== item.conversationId || queued.kind !== item.kind ||
          queued.quoteMessageId !== item.quoteMessageId || queued.mediaPath !== item.mediaPath ||
          queued.fileName !== item.fileName || (item.kind === 'text' && queued.content !== item.content)) throw new Error()
      const data = item.kind === 'text' ? ['--text=' + queued.content] : ['--' + item.kind, queued.mediaPath!]
      if (queued.quoteMessageId) data.push('--quote-message-id', queued.quoteMessageId)
      const args = ['messages', 'send', queued.conversationId, ...data, '--idempotency-key', id(queued.requestId)]
      dispatched = true
      const result = await op.run(args, check)
      if (result.state !== 'accepted' || typeof result.serverId !== 'string' || !result.serverId.trim()) throw new Error()
      accepted = true
    }).catch(() => 'unknown' as const)
    const status = outcome === 'sent' && accepted ? 'sent' : dispatched || outcome === 'sent' ? 'unknown' : outcome
    return { status, message: results[status], retryable: false }
  }

  async function text(op: Operation, conversation: string, input: string, quote?: string) {
    const content = input.replace(/\r\n/g, '\n').trim()
    if (/[^\P{Cc}\t\n]|[\u202a-\u202e\u2066-\u2069]/u.test(content) || sensitive.test(content)) {
      throw new WechatDenied('未发送。正文不符合安全要求，请勿重试。')
    }
    const correction = sendTargetCorrection(conversation)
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
