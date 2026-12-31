import { z } from 'zod'
import { type Operation, WechatDenied } from './access.ts'
import { listStickers, previewSticker, stickers } from './chat-stickers.ts'
import { WechatWriteOutcome } from './commands.ts'
import { action, domain, flag, id, keys, one, option, text } from './domain-actions.ts'
import type { WechatKit } from './kit.ts'

const identifier = id.max(200).refine(value => value !== '.' && value !== '..')
const conversation = { id: identifier.optional(), conversationId: identifier.optional() }
const chatKinds = ['direct', 'group', 'system'] as const
const kind = z.enum(chatKinds).optional()
const modes = ['typing', 'recording'] as const
const states = ['read', 'unread', 'mute', 'unmute', 'pin', 'unpin'] as const

function target(p: z.output<z.ZodObject<typeof conversation>>) {
  return one('会话 ID', p.id, p.conversationId)
}

async function chatPage(op: Operation, args: string[]) {
  const { items, nextCursor } = await op.run(args)
  if (!Array.isArray(items)) throw new Error()
  // Directory results also contain message summaries and private read-state versions.
  return {
    nextCursor,
    items: items.filter(row => identifier.safeParse(row?.id).success).map(row => ({
      id: row.id, displayName: row.displayName, kind: row.kind, unreadCount: row.unreadCount,
      muted: row.muted, pinned: row.pinned, folded: row.folded, markedUnread: row.markedUnread,
    })),
  }
}

function fold(command: 'fold' | 'unfold') {
  return action('write', { ...conversation, ...keys, wait: z.int().min(0).max(300).optional(), detach: flag }, p => {
    if (p.detach && p.wait !== undefined) throw new WechatDenied('detach=true 时不要指定 wait。')
    return ['chats', command, target(p), ...(p.detach ? ['--detach'] : ['--wait', String(p.wait ?? 30)])]
  })
}

const chats = domain({
  list: action('query', { limit: z.int().min(1).max(200).optional(), cursor: text.max(256).optional(), kind, folded: flag },
    (p, op) => chatPage(op, ['chats', 'list', ...option('--limit', p.limit), ...option('--cursor', p.cursor),
      ...option('--kind', p.kind), ...option('--folded', p.folded)])),
  find: action('query', { query: text.max(200), kind }, (p, op) =>
    chatPage(op, ['chats', 'find', p.query, ...option('--kind', p.kind)])),
  typing: action('write', { ...conversation, ...keys, stop: flag, mode: z.enum(modes).optional() }, p => {
    if (p.stop !== undefined && p.mode !== undefined) throw new WechatDenied('stop 与 mode 不能同时填写。')
    return ['chats', 'typing', target(p), ...(p.stop ? ['--stop'] : option('--mode', p.mode))]
  }),
  fold: fold('fold'), unfold: fold('unfold'),
})

const calls = domain({
  status: action('query', {}, () => ['calls', 'status']),
  devices: action('query', {}, async (_, op) => {
    const { devices } = await op.run(['calls', 'devices'])
    if (!Array.isArray(devices)) throw new Error()
    return { devices: devices.map(device => ({ kind: device.kind, name: device.name, default: device.default })) }
  }),
})

export const chatDomains = { chats, stickers, calls }

async function setChatState(op: Operation, conversation: string, state: typeof states[number]) {
  if (!identifier.safeParse(conversation).success) throw new WechatDenied('请指定微信工具返回的会话 ID。')
  const args = ['chats', state, conversation]
  if (state === 'read') {
    const chat = await op.run(['chats', 'get', conversation])
    if (chat.id !== conversation || !id.safeParse(chat.readStateVersion).success) {
      throw new WechatDenied('无法核对微信会话的已读版本，未执行标记。')
    }
    args.push('--expected-version', String(chat.readStateVersion))
  } else if (state !== 'unread') args.push('--wait', '15')
  const result = await op.run(args)
  if (result.threadId !== undefined && result.threadId !== conversation) throw new WechatWriteOutcome()
  const partial = result.remoteSync === 'rejected' || result.remoteSync === 'failed'
  return {
    conversation_id: conversation, action: state, result,
    ...(partial ? { status: 'partial', retryable: false, message: '未能确认其他设备已同步，请勿重复操作。' } : {}),
  }
}

function payload(args: Record<string, unknown>) {
  const fields: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(args)) {
    if (key === 'action' || key === 'export_to_workspace') continue
    fields[key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = value
  }
  return fields
}

const saved = '默认私存到内置 DSH。仅本人要求导出到工作区时设 export_to_workspace=true。'
const export_to_workspace = { type: 'boolean', description: '同时导出到当前工作区，至少需「工作区内修改」。' } as const
const wait = { type: 'integer', description: '等待秒数 0–300。超时不自动重试。' } as const
const sticker_id = { type: 'string', description: 'wx_list_stickers 返回的已保存表情 ID。', required: true } as const
const resume = { type: 'boolean', description: '使用微信原生续传与校验，不覆盖工作区文件。' } as const

