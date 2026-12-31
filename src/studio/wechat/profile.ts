import type { WechatKit } from './kit.ts'
import { favorites } from './profile-favorites.ts'
import { me } from './profile-me.ts'
import { registerMemory } from './profile-memory.ts'

export const profileDomains = { me, favorites }

const path = { type: 'string', required: true, description: '当前工作区相对路径。JPEG、PNG、WebP 或 GIF，最多 10 MiB。' } as const
const idempotency_key = { type: 'string', description: '可选的请求去重键。' } as const
const export_to_workspace = { type: 'boolean', description: '默认私存到内置 DSH。仅本人明确要求导出到工作区时设为 true。' } as const
const write = '需完全权限。结果未确认时先在微信核对，勿自动重试。'
const strings = { type: 'array', items: { type: 'string' } } as const
const id = { type: 'string', description: '微信收藏列表返回的数字 ID。' } as const
const cached_only = { type: 'boolean', description: '只取已有缓存。' } as const

export function registerProfile(kit: WechatKit) {
  registerMemory(kit)
  kit.tool('write', 'wx_set_my_avatar', '从工作区图片设置当前微信头像。' + write, { path, idempotency_key },
    (op, p) => me.execute(kit, op, 'avatar-set', p))
  kit.tool('query', 'wx_get_moments_cover', '下载本人当前的微信朋友圈封面。', { export_to_workspace },
    op => me.execute(kit, op, 'cover-get', {}))
  kit.tool('write', 'wx_set_moments_cover', '从工作区图片设置本人微信朋友圈封面。' + write, {
    path, idempotency_key, offset: { type: 'number', description: '垂直裁剪偏移量，范围 -1 到 1，0 为居中。' },
  }, (op, p) => me.execute(kit, op, 'cover-set', p))

  kit.tool('query', 'wx_get_favorite_media', '下载一条微信收藏中的指定附件、笔记正文或视频号媒体。', {
    id: { ...id, required: true }, item: { type: 'string', description: '多附件时指定收藏详情中的 dataId。' },
    quality: { type: 'string', enum: ['best', 'thumbnail', 'original'], description: '最佳可用、缩略图或原始媒体。' },
    cached_only, export_to_workspace,
  }, (op, { id, item, quality, cached_only }) =>
    favorites.execute(kit, op, 'media', { id, item, quality, cachedOnly: cached_only }))

  kit.tool('query', 'wx_download_favorites', '下载微信收藏的全部附件，按指定收藏 ID 选择。单项可能直接保存原文件。', {
    ids: { ...strings, required: true, description: '1–100 个数字收藏 ID。' },
    format: { type: 'string', enum: ['zip', 'dir'], description: '多文件默认 zip；dir 按文件保存。' },
    standard: { type: 'boolean', description: '优先普通清晰度。' }, cached_only,
    dry_run: { type: 'boolean', description: '预览清单和大小，不下载或保存。' },
    wait: { type: 'integer', description: '等待 0–300 秒，默认 60。超时不代表后台任务已停止。' }, export_to_workspace,
  }, (op, { ids, format, standard, cached_only, dry_run, wait }) =>
    favorites.execute(kit, op, 'download', { ids, format, standard, cachedOnly: cached_only, dryRun: dry_run, wait }))

  kit.tool(p => favorites.actions[p.action], 'wx_manage_favorites', '新建或编辑微信收藏笔记。媒体路径限当前工作区相对路径。' +
    '每类媒体及来源消息各至多 20 项，合计至多 50 项。' + write, {
    action: { type: 'string', required: true, enum: ['add-note', 'edit-note'], description: '新增，或按 id 编辑指定笔记。' },
    id, note: { type: 'string', description: '正文；编辑时传空串清除。只改文字时微信会保留附件。' },
    images: { ...strings, description: '图片路径。' }, videos: { ...strings, description: '视频路径。' },
    files: { ...strings, description: '文件路径。' }, from_messages: { ...strings, description: '从指定微信消息 ID 引用附件。' },
    keep: { ...strings, description: '编辑附件时要保留的原笔记附件 dataId，最多 100 项。' },
    wait: { type: 'integer', description: '兼容上游参数 0–300；原生笔记写入为同步操作。' }, idempotency_key,
  }, (op, { action, from_messages, ...p }) => favorites.execute(kit, op, action, { ...p, fromMessages: from_messages }))
}
