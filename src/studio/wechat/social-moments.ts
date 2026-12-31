import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { version } from '../public-files.ts'
import { WechatDenied, type Operation } from './access.ts'
import { temporary } from './attachments.ts'
import { action, flag, id, ids, keys, mutation, numericId, option, text } from './domain-actions.ts'
import type { WechatKit } from './kit.ts'
import { inspect } from './storage.ts'
import { saveDownload, withUploads } from './transfers.ts'

const imagePaths = z.union([text.transform(path => [path]), z.array(text).min(1).max(9)])
const labels = z.union([numericId.transform(value => [value]), z.array(numericId).min(1)])
const address = z.url({ protocol: /^https?$/ })
const content = {
  text: text.optional(), images: imagePaths.optional(), video: text.optional(), onlyMe: flag,
  link: address.optional(), article: address.optional(), title: text.optional(), brandType: z.int().nonnegative().optional(),
  photoCount: z.int().positive().optional(), photoCover: text.optional(), cover: text.optional(),
  visibleTo: ids.optional(), visibleToLabels: labels.optional(), hiddenFrom: ids.optional(), hiddenFromLabels: labels.optional(),
  mentions: ids.optional(), ...keys,
  // --card reads a JSON content object, never a caller-selected file. Native serde validates the kind-specific fields.
  card: z.looseObject({ kind: z.enum(['link', 'article', 'channels_video', 'channels_live', 'lite_app', 'note']) }).optional(),
}

