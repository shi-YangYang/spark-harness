import { sensitive } from '../public-files.ts'
import { deliveryText, SendCorrection, WechatDenied, type Operation } from './access.ts'
import { WechatWriteOutcome } from './commands.ts'
import { keys } from './domain-actions.ts'
import type { WechatKit } from './kit.ts'
import { messageTextLimit, oneMessage, sendTargetCorrection, validId, validMessageId } from './queries.ts'
import { hasReceipt, mediaAccepted } from './send.ts'
import { withUploads } from './transfers.ts'

const conversation = { type: 'string', description: '可选的原会话 ID；提供时必须与消息所属会话一致。' } as const
const conversation_id = { type: 'string', required: true, description: '微信工具返回的目标会话 ID，不是昵称。' } as const
const message_id = { type: 'string', required: true, description: 'wx_get_messages 返回的消息 ID。' } as const
const url = { type: 'string', required: true, description: 'HTTP 或 HTTPS 页面链接。' } as const
const title = { type: 'string', required: true, description: '卡片标题。' } as const
const links = new Set(['--share', '--thumbnail-url', '--music', '--audio-url', '--cover-url'])
type Field = [flag: string, value: string | undefined, limit?: number]
type Receipt = Record<string, unknown>

// Keep every name fixed by the adapter. A title or note beginning with a dash
// must stay the value of its option, not become a second CLI instruction.
function options(fields: Field[]) {
  const args: string[] = []
  for (const [flag, raw, limit = 8192] of fields) {
    if (raw === undefined) continue
    const value = flag === '--note' ? deliveryText(raw) : raw.trim()
    const name = flag.slice(2).replaceAll('-', '_')
    if (sensitive.test(value)) throw new WechatDenied('未发送。内容不符合安全要求，请勿重试。')
    if (!value || !value.isWellFormed() || value.includes('\0') || value.length > limit * 2 || [...value].length > limit) {
      return new SendCorrection(name + ' 需为有效非空文本，最多 ' + limit + ' 字。')
    }
    if (links.has(flag)) {
      const parsed = URL.parse(value)
      if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        return new SendCorrection('请提供有效的 HTTP 或 HTTPS 链接。')
      }
    }
    if (value.startsWith('-')) args.push(flag + '=' + value)
    else args.push(flag, value)
  }
  return args
}

const submission = (key: string) => ['--idempotency-key', key, '--wait', '30']

