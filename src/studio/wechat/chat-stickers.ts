import { extname, join } from 'node:path'
import { z } from 'zod'
import { type Operation, WechatDenied } from './access.ts'
import { downloadExtension, temporary } from './attachments.ts'
import { action, domain, flag, id, keys, mutation, one, option, text } from './domain-actions.ts'
import type { WechatKit } from './kit.ts'
import { stickerFormatRequired } from './native.ts'
import { saveDownload, withUploads, type StickerExtension } from './transfers.ts'

const identifier = id.max(200).refine(value => value !== '.' && value !== '..')
const optionalId = identifier.optional()
const pack = { id: optionalId, packId: optionalId }
const job = { ...keys, wait: z.int().min(0).max(300).optional(), detach: flag }
const download = { ...job, resume: flag }
const path = text.max(4096).optional()
const media = {
  ...job, path, file: path, filePath: path, fit: flag,
  maxEdge: z.int().min(16).max(1024).optional(), fps: z.int().min(1).max(30).optional(),
}

function packId(p: z.output<z.ZodObject<typeof pack>>) {
  return one('表情包 ID', p.id, p.packId)
}

function jobArgs(op: Operation, p: z.output<z.ZodObject<typeof job>>, wait = 30) {
  if (!p.detach) return mutation(op, p, p.wait ?? wait)
  if (p.wait !== undefined) throw new WechatDenied('detach=true 时不要指定 wait。')
  return ['--idempotency-key', p.idempotencyKey ?? p.idempotency_key ?? op.requestId, '--detach']
}

function upload(kit: WechatKit, op: Operation, command: 'prepare' | 'add', p: z.output<z.ZodObject<typeof media>>,
  trim: string[] = []) {
  const file = one('工作区文件', p.path, p.file, p.filePath)
  const extension = extname(file).toLowerCase()
  const kind = extension === '.mp4' || extension === '.mov' ? 'video' : 'image'
  const options = [...(p.fit ? ['--fit'] : []), ...option('--max-edge', p.maxEdge), ...option('--fps', p.fps),
    ...trim, ...jobArgs(op, p)]
  return withUploads(kit, op, [{ kind, path: file }], ([snapshot], guarded) =>
    guarded.run(['stickers', command, snapshot.mediaPath, ...options]))
}

const asset = z.object({ state: z.string().optional(), contentType: z.string().nullish(), filename: z.string().nullish() })
const metadata = z.object({
  id: identifier.optional(), contentType: z.string().nullish(),
  original: asset.extend({ preview: asset.nullish() }).nullish(),
})

const pendingDownload = z.object({
  id: identifier.regex(/^job_[a-z0-9_-]+$/i), state: z.enum(['queued', 'running']),
  clientWaitExpired: z.boolean().optional(), completedBytes: z.int().nonnegative().optional(),
  totalBytes: z.int().nonnegative().nullish(),
})

function originalExtension(ext: string): StickerExtension {
  if (ext === 'jpg' || ext === 'png' || ext === 'gif' || ext === 'webp' || ext === 'wxgf') return ext
  throw new WechatDenied('微信未提供可识别的表情原件格式。')
}

async function stickerExtension(op: Operation, sticker: string, preview: boolean): Promise<StickerExtension | undefined> {
  const shown = metadata.parse(await op.run(['stickers', 'show', sticker]))
  if (shown.id && shown.id.toLowerCase() !== sticker.toLowerCase()) throw new Error()
  const source = preview ? shown.original?.preview : shown.original
  const type = source?.contentType || (!preview && shown.contentType)
  const name = extname(source?.filename ?? '').slice(1).toLowerCase()
  const ext = type ? downloadExtension(type.split(';', 1)[0].trim().toLowerCase()) : name === 'jpeg' ? 'jpg' : name
  if (preview) return ext === 'jpg' ? 'jpg' : 'png'
  if (source?.state === 'pending' || (!type && !name)) return
  return originalExtension(ext)
}

function checkedId(value: string) {
  if (!identifier.safeParse(value).success) throw new WechatDenied('请使用微信返回的表情或预处理 ID。')
  return value
}

export async function previewSticker(kit: WechatKit, op: Operation,
  input: { sticker_id: string } | { prepared_id: string; contact_sheet?: boolean }) {
  const saved = 'sticker_id' in input
  const source = saved ? [checkedId(input.sticker_id)]
    : ['--prepared', checkedId(input.prepared_id), ...(input.contact_sheet ? ['--contact-sheet'] : [])]
  const targetExtension = saved ? await stickerExtension(op, input.sticker_id, true) : 'png'
  return saveDownload(kit, op, target => op.run(['stickers', 'preview', ...source, '--output', target]),
    { targetExtension, optional: !saved })
}

