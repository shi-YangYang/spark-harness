import { z } from 'zod'
import { sensitive } from '../public-files.ts'
import { WechatDenied, type Operation } from './access.ts'
import { noFileReceipt, WechatWriteOutcome } from './commands.ts'
import { action, domain, flag, id, keys, one, option, text } from './domain-actions.ts'
import { saveDownload, withUploads } from './transfers.ts'

// The CLI parses favorite and tag IDs as u32. Message and data IDs are opaque.
const numberId = z.union([z.uint32(), z.string().regex(/^\d{1,10}$/).transform(Number).pipe(z.uint32())]).transform(String)
const favorite = { id: numberId.optional(), favoriteId: numberId.optional() }
const tag = { id: numberId.optional(), tagId: numberId.optional() }
const opaque = id.max(200)
const wait = z.int().min(0).max(300)
const tagName = text.refine(name => Array.from(name).length <= 28)
const tagList = z.array(tagName).max(20).optional()
const paths = z.array(text).max(20).optional()
const messageIds = z.array(opaque).min(1).max(20).optional()
const note = z.string().trim().refine(value =>
  value.isWellFormed() && !value.includes('\0') && !sensitive.test(value) && Array.from(value).length <= 20_000)

function favoriteId(p: { id?: string; favoriteId?: string }) {
  return one('收藏 ID', p.id, p.favoriteId)
}

const download = action('query', {
  ...favorite, ids: z.union([numberId.transform(n => [n]), z.array(numberId).min(1).max(100)]).optional(),
  format: z.enum(['zip', 'dir']).default('zip'), standard: flag, cachedOnly: flag, dryRun: flag, wait: wait.default(60),
}, async (p, op, kit) => {
  const ids = one('收藏 ID 或列表', p.ids, p.id && [p.id], p.favoriteId && [p.favoriteId])
  const args = ['favorites', 'download', ...new Set(ids), '--format', p.format]
  if (p.standard) args.push('--standard')
  if (p.cachedOnly) args.push('--cached-only')
  if (p.dryRun) return { ...await op.run([...args, '--dry-run']), dry_run: true }
  return saveDownload(kit, op, async output => {
    const result = await op.run([...args, '--output', output, '--wait', String(p.wait)])
    if (noFileReceipt in result) return result
    if (result.state === 'preparing' && result.clientWaitExpired === true) return { ...result, retryable: false }
    if (!['ready', 'partial'].includes(String(result.state)) || result.output !== output) throw new Error()
    return result
  }, { extension: 'zip', directory: p.format === 'dir', optional: true })
})

const media = action('query', {
  ...favorite, item: opaque.optional(), dataId: opaque.optional(), cachedOnly: flag,
  quality: z.enum(['best', 'thumbnail', 'original']).optional(),
}, (p, op, kit) => {
  const item = p.item === undefined ? p.dataId : one('附件 ID', p.item, p.dataId)
  const args = ['favorites', 'media', favoriteId(p), ...option('--item', item), ...option('--quality', p.quality)]
  if (p.cachedOnly) args.push('--cached-only')
  return saveDownload(kit, op, async output => {
    const result = await op.run([...args, '--output', output])
    if (!(noFileReceipt in result) && (result.state !== 'available' || result.output !== output)) throw new Error()
    return result
  })
})

async function change(op: Operation, args: string[], expected?: string) {
  const { id, outcome, conflictCopyId, profileError } = await op.run(['favorites', ...args])
  if (expected !== undefined && String(id) !== expected) throw new WechatWriteOutcome()
  if (outcome === 'conflict_copy' && args[0] === 'set' && typeof conflictCopyId === 'number') {
    return { id, outcome, conflictCopyId, message: '原笔记已变动，微信已另存一份，未覆盖原笔记。', retryable: false }
  }
  if (outcome !== 'applied') throw new WechatWriteOutcome()
  return { id, outcome, ...(profileError ? { profile_sync_pending: true } : {}) }
}