function registerCards({ tool, send }: WechatKit) {
  async function card(op: Operation, target: string, summary: string, fields: Field[],
    flags: string[] = [], verify?: () => Promise<void>) {
    const args = options(fields)
    if (args instanceof SendCorrection) return args
    return sendTargetCorrection(target) ?? send.native(op, target, summary,
      key => ['messages', 'send', target, ...args, ...flags, ...submission(key)], undefined, undefined, verify)
  }

  tool('send', 'wx_send_link', '发送微信链接卡片。', {
    conversation_id, url, title,
    description: { type: 'string', description: '链接摘要。' },
    thumbnail_url: { type: 'string', description: '缩略图网址。' },
  }, (op, p) => card(op, p.conversation_id, '[链接]', [
    ['--share', p.url, 4096], ['--title', p.title, 512], ['--description', p.description, 4096],
    ['--thumbnail-url', p.thumbnail_url, 4096],
  ]))

  tool('send', 'wx_send_music', '发送微信音乐卡片。音乐视频模式必须同时提供两个视频标识。', {
    conversation_id, url, title,
    singer: { type: 'string', description: '歌手。' }, album: { type: 'string', description: '专辑。' },
    audio_url: { type: 'string', description: '音频直链。' }, cover_url: { type: 'string', description: '封面图网址。' },
    lyric: { type: 'string', description: '歌词文本。' }, app_id: { type: 'string', description: '音乐应用 ID。' },
    music_video: { type: 'boolean', description: '使用音乐视频卡片。提供任一视频标识也会启用此形式。' },
    video_object_id: { type: 'string', description: '视频号对象 ID。' },
    video_nonce_id: { type: 'string', description: '视频号 nonce ID。' },
  }, async (op, p) => {
    const video = p.music_video || p.video_object_id !== undefined || p.video_nonce_id !== undefined
    if (video && (!p.video_object_id || !p.video_nonce_id)) {
      return new SendCorrection('音乐视频必须同时填写 video_object_id 和 video_nonce_id。')
    }
    return card(op, p.conversation_id, '[音乐]', [
      ['--music', p.url, 4096], ['--title', p.title, 512], ['--singer', p.singer], ['--album', p.album],
      ['--audio-url', p.audio_url], ['--cover-url', p.cover_url], ['--lyric', p.lyric], ['--app-id', p.app_id],
      ['--video-object-id', p.video_object_id, 512], ['--video-nonce-id', p.video_nonce_id, 512],
    ], video ? ['--music-video'] : [])
  })

  tool('send', 'wx_send_contact_card', '向指定会话分享微信名片。', {
    conversation_id, contact_id: { type: 'string', required: true, description: '联系人、公众号 ID 或 self（本人）。' },
  }, async (op, p) => {
    if (!validId(p.contact_id) || p.contact_id.endsWith('@chatroom')) return new SendCorrection('请核对 contact_id。')
    return card(op, p.conversation_id, '[名片]', [['--contact-card', p.contact_id]])
  })

  tool('send', 'wx_send_location', '发送微信位置卡片。', {
    conversation_id, title,
    latitude: { type: 'number', required: true, description: '纬度，-90 到 90。' },
    longitude: { type: 'number', required: true, description: '经度，-180 到 180。' },
    coordinate_system: { type: 'string', enum: ['wgs84', 'gcj02'], description: '默认 wgs84，微信地图坐标用 gcj02。' },
    address: { type: 'string', description: '地点地址。' },
  }, async (op, p) => {
    if (Math.abs(p.latitude) > 90 || Math.abs(p.longitude) > 180) return new SendCorrection('请核对 latitude 和 longitude 的范围。')
    return card(op, p.conversation_id, '[位置]', [
      ['--location', p.latitude + ',' + p.longitude], ['--title', p.title, 512],
      ['--address', p.address, 1024], ['--coordinate-system', p.coordinate_system ?? 'wgs84'],
    ])
  })

  tool('send', 'wx_send_group_note', '在微信群发起或参与群接龙。title 和 join_message_id 必须且只能填一个。', {
    conversation_id, text: { type: 'string', required: true, description: '本人接龙内容，单行，最多 2000 字。' },
    title: { type: 'string', description: '新接龙标题，最多 200 字。' },
    format: { type: 'string', description: '新接龙的格式示例。' },
    extra: { type: 'string', description: '新接龙的补充说明。' },
    join_message_id: { type: 'string', description: '要参与的接龙消息 ID。参与已有接龙不填 format 或 extra。' },
  }, async (op, p) => {
    const join = p.join_message_id
    if (!p.conversation_id.endsWith('@chatroom') || (p.title === undefined) === (join === undefined) ||
        (join !== undefined && (!validMessageId(join) || p.format !== undefined || p.extra !== undefined))) {
      return new SendCorrection('请指定群聊，用 title 发起或用 join_message_id 参与接龙，参与时不填 format 或 extra。')
    }
    if ([p.title, p.format, p.text].some(value => value && /\p{Cc}/u.test(value)) ||
        [p.title, p.format, p.extra, p.text].some(value => value?.includes(']]>'))) {
      return new SendCorrection('标题、格式和接龙内容须为单行，接龙字段不能包含 ]]>。')
    }
    return card(op, p.conversation_id, '[群接龙]', [
      ['--group-note-title', p.title, 200], ['--group-note-join', join, 1024], ['--text', p.text, 2000],
      ['--group-note-format', p.format, 200], ['--group-note-extra', p.extra, 2000],
    ], [], join ? async () => { await oneMessage(op, p.conversation_id, join) } : undefined)
  })

  tool('send', 'wx_send_pat', '在指定微信会话里拍一拍指定用户。', {
    conversation_id, user_id: { type: 'string', required: true, description: '被拍用户的微信 ID。' },
    message_id: { type: 'string', description: '该用户在本会话中的消息 ID，省略时使用该用户最近一条。' },
  }, async (op, p) => {
    const message = p.message_id
    if (!validId(p.user_id) || p.user_id.endsWith('@chatroom') || (message !== undefined && !validMessageId(message))) {
      return new SendCorrection('请核对 user_id 和可选的 message_id。')
    }
    return card(op, p.conversation_id, '[拍一拍]', [['--pat', p.user_id], ['--pat-message', message]], [],
      message ? async () => {
        const original = await oneMessage(op, p.conversation_id, message)
        if (original.sender_id !== p.user_id) throw new WechatDenied('未发送。请核对消息发送者与被拍对象。')
      } : undefined)
  })
}

function stickerAccepted(receipt: Receipt) {
  const result = receipt.result as Receipt | undefined
  // The completed sticker job is "available", unlike an ordinary upload.
  return receipt.state === 'available' && hasReceipt(receipt.serverMessageId) &&
    result?.serverAcceptance === 'accepted' && result.serverMessageId === receipt.serverMessageId
}

