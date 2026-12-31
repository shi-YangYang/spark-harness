type Fields = Record<string, unknown>
type Action = {
  title: string
  kind: 'query' | 'write' | 'send' | 'payment' | 'download' | 'other'
  actions?: Record<string, Action>
}

const query = (title: string): Action => ({ title, kind: 'query' })
const write = (title: string): Action => ({ title, kind: 'write' })
const send = (title: string): Action => ({ title, kind: 'send' })
const payment = (title: string): Action => ({ title, kind: 'payment' })
const download = (title: string): Action => ({ title, kind: 'download' })
const group = (title: string, actions: Record<string, Action>): Action => ({ title, kind: 'other', actions })

// Specialized tools and the general WeChat entry share the same action names and labels.
const me = {
  get: query('查看微信个人资料'), set: write('修改微信个人资料'),
  qr: download('获取微信名片二维码'), 'qr-reset': download('重置微信名片二维码'),
  'avatar-get': download('下载本人微信头像'), 'avatar-set': write('更换微信头像'),
  'cover-get': download('下载微信朋友圈封面'), 'cover-set': write('更换微信朋友圈封面'),
}
const favorites = {
  list: query('查看微信收藏'), get: query('查看微信收藏详情'), tags: query('查看微信收藏标签'),
  article: query('阅读微信收藏文章'), media: download('下载微信收藏附件'), download: download('批量下载微信收藏'),
  'add-text': write('收藏微信文字'), 'add-message': write('收藏微信消息'),
  'add-note': write('新建微信收藏笔记'), 'edit-note': write('编辑微信收藏笔记'), remove: write('删除微信收藏'),
  star: write('设置微信收藏星标'), 'set-tags': write('修改微信收藏标签'),
  'tags-rename': write('重命名微信收藏标签'), 'tags-remove': write('删除微信收藏标签'),
}
const chats = {
  list: query('列出微信会话'), find: query('查找微信会话'), typing: write('显示微信输入状态'),
  fold: write('折叠微信会话'), unfold: write('展开微信会话'),
}
const calls = { status: query('查看微信通话状态'), devices: query('查看微信通话设备') }
const stickers = {
  list: query('查看微信表情'), show: query('查看微信表情详情'), prepare: write('制作微信表情'),
  add: write('添加微信表情'), remove: write('删除微信表情'), move: write('移动微信表情'),
  sync: write('同步微信表情'), download: download('下载微信表情'),
  'packs-list': query('查看已添加的微信表情包'), 'packs-browse': query('浏览微信表情包'),
  'packs-show': query('查看微信表情包详情'), 'packs-items': query('查看微信表情包内容'),
  'packs-add': write('添加微信表情包'), 'packs-remove': write('移除微信表情包'),
  'packs-download': download('下载微信表情包'),
}
const messages = {
  transcribe: query('转写微信语音'), translate: write('翻译微信消息'), article: query('阅读微信文章'),
  reminders: query('查看微信消息提醒'), 'reminder-add': write('添加微信消息提醒'),
  'reminder-remove': write('移除微信消息提醒'), download: download('下载微信消息'),
  'download-detach': write('发起微信消息下载'), 'downloads-get': query('查看微信消息下载进度'),
  'downloads-save': download('保存微信消息下载包'), 'downloads-cancel': write('取消微信消息下载'),
  sync: query('同步微信消息'), 'sends-get': query('查询微信发送状态'), 'send-status': query('查询微信发送状态'),
  'sends-lookup': query('查找微信发送记录'), 'sends-cancel': write('取消微信消息发送'),
  'voice-get': query('查询微信语音任务'), 'voice-cancel': write('取消微信语音任务'), 'voice-retry': write('重试微信语音任务'),
  'red-packet-show': query('查看微信红包'), 'red-packet-open': payment('拆微信红包'),
  'transfer-accept': payment('收取微信转账'), 'transfer-refuse': payment('退回微信转账'),
}
const mediaJobs = {
  get: query('查看微信媒体任务'), cancel: write('取消微信媒体任务'), retry: write('重试微信媒体任务'),
  'repair-writeback': write('修复微信媒体记录'),
}
const miniprogram = { info: query('查看微信小程序信息'), fetch: download('下载微信小程序') }
const domains = {
  me, favorites, chats, calls, stickers, messages, miniprogram, 'media-jobs': mediaJobs,
  'account-operations': { get: query('查看微信账号操作进度'), cancel: write('取消微信账号操作') },
  transfers: { list: query('查看微信待处理转账') },
}
const groups = {
  list: query('列出微信群聊'), find: query('搜索微信群聊'), lookup: query('查询微信群资料'),
  get: query('查看微信群详情'), refresh: query('刷新微信群资料'), sync: query('同步微信群聊'),
  create: write('创建微信群聊'), rename: write('修改微信群名'), 'my-name': write('修改微信群昵称'),
  remark: write('修改微信群备注'), leave: write('退出微信群聊'), 'join-approval': write('设置微信群入群验证'),
  announce: write('发布微信群公告'), 'clear-announcement': write('清除微信群公告'),
  'admins-add': write('添加微信群管理员'), 'admins-remove': write('移除微信群管理员'),
  'members-list': query('查看微信群成员'), 'members-get': query('查看微信群成员资料'),
  'members-add': write('邀请成员加入微信群'), 'members-remove': write('移除微信群成员'),
  'pins-list': query('查看微信群置顶消息'), 'pins-add': write('置顶微信群消息'), 'pins-remove': write('取消微信群消息置顶'),
  'qr-code': download('下载微信群二维码'), 'save-to-contacts': write('将微信群保存到通讯录'),
  'remove-from-contacts': write('从通讯录移除微信群'),
}
const moments = {
  list: query('浏览微信朋友圈'), get: query('查看微信朋友圈动态'), status: query('查看微信朋友圈状态'),
  read: write('将微信朋友圈标为已读'), article: query('阅读微信朋友圈文章'),
  notices: query('查看微信朋友圈通知'), 'notices-read': write('将微信朋友圈通知标为已读'),
  media: download('下载微信朋友圈图片或视频'), download: download('批量下载微信朋友圈内容'),
  like: write('点赞微信朋友圈'), unlike: write('取消微信朋友圈点赞'), comment: write('评论微信朋友圈'),
  uncomment: write('删除微信朋友圈评论'), post: write('发布微信朋友圈'), delete: write('删除微信朋友圈动态'),
  pin: write('置顶微信朋友圈动态'), unpin: write('取消微信朋友圈置顶'),
}