function publish(p: z.output<z.ZodObject<typeof content>>, op: Operation, kit: WechatKit) {
  const shared = p.link || p.article || p.card
  if ([p.link, p.article, p.card, p.images, p.video].filter(Boolean).length > 1 ||
      (!shared && !p.text && !p.images && !p.video) || (!!p.title !== !!(p.link || p.article)) ||
      (!!p.photoCount !== !!p.photoCover) || ((p.photoCount || p.brandType !== undefined) && !p.article) ||
      (p.cover && !shared)) throw new WechatDenied('朋友圈请选文字、图片、视频或卡片。分享链接与公众号文章需 title；图集文章的 photoCount 与 photoCover 配套。')
  const visible = p.visibleTo || p.visibleToLabels
  const hidden = p.hiddenFrom || p.hiddenFromLabels
  if ((visible && hidden) || (p.onlyMe && (visible || hidden || p.mentions)) || (p.mentions && p.mentions.length > 10)) {
    throw new WechatDenied('可见与隐藏名单互斥，仅自己可见不带名单或提醒；最多提醒 10 人。')
  }
  const args = ['moments', 'post', ...option('--text', p.text), ...option('--link', p.link), ...option('--article', p.article),
    ...option('--title', p.title), ...option('--brand-type', p.brandType), ...option('--photo-count', p.photoCount)]
  if (p.onlyMe) args.push('--only-me')
  for (const [name, values] of [
    ['--visible-to', p.visibleTo], ['--visible-to-label', p.visibleToLabels], ['--hidden-from', p.hiddenFrom],
    ['--hidden-from-label', p.hiddenFromLabels], ['--mention', p.mentions],
  ] as const) for (const value of values ?? []) args.push(name, value)

  const uploads: { name: string; kind: 'image' | 'video'; path: string }[] = []
  for (const path of p.images ?? []) uploads.push({ name: '--image', kind: 'image', path })
  if (p.video) uploads.push({ name: '--video', kind: 'video', path: p.video })
  for (const [name, path] of [['--cover', p.cover], ['--photo-cover', p.photoCover]] as const) {
    if (!path) continue
    // Only these two flags support remote URLs. wx reads every other value as a local file.
    if (/^https?:\/\//.test(path) && address.safeParse(path).success) args.push(name, path)
    else uploads.push({ name, kind: 'image', path })
  }
  return withUploads(kit, op, uploads, (files, guarded) => {
    files.forEach((file, index) => args.push(uploads[index].name, file.mediaPath))
    const commit = mutation(op, p, 90)
    if (!p.card) return guarded.run([...args, ...commit])
    return temporary(guarded, async dir => {
      const card = join(dir, 'card.json')
      await writeFile(card, JSON.stringify(p.card), { flag: 'wx', mode: 0o400, signal: op.signal })
      const stamp = version(inspect(card))
      return guarded.run([...args, '--card', card, ...commit], () => {
        if (version(inspect(card)) !== stamp) throw new Error()
      })
    })
  })
}

const batch = { ids, format: z.enum(['dir', 'zip']).optional(), thumb: flag, dryRun: flag }
async function download(p: z.output<z.ZodObject<typeof batch>>, op: Operation, kit: WechatKit) {
  const format = p.format ?? 'zip'
  const args = ['moments', 'download', ...p.ids, '--format', format]
  if (p.thumb) args.push('--thumb')
  if (p.dryRun) {
    const { packaging, summary, variant, moments } = await op.run([...args, '--dry-run'])
    return { dry_run: true, packaging, summary, variant, moments }
  }
  // A single item is returned raw, even when zip is requested. Keep its actual file type and any partial result.
  let receipt: Record<string, unknown> = {}
  const saved = await saveDownload(kit, op, async target => {
    const result = await op.run([...args, '--output', target])
    const { state, summary, packaging } = result
    receipt = { state, summary, packaging }
    return result
  }, format === 'dir' ? { directory: true } : { extension: 'zip' })
  return { ...receipt, ...saved }
}

const limit = z.int().min(1).max(100).optional()
const before = id.optional()
export const moments = {
  list: action('query', { author: id.optional(), limit, before, pinned: flag, refresh: flag }, p => {
    if (p.pinned && !p.author) throw new WechatDenied('查看置顶朋友圈需填写 author。')
    return ['moments', 'list', '--limit', String(p.limit ?? 20), ...option('--author', p.author), ...option('--before', p.before),
      ...(p.refresh ? ['--refresh'] : []), ...(p.pinned ? ['--pinned'] : [])]
  }),
  get: action('query', { id, refresh: flag }, p => ['moments', 'get', p.id, ...(p.refresh ? ['--refresh'] : [])]),
  status: action('query', {}, () => ['moments', 'status']),
  read: action('write', { upTo: z.int().min(1).max(2147483646).optional() }, p => ['moments', 'read', ...option('--up-to', p.upTo)]),
  article: action('query', { id }, p => ['moments', 'article', p.id]),
  media: action('query', { id, index: z.int().nonnegative().optional(), thumb: flag }, (p, op, kit) =>
    saveDownload(kit, op, target => op.run(['moments', 'media', p.id, String(p.index ?? 0), '--output', target,
      ...(p.thumb ? ['--thumb'] : [])]))),
  download: action('query', batch, download),
  notices: action('query', { limit, before, unread: flag }, p => ['moments', 'notices', '--limit', String(p.limit ?? 20),
    ...option('--before', p.before), ...(p.unread ? ['--unread'] : [])]),
  'notices-read': action('write', {}, () => ['moments', 'notices', 'read']),
  like: action('write', { id }, p => ['moments', 'like', p.id]),
  unlike: action('write', { id }, p => ['moments', 'unlike', p.id]),
  comment: action('write', { id, text, replyTo: id.optional(), ...keys }, (p, op) =>
    ['moments', 'comment', p.id, p.text, ...option('--reply-to', p.replyTo), ...mutation(op, p, 45)]),
  uncomment: action('write', { id, commentId: id }, p => ['moments', 'uncomment', p.id, p.commentId]),
  post: action('write', content, publish),
  delete: action('write', { id }, p => ['moments', 'delete', p.id]),
  pin: action('write', { id }, p => ['moments', 'pin', p.id]),
  unpin: action('write', { id }, p => ['moments', 'unpin', p.id]),
}