async function downloadSticker(kit: WechatKit, op: Operation, targetId: string, directory: boolean,
  p: z.output<z.ZodObject<typeof download>>) {
  const options = [...(p.resume ? ['--resume'] : []), ...jobArgs(op, p, 60)]
  const command = directory ? ['stickers', 'packs', 'download'] : ['stickers', 'download']
  const request = (target: string) => op.run([...command, targetId, '--output', target, ...options])
  let targetExtension = directory ? undefined : await stickerExtension(op, targetId, false)
  if (!directory && !targetExtension) {
    // wx acquires an uncached original before checking the filename. Only its
    // exact format response permits exporting the same job with the same key.
    const acquired = await temporary(op, dir => request(join(dir, 'download')))
    if (acquired.state !== stickerFormatRequired) return { sticker_id: targetId, ...pendingDownload.parse(acquired) }
    targetExtension = originalExtension(downloadExtension(acquired.contentType))
  }
  const saved = await saveDownload(kit, op, async target => {
    const result = await request(target)
    if (result.state === 'queued' || result.state === 'running') return pendingDownload.parse(result)
    if (!directory && (result.state !== 'available' || result.output !== target ||
        result.contentType !== undefined && downloadExtension(result.contentType) !== targetExtension)) throw new Error()
    if (directory && result.packId !== undefined && result.packId !== targetId) throw new Error()
    if (directory && Array.isArray(result.items) && result.items.some(item => item.outcome !== 'available')) {
      // The native export can produce index.json even if one or more GIFs failed.
      return { ...result, state: 'partial' }
    }
    return result
  }, { directory, targetExtension, optional: true })
  return { ...(directory ? { pack_id: targetId } : { sticker_id: targetId }), ...saved }
}

export const stickers = domain({
  list: action('query', {}, () => ['stickers', 'list']),
  show: action('query', { id: identifier }, p => ['stickers', 'show', p.id]),
  prepare: action('write', {
    ...media, start: z.number().min(0).max(0xffffffff / 1000).optional(), duration: z.number().positive().max(10).optional(),
  }, (p, op, kit) => {
    if ((p.start === undefined) !== (p.duration === undefined)) throw new WechatDenied('截取视频请同时填 start 和 duration。')
    return upload(kit, op, 'prepare', p, [...option('--start', p.start), ...option('--duration', p.duration)])
  }),
  add: action('write', {
    ...media, prepared: optionalId, message: optionalId, messageId: optionalId, asset: optionalId, assetId: optionalId,
  }, (p, op, kit) => {
    const file = p.path ?? p.file ?? p.filePath
    const message = p.message ?? p.messageId
    const asset = p.asset ?? p.assetId
    if (Boolean(message) !== Boolean(asset)) throw new WechatDenied('保存消息中的表情须同时填写 message_id 与 asset_id。')
    one('来源：工作区文件、预处理 ID 或消息与附件 ID', file, p.prepared, message)
    if (file) return upload(kit, op, 'add', p)
    if (p.fit || p.fps || p.maxEdge) throw new WechatDenied('只有工作区文件能使用 fit、max_edge 或 fps。')
    const source = p.prepared ? ['--prepared', p.prepared] :
      ['--message', one('消息 ID', p.message, p.messageId), '--asset', one('附件 ID', p.asset, p.assetId)]
    return ['stickers', 'add', ...source, ...jobArgs(op, p)]
  }),
  remove: action('write', { id: identifier, ...job }, (p, op) => ['stickers', 'remove', p.id, ...jobArgs(op, p)]),
  move: action('write', { ...job, id: identifier, first: flag, last: flag, after: optionalId }, (p, op) =>
    ['stickers', 'move', p.id, ...one('移动位置：after、first 或 last', p.after ? ['--after', p.after] : undefined,
      p.first ? ['--first'] : undefined, p.last ? ['--last'] : undefined), ...jobArgs(op, p)]),
  sync: action('write', { ...job, scope: z.enum(['saved', 'added', 'all']).default('all') }, (p, op) =>
    ['stickers', 'sync', '--scope', p.scope, ...jobArgs(op, p)]),
  download: action('query', { ...download, id: optionalId, stickerId: optionalId }, (p, op, kit) =>
    downloadSticker(kit, op, one('表情 ID', p.id, p.stickerId), false, p)),
  'packs-list': action('query', {}, () => ['stickers', 'packs', 'list']),
  'packs-browse': action('query', { cursor: text.max(512).optional() }, p =>
    ['stickers', 'packs', 'browse', ...option('--cursor', p.cursor)]),
  'packs-show': action('query', pack, p => ['stickers', 'packs', 'show', packId(p)]),
  'packs-items': action('query', { ...pack, language: text.regex(/^[A-Za-z0-9_-]{2,16}$/).optional() }, p =>
    ['stickers', 'packs', 'items', packId(p), ...option('--language', p.language)]),
  'packs-add': action('write', { ...pack, ...job }, (p, op) => ['stickers', 'packs', 'add', packId(p), ...jobArgs(op, p)]),
  'packs-remove': action('write', { ...pack, ...job }, (p, op) => ['stickers', 'packs', 'remove', packId(p), ...jobArgs(op, p)]),
  'packs-download': action('query', { ...pack, ...download }, (p, op, kit) => downloadSticker(kit, op, packId(p), true, p)),
})

export async function listStickers(kit: WechatKit, op: Operation, limit = 50) {
  if (limit < 1 || limit > 200) throw new WechatDenied('limit 请填写 1–200 的整数。')
  const result = await stickers.execute(kit, op, 'list', {}) as Record<string, unknown>
  if (!Array.isArray(result.items)) throw new Error()
  const items = result.items.filter(row => identifier.safeParse(row?.id).success)
  return {
    total: items.length,
    items: items.slice(0, limit).map(({ id, caption, pack }) => ({
      id, caption: typeof caption === 'string' ? caption.slice(0, 200) : undefined,
      pack: typeof pack === 'string' ? pack.slice(0, 200) : undefined,
    })),
  }
}