const tools: Record<string, Action> = {
  wx_list_conversations: query('查看微信会话'),
  wx_get_chat_info: query('查看微信会话信息'),
  wx_get_messages: query('读取微信消息'),
  wx_get_group_members: groups['members-list'],
  wx_get_media: download('下载微信附件'),
  wx_send_message: send('发送微信消息'),
  wx_send_image: send('发送微信图片'),
  wx_send_file: send('发送微信文件'),
  wx_send_voice: send('发送微信语音'),
  wx_send_video: send('发送微信视频'),
  wx_reply_message: send('引用回复微信消息'),
  wx_send_sticker: send('发送微信表情'),
  wx_send_link: send('发送微信链接'),
  wx_send_music: send('发送微信音乐卡片'),
  wx_send_contact_card: send('分享微信名片'),
  wx_send_location: send('发送微信位置'),
  wx_send_group_note: send('发送微信群接龙'),
  wx_send_pat: send('发送微信拍一拍'),
  wx_forward_message: send('转发微信消息'),
  wx_send_media_batch: send('批量发送微信图片或视频'),
  wx_recall_message: write('撤回微信消息'),
  wx_social_capabilities: query('查看微信可用功能'),
  wx_contacts: group('管理微信联系人', {
    list: query('列出微信联系人'), find: query('搜索微信联系人'), get: query('查看微信联系人资料'),
    lookup: query('查询微信联系人'), search: query('在线查找微信用户'), refresh: query('刷新微信联系人资料'),
    sync: query('同步微信联系人'), set: write('修改微信联系人设置'), remove: write('删除微信联系人'),
  }),
  wx_contact_labels: group('管理微信联系人标签', {
    list: query('查看微信联系人标签'), refresh: query('刷新微信联系人标签'), create: write('新建微信联系人标签'),
    rename: write('重命名微信联系人标签'), delete: write('删除微信联系人标签'),
  }),
  wx_friend_requests: group('处理微信好友申请', {
    list: query('查看微信好友申请'), get: query('查看微信好友申请详情'), send: write('发送微信好友申请'),
    accept: write('接受微信好友申请'), reject: write('拒绝微信好友申请'),
    cancel: write('删除本机微信好友申请记录'), ignore: write('忽略本机微信好友申请'),
  }),
  wx_groups: group('管理微信群聊', groups),
  wx_moments: group('管理微信朋友圈', moments),
  wx_get_avatar: download('下载微信头像'),
  wx_get_group_qr: groups['qr-code'],
  wx_get_remark_image: download('下载微信联系人备注图片'),
  wx_get_moment_media: moments.media,
  wx_download_moments: moments.download,
  wx_set_my_avatar: me['avatar-set'],
  wx_get_moments_cover: me['cover-get'],
  wx_set_moments_cover: me['cover-set'],
  wx_get_favorite_media: favorites.media,
  wx_download_favorites: favorites.download,
  wx_manage_favorites: group('管理微信收藏笔记', favorites),
  wx_get_user_profile: query('查看本机微信资料'),
  wx_remember: write('保存本机微信记忆'),
  wx_update_profile: write('更新本机微信资料'),
  wx_set_chat_state: group('设置微信会话状态', {
    read: write('将微信会话标为已读'), unread: write('将微信会话标为未读'),
    mute: write('开启微信消息免打扰'), unmute: write('关闭微信消息免打扰'),
    pin: write('置顶微信会话'), unpin: write('取消微信会话置顶'),
  }),
  wx_manage_chats: group('管理微信会话', chats),
  wx_manage_calls: group('查询微信通话信息', calls),
  wx_list_stickers: stickers.list,
  wx_get_sticker_preview: download('获取微信表情预览图'),
  wx_get_prepared_sticker_preview: download('预览制作中的微信表情'),
  wx_manage_stickers: group('管理微信表情', stickers),
  wx_download_sticker: stickers.download,
  wx_download_sticker_pack: stickers['packs-download'],
  wx_manage_messages: group('处理微信消息', messages),
  wx_download_messages: messages.download,
  wx_download_miniprogram: miniprogram.fetch,
  wx_manage_message_downloads: group('管理微信消息下载', {
    start: messages['download-detach'], get: messages['downloads-get'],
    save: messages['downloads-save'], cancel: messages['downloads-cancel'],
  }),
  wx_manage_media_jobs: group('管理微信媒体任务', mediaJobs),
  wx_native_protocol: { title: '执行微信操作', kind: 'other' },
}

