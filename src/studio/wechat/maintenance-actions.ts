import { z } from 'zod'
import { WechatDenied } from './access.ts'
import { action, domain, flag, id, keys, one, option } from './domain-actions.ts'
import { downloadActions, miniprogram } from './maintenance-downloads.ts'

const identifier = id.max(200).optional()
const message = { id: identifier, messageId: identifier }
const send = { id: identifier, sendId: identifier }
const operation = { id: identifier, operationId: identifier }
const time = z.iso.datetime({ offset: true }).max(64).optional()

function messageId(p: z.output<z.ZodObject<typeof message>>) {
  return one('消息 ID', p.id, p.messageId)
}

function payment(kind: 'open' | 'accept' | 'refuse') {
  return action('write', { ...message, ...keys }, async (p, op) => {
    const target = messageId(p)
    const result = await op.run(['messages', kind === 'open' ? 'red-packet' : 'transfer', kind, target])
    // "sent" only means WeChat received a request. Only a matching outcome
    // can distinguish a new payment from one that was already settled.
    const { outcome, sent, transferStatus, redPacketStatus, refusal, detail } = result
    if (result.messageId !== target || typeof sent !== 'boolean' ||
        !(outcome === 'done' && sent || outcome === 'settled' || outcome === 'refused')) {
      return { status: 'unknown', outcome: 'unknown', retryable: false, message: '结果未确认，请本人在微信核对，不要重试。' }
    }
    return { messageId: target, outcome, sent, transferStatus, redPacketStatus, refusal, detail, retryable: false }
  })
}

function jobs(prefix: string[]) {
  const job = { id: identifier, jobId: identifier }
  return {
    get: action('query', job, p => [...prefix, 'get', one('媒体任务 ID', p.id, p.jobId)]),
    cancel: action('write', { ...job, ...keys }, p => [...prefix, 'cancel', one('媒体任务 ID', p.id, p.jobId)]),
    retry: action('write', { ...job, ...keys, reuseCompletedUpload: flag }, p =>
      [...prefix, 'retry', one('媒体任务 ID', p.id, p.jobId), ...(p.reuseCompletedUpload ? ['--reuse-completed-upload'] : [])]),
  }
}

const voice = jobs(['messages', 'voice'])
const messages = domain({
  transcribe: action('query', message, p => ['messages', 'transcribe', messageId(p)]),
  translate: action('write', { ...message, ...keys, clear: flag, to: z.string().regex(/^[A-Za-z][A-Za-z_-]{1,23}$/).optional() },
    p => {
      if (Boolean(p.clear) === Boolean(p.to)) throw new WechatDenied('翻译请填 to，清除翻译只填 clear=true。')
      return ['messages', 'translate', messageId(p), p.clear ? '--clear' : '--to=' + p.to]
    }),
  article: action('query', message, p => ['messages', 'article', messageId(p)]),
  reminders: action('query', {}, () => ['messages', 'reminders', 'list']),
  'reminder-add': action('write', { ...message, ...keys, at: time, time }, p =>
    ['messages', 'reminders', 'add', messageId(p), '--at', one('提醒时间', p.at, p.time)]),
  'reminder-remove': action('write', { id: identifier, reminderId: identifier, ...keys }, p =>
    ['messages', 'reminders', 'remove', one('提醒 ID', p.id, p.reminderId)]),
  ...downloadActions,
  sync: action('query', {}, () => ['messages', 'sync']),
  'sends-get': action('query', send, p => ['messages', 'sends', 'get', one('发送 ID', p.id, p.sendId)]),
  'send-status': action('query', send, p => ['messages', 'send-status', one('发送 ID', p.id, p.sendId)]),
  'sends-lookup': action('query', { idempotencyKey: identifier, key: identifier }, (p, op) =>
    ['messages', 'sends', 'lookup', '--idempotency-key', op.lookupSendKey(one('原发送幂等键', p.idempotencyKey, p.key))]),
  'sends-cancel': action('write', { ...send, ...keys }, p =>
    ['messages', 'sends', 'cancel', one('发送 ID', p.id, p.sendId)]),
  'voice-get': voice.get,
  'voice-cancel': voice.cancel,
  'voice-retry': voice.retry,
  'red-packet-show': action('query', {
    ...message, detail: flag, offset: z.int().min(0).max(1_000_000).optional(),
    beforeTimestamp: identifier, limit: z.int().min(1).max(50).optional(),
  }, p => {
    if (p.offset !== undefined && !p.beforeTimestamp) throw new WechatDenied('翻页时 offset 需要配合上一页的 beforeTimestamp。')
    return ['messages', 'red-packet', 'show', messageId(p), ...(p.detail ? ['--detail'] : []),
      ...option('--offset', p.offset), ...option('--before-timestamp', p.beforeTimestamp), ...option('--limit', p.limit)]
  }),
  'red-packet-open': payment('open'),
  'transfer-accept': payment('accept'),
  'transfer-refuse': payment('refuse'),
})

const mediaJobs = domain({
  ...jobs(['media-jobs']),
  'repair-writeback': action('write', {
    ...keys, limit: z.int().min(1).max(100).optional(), detach: flag, wait: z.int().min(0).max(300).default(30),
  }, p => ['media-jobs', 'repair-writeback', ...option('--limit', p.limit), ...(p.detach ? ['--detach'] : ['--wait', String(p.wait)])]),
})

export const maintenanceDomains = {
  messages,
  transfers: domain({
    list: action('query', { direction: z.enum(['sent', 'received']).optional() }, p =>
      ['transfers', 'list', ...option('--direction', p.direction)]),
  }),
  miniprogram,
  'media-jobs': mediaJobs,
  'account-operations': domain({
    get: action('query', operation, p => ['account-operations', 'get', one('账号操作 ID', p.id, p.operationId)]),
    cancel: action('write', { ...operation, ...keys }, p =>
      ['account-operations', 'cancel', one('账号操作 ID', p.id, p.operationId)]),
  }),
}