export function registerChat(kit: WechatKit) {
  kit.tool('write', 'wx_set_chat_state', '将指定微信会话标为已读或未读、设置或取消免打扰、置顶或取消置顶。需完全权限。', {
    action: { type: 'string', enum: states, required: true },
    conversation_id: { type: 'string', description: '本次微信登录下的目标会话 ID。', required: true },
  }, (op, p) => setChatState(op, p.conversation_id, p.action))

  kit.tool(p => chats.actions[p.action], 'wx_manage_chats',
    '分页列出微信会话或按名称查找。typing 仅显示输入状态，不发消息。fold 折叠免打扰会话并取消置顶，unfold 展开。修改需完全权限。', {
      action: { type: 'string', enum: Object.keys(chats.actions), required: true },
      limit: { type: 'integer', description: 'list 最多返回 1–200 项。' },
      cursor: { type: 'string', description: 'list 上一页的 nextCursor。' },
      kind: { type: 'string', enum: chatKinds, description: 'list 或 find 按会话类型筛选。' },
      folded: { type: 'boolean', description: 'list 按是否折叠筛选。' },
      query: { type: 'string', description: 'find 必填会话名称或关键词。' },
      conversation_id: { type: 'string', description: 'typing、fold 和 unfold 必填目标会话 ID。' },
      mode: { type: 'string', enum: modes, description: 'typing 显示正在输入或录音，与 stop 互斥。' },
      stop: { type: 'boolean', description: 'typing 停止显示输入状态。' },
    }, (op, p) => chats.execute(kit, op, p.action, payload(p)))

  kit.tool('query', 'wx_manage_calls', '只读查询微信通话状态或列出本机麦克风、扬声器和摄像头。不发起或接听通话，不采集音视频。', {
    action: { type: 'string', enum: Object.keys(calls.actions), required: true },
  }, (op, p) => calls.execute(kit, op, p.action, {}))

  kit.tool('query', 'wx_list_stickers', '列出微信已保存的表情，返回可用于 wx_send_sticker 的 ID。', {
    limit: { type: 'integer', description: '返回 1–200 项，默认 50。' },
  }, (op, p) => listStickers(kit, op, p.limit))
  kit.tool('query', 'wx_get_sticker_preview', '获取已保存表情的预览图。' + saved,
    { sticker_id, export_to_workspace }, (op, p) => previewSticker(kit, op, p))
  kit.tool('query', 'wx_get_prepared_sticker_preview', '获取已预处理表情的预览图或采样帧拼图。' + saved, {
    prepared_id: { type: 'string', required: true, description: 'wx_manage_stickers prepare 返回的预处理 ID。' },
    contact_sheet: { type: 'boolean', description: '取采样帧拼图，省略时取单帧。' }, export_to_workspace,
  }, (op, p) => previewSticker(kit, op, p))

  const manage = Object.keys(stickers.actions).filter(name => !name.endsWith('download'))
  kit.tool(p => stickers.actions[p.action], 'wx_manage_stickers',
    '查看、制作、保存、移动、删除、同步微信表情，浏览或增删官方表情包。prepare 只预处理不保存。' +
    'add 用工作区文件、prepared 或一对消息和附件 ID，三选一。制作和修改需完全权限，结果未确认勿重试。', {
      action: { type: 'string', enum: manage, required: true },
      id: { type: 'string', description: 'show、remove 和 move 的表情 ID，或表情包 ID。' },
      pack_id: { type: 'string', description: 'packs-show、packs-items、packs-add、packs-remove 的表情包 ID，和 id 二选一。' },
      file: { type: 'string', description: 'prepare 或 add 使用的工作区图片、GIF 或 MP4/MOV 视频相对路径。' },
      prepared: { type: 'string', description: 'add 使用 prepare 返回的预处理 ID。' },
      message_id: { type: 'string', description: 'add 从 wx_get_media 获取的原表情消息 ID。' },
      asset_id: { type: 'string', description: 'add 从同一次 wx_get_media 获取的表情原件 ID，配合 message_id。' },
      fit: { type: 'boolean', description: '缩小工作区文件以适配表情尺寸。' },
      max_edge: { type: 'integer', description: '工作区文件最长边像素数 16–1024。' },
      fps: { type: 'integer', description: '工作区视频转换帧率 1–30。' },
      scope: { type: 'string', enum: ['saved', 'added', 'all'], description: 'sync 同步已保存表情、已添加表情包或两者。' },
      after: { type: 'string', description: 'move 移到指定表情 ID 后，和 first、last 三选一。' },
      first: { type: 'boolean', description: 'move 移到最前。' }, last: { type: 'boolean', description: 'move 移到最后。' },
      cursor: { type: 'string', description: 'packs-browse 上一页的游标。' },
      language: { type: 'string', description: 'packs-items 表情说明语言，如 zh_CN。' },
      wait, idempotency_key: { type: 'string', description: '写操作的可选幂等标识。' },
    }, (op, p) => stickers.execute(kit, op, p.action, payload(p)))
  kit.tool('query', 'wx_download_sticker', '按原始格式下载一个微信表情原件。' + saved, {
    sticker_id, resume, export_to_workspace,
  }, (op, p) => stickers.execute(kit, op, 'download', payload(p)))
  kit.tool('query', 'wx_download_sticker_pack', '下载一个官方微信表情包的 GIF 文件和索引，不添加到账号。' + saved, {
    pack_id: { type: 'string', required: true, description: '官方表情包 ID。' }, resume, wait, export_to_workspace,
  }, (op, p) => stickers.execute(kit, op, 'packs-download', payload(p)))
}