function batchAccepted(receipt: Receipt, kinds: readonly string[]) {
  // The CLI submits one file as a normal send, not a batch job.
  if (kinds.length === 1) return mediaAccepted(receipt)
  const items = (receipt.result as Receipt | undefined)?.items
  return receipt.state === 'accepted' && Array.isArray(items) && items.length === kinds.length &&
    items.every((item, i) => item?.index === i && item.kind === kinds[i] && mediaAccepted(item)) &&
    new Set(items.map(item => item.serverMessageId)).size === items.length
}

export function registerSending(kit: WechatKit) {
  const { tool, send } = kit
  registerCards(kit)
  tool('send', 'wx_reply_message', '在原会话引用回复。复用已查到的原消息 message_id，不用待发正文搜索。', {
    conversation_id: conversation, message_id,
    text: { type: 'string', required: true, description: `本人要求发送的回复正文，最多 ${messageTextLimit} 字。` },
  }, (op, p) => send.text(op, p.conversation_id, p.text, { reply_to_message_id: p.message_id }))

  tool('send', 'wx_send_sticker', '发送已收藏或已添加表情包中的微信表情。', {
    conversation_id, sticker_id: { type: 'string', required: true, description: 'wx_list_stickers 返回的表情 ID。' },
    sticker_pack: { type: 'string', description: '已添加的表情包 ID，收藏的表情不填。' },
    caption: { type: 'string', description: `表情受理后另发的文字，最多 ${messageTextLimit} 字。` },
  }, async (op, p) => {
    if (!validId(p.sticker_id) || (p.sticker_pack !== undefined && !validId(p.sticker_pack))) {
      return new SendCorrection('请核对 sticker_id 和可选的 sticker_pack。')
    }
    return sendTargetCorrection(p.conversation_id) ?? send.withCaption(op, p.conversation_id, p.caption,
      () => send.native(op, p.conversation_id, '[表情]', key => [
        'stickers', 'send', '--to', p.conversation_id, p.sticker_id,
        ...(p.sticker_pack ? ['--pack', p.sticker_pack] : []), ...submission(key),
      ], undefined, stickerAccepted))
  })

  tool('send', 'wx_forward_message', '转发同一来源会话的微信消息，按输入顺序去重。', {
    conversation_id,
    message_ids: { type: 'array', items: { type: 'string' }, required: true, description: '同一会话的 1–100 个消息 ID。' },
    from_chat: conversation,
    mode: { type: 'string', enum: ['separate', 'combine'], description: '默认 separate 逐条发，combine 合并成聊天记录。' },
    title: { type: 'string', description: '合并记录的标题，仅限 combine。' },
    note: { type: 'string', description: '转发后追加的附言。' },
  }, async (op, p) => {
    const mode = p.mode ?? 'separate'
    if (p.title !== undefined && mode !== 'combine') return new SendCorrection('只有 combine 模式可以填写 title。')
    if (p.from_chat !== undefined && !validId(p.from_chat)) return new SendCorrection('请核对来源会话 from_chat。')
    if (p.message_ids.length < 1 || p.message_ids.length > 100 || !p.message_ids.every(validMessageId)) {
      return new SendCorrection('message_ids 请填同一会话的 1–100 个消息 ID。')
    }
    const extra = options([['--title', p.title, 512], ['--note', p.note, 4096]])
    if (extra instanceof SendCorrection) return extra
    const ids = [...new Set(p.message_ids)]
    let source = p.from_chat
    const verify = async () => {
      for (const id of ids) source = (await oneMessage(op, source, id)).conversation_id
    }
    const accepted = (receipt: Receipt) => {
      const result = receipt.result as Receipt | undefined
      return receipt.kind === 'message_forward' && receipt.state === 'succeeded' && hasReceipt(receipt.id) &&
        result?.destination === p.conversation_id && result.sourceThreadId === source && result.mode === mode &&
        result.remoteOutcome === 'accepted' && result.partial === false && Array.isArray(result.messageIds) &&
        result.messageIds.length === ids.length && result.messageIds.every((id, i) => id === ids[i]) &&
        Array.isArray(result.items) && result.items.length === (mode === 'combine' ? 1 : ids.length) + Number(!!p.note) &&
        result.items.every((item, index) => item?.state === 'accepted' && item.index === index && !item.errorCode)
    }
    return sendTargetCorrection(p.conversation_id) ?? send.native(op, p.conversation_id, '[转发] ' + ids.length + ' 条消息',
      key => ['messages', 'forward', p.conversation_id, ...ids, '--from', source!, '--mode', mode, ...extra, ...submission(key)],
      undefined, accepted, verify)
  })

  tool('send', 'wx_send_media_batch', '按顺序发送工作区的图片或视频。结果未确认时不要整批重发。', {
    conversation_id,
    files: { type: 'array', items: { type: 'string' }, required: true,
      description: '工作区相对路径，1–10 个 JPG、JPEG、PNG、GIF、WebP 或 MP4 文件。' },
    as_set: { type: 'boolean', description: '以合并图集显示，至少 3 个文件。' },
    image_quality: { type: 'string', enum: ['standard', 'original'], description: '图片质量，有图片时可填。' },
    video_quality: { type: 'string', enum: ['normal', 'original'], description: '视频质量，有视频时可填。' },
    quote_message_id: { type: 'string', description: '引用本会话的消息 ID。' },
    idempotency_key: { type: 'string', description: '可选去重键。同次登录可用原键或回执中的键经 wx_manage_messages 的 sends-lookup 只查状态，切勿重投。' },
  }, async (op, p) => {
    const quote = p.quote_message_id
    if (p.idempotency_key !== undefined && (!keys.idempotencyKey.safeParse(p.idempotency_key).success || sensitive.test(p.idempotency_key))) {
      return new SendCorrection('idempotency_key 请使用不含空白、路径或敏感信息的请求标识。')
    }
    if (!p.files.length || p.files.length > 10 || !p.files.every(path => /\.(?:jpe?g|png|gif|webp|mp4)$/i.test(path))) {
      return new SendCorrection('files 请填写 1–10 个图片或 MP4 视频的工作区相对路径。')
    }
    if (p.as_set && p.files.length < 3) return new SendCorrection('as_set 至少需要 3 个文件。')
    if (quote !== undefined && !validMessageId(quote)) return new SendCorrection('请核对 quote_message_id。')
    const kinds = p.files.map<'video' | 'image'>(path => /\.mp4$/i.test(path) ? 'video' : 'image')
    if ((p.image_quality && !kinds.includes('image')) || (p.video_quality && !kinds.includes('video'))) {
      return new SendCorrection('只为实际发送的图片或视频设置对应的质量。')
    }
    const inputs = p.files.map((path, i) => ({ path, kind: kinds[i] }))
    return sendTargetCorrection(p.conversation_id) ?? withUploads(kit, op, inputs, (files, guarded) =>
      send.native(guarded, p.conversation_id, '[批量媒体] ' + files.length + ' 个文件', key => [
        'messages', 'send', p.conversation_id, ...files.flatMap((file, i) => ['--' + kinds[i], file.mediaPath]),
        ...(p.as_set ? ['--as-set'] : []), ...(p.image_quality ? ['--image-quality', p.image_quality] : []),
        ...(p.video_quality ? ['--video-quality', p.video_quality] : []),
        ...(quote ? ['--quote-message-id', quote] : []), ...submission(key),
      ], () => files.forEach(file => file.check()), result => batchAccepted(result, kinds),
      quote ? async () => { await oneMessage(guarded, p.conversation_id, quote) } : undefined))
  })

  tool('write', 'wx_recall_message', '仅按本人要求撤回该账号发出的微信消息，需完全权限。', {
    message_id, conversation_id: conversation,
  }, async (op, p) => {
    const message = await oneMessage(op, p.conversation_id, p.message_id)
    const server = message.server_id
    if (message.direction !== 'outgoing' || message.kind === 'system' || typeof server !== 'string' ||
        !/^[1-9]\d{0,19}$/.test(server) || BigInt(server) > 0xffff_ffff_ffff_ffffn) {
      throw new WechatDenied('无法核实是本人发出且有准确服务器标识的消息，未撤回。')
    }
    const response = await op.run(['messages', 'recall', p.message_id, '--server-id', server,
      '--idempotency-key', op.requestId, '--wait', '15'])
    const result = response.result as Receipt | undefined
    if (response.kind !== 'message_recall' || response.state !== 'succeeded' || !hasReceipt(response.id) ||
        result?.messageId !== p.message_id || result.serverId !== server || result.threadId !== message.conversation_id ||
        (result.remoteOutcome !== 'accepted' && result.remoteOutcome !== 'confirmed') ||
        (result.status !== 'recalled' && result.status !== 'already_recalled')) throw new WechatWriteOutcome()
    return { state: 'succeeded', recalled: true, local_message_id: p.message_id }
  })
}