export const wechatActions = Object.fromEntries(Object.entries(tools).map(([name, action]) => [name, action.title]))

function lookup<T>(entries: Record<string, T>, key: unknown) {
  if (typeof key === 'string' && Object.hasOwn(entries, key)) return entries[key]
}

// Only select fixed labels. Never convert caller-controlled keys, recipients, or payloads to text.
export function wechatAction(tool: string, args?: Fields): Action {
  const base = lookup(tools, tool) ?? tools.wx_native_protocol
  if (!args) return base
  const actions = tool === 'wx_native_protocol' ? lookup<Record<string, Action>>(domains, args.domain) : base.actions
  const selected = actions && lookup(actions, args.action)
  const payload = args.payload as Fields | undefined
  if (selected === chats.typing) {
    const input = tool === 'wx_native_protocol' ? payload : args
    if (input?.stop === true) return write('停止显示微信输入状态')
    if (input?.mode === 'recording') return write('显示微信录音状态')
  }
  if (selected === messages.translate && payload?.clear === true) return write('清除微信消息翻译')
  if (selected === favorites.star && payload?.starred === false) return write('取消微信收藏星标')
  if (selected) return selected
  if (tool === 'wx_send_message') {
    if (args.mention_all === true) return send('在微信群 @所有人')
    if (Array.isArray(args.mentions) && args.mentions.length > 1) return send('在微信群 @多位成员')
    if (args.mention_name || Array.isArray(args.mentions) && args.mentions.length) return send('在微信群 @成员')
    if (args.reply_to_message_id) return tools.wx_reply_message
  }
  if (tool === 'wx_send_group_note') {
    if (args.join_message_id) return send('参与微信群接龙')
    if (args.title) return send('发起微信群接龙')
  }
  if (tool === 'wx_forward_message' && args.mode === 'combine') return send('合并转发微信消息')
  if (tool === 'wx_send_media_batch' && args.as_set === true) return send('发送微信图集')
  if (tool === 'wx_send_music' && (args.music_video === true || args.video_object_id)) return send('发送微信音乐视频卡片')
  if (args.action === undefined && tool === 'wx_contacts') return query('查找微信联系人')
  if (args.action === undefined && tool === 'wx_groups') return query('查找微信群聊')
  return base
}