function noteAction(edit: boolean) {
  return action('write', {
    ...keys, ...favorite, note: note.optional(), text: note.optional(), images: paths, videos: paths, files: paths,
    fromMessages: messageIds, messageIds, keep: z.array(opaque).max(100).optional(), wait: wait.optional(),
  }, (p, op, kit) => {
    if (!edit && (p.id !== undefined || p.favoriteId !== undefined || p.keep !== undefined)) {
      throw new WechatDenied('新增笔记不能指定收藏 ID 或 keep。')
    }
    const target = edit ? favoriteId(p) : undefined
    const body = p.note === undefined ? p.text : one('笔记正文', p.note, p.text)
    const messages = new Set(p.fromMessages === undefined ? p.messageIds : one('消息列表', p.fromMessages, p.messageIds))
    const keep = new Set(p.keep)
    const inputs = [
      ...Array.from(new Set(p.images), path => ({ kind: 'image' as const, path })),
      ...Array.from(new Set(p.videos), path => ({ kind: 'video' as const, path })),
      ...Array.from(new Set(p.files), path => ({ kind: 'file' as const, path })),
    ]
    if (inputs.length + messages.size > 50) throw new WechatDenied('每条收藏笔记最多 50 项媒体。')
    if (!inputs.length && !messages.size && !keep.size && (edit ? body === undefined : !body)) {
      throw new WechatDenied('请提供笔记正文、附件、来源消息或要保留的附件。')
    }
    // Native add/set have no --wait or --idempotency-key. The shared owner
    // boundary deduplicates this call, including an explicit bridge key.
    return withUploads(kit, op, inputs, (files, guarded) => {
      const args = target ? ['set', target] : ['add']
      if (body !== undefined && (edit || body)) args.push('--note=' + body)
      files.forEach((file, index) => args.push('--' + inputs[index].kind, file.mediaPath))
      for (const message of messages) args.push('--from-message', message)
      for (const dataId of keep) args.push('--keep', dataId)
      return change(guarded, args, target)
    })
  })
}

const remove = action('write', {
  ...keys, id: numberId.optional(), ids: z.array(numberId).min(1).max(20).optional(),
}, async (p, op) => {
  const ids = [...new Set(one('收藏 ID 或列表', p.ids, p.id && [p.id]))]
  if (ids.length === 1) return change(op, ['remove', ids[0]], ids[0])
  const { items } = await op.run(['favorites', 'remove', ...ids])
  if (!Array.isArray(items) || !items.length || items.length > ids.length) throw new WechatWriteOutcome()
  const rows = items.map((entry, index) => {
    if (String(entry?.id) !== ids[index] || entry.outcome !== 'applied' &&
        !(index === items.length - 1 && ['refused', 'unconfirmed'].includes(entry.outcome))) throw new WechatWriteOutcome()
    return { id: entry.id, outcome: entry.outcome }
  })
  const stop = rows.at(-1)!.outcome
  if (stop === 'applied' && rows.length !== ids.length) throw new WechatWriteOutcome()
  if (stop === 'applied') return { items: rows }
  return { items: rows, status: rows.length > 1 ? 'partial' : stop === 'refused' ? 'refused' : 'unknown',
    not_attempted: ids.slice(rows.length), retryable: false, message: '微信已停止移除，请核对逐项结果，不要重试。' }
})

export const favorites = domain({
  list: action('query', {
    limit: z.int().min(1).max(200).default(50), type: z.string().regex(/^[a-z_]{1,32}$/).optional(),
    tag: text.max(64).optional(), cursor: text.max(256).optional(),
  }, p => ['favorites', 'list', '--limit', String(p.limit), ...option('--type', p.type),
    ...option('--tag', p.tag), ...option('--cursor', p.cursor)]),
  get: action('query', { id: numberId }, p => ['favorites', 'get', p.id]),
  tags: action('query', {}, () => ['favorites', 'tags', 'list']),
  article: action('query', { id: numberId }, p => ['favorites', 'article', p.id]),
  media, download,
  'add-text': action('write', { ...keys, text: note.min(1).refine(v => Array.from(v).length <= 4000) },
    (p, op) => change(op, ['add', '--text=' + p.text])),
  'add-message': action('write', { ...keys, id: opaque.optional(), messageId: opaque.optional() },
    (p, op) => change(op, ['add', one('消息 ID', p.messageId, p.id)])),
  'add-note': noteAction(false),
  'edit-note': noteAction(true),
  remove,
  star: action('write', { ...keys, id: numberId, starred: z.boolean() }, async (p, op) => {
    const { id, starred } = await op.run(['favorites', 'set', p.id, '--starred=' + p.starred])
    if (String(id) !== p.id || starred !== p.starred) throw new WechatWriteOutcome()
    return { id, starred }
  }),
  'set-tags': action('write', { ...keys, id: numberId, addTags: tagList, removeTags: tagList }, async (p, op) => {
    const edits = [
      ...Array.from(new Set(p.addTags), tag => '--add-tag=' + tag),
      ...Array.from(new Set(p.removeTags), tag => '--remove-tag=' + tag),
    ]
    if (!edits.length) throw new WechatDenied('请填写 addTags 或 removeTags。')
    const { id, tags } = await op.run(['favorites', 'set', p.id, ...edits])
    if (String(id) !== p.id || !Array.isArray(tags) || tags.length !== edits.length ||
        tags.some(tag => tag?.outcome !== 'applied')) throw new WechatWriteOutcome()
    return { id, tags }
  }),
  'tags-rename': action('write', { ...keys, ...tag, name: tagName }, (p, op) => {
    const target = one('标签 ID', p.tagId, p.id)
    return change(op, ['tags', 'rename', target, p.name], target)
  }),
  'tags-remove': action('write', { ...keys, ...tag }, (p, op) => {
    const target = one('标签 ID', p.tagId, p.id)
    return change(op, ['tags', 'remove', target], target)
  }),
})
