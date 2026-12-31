import { WechatDenied } from './access.ts'
import { action, domain, option, paging, text } from './domain-actions.ts'
import type { WechatKit } from './kit.ts'
import { directory } from './queries.ts'
import { avatar, contacts, labels, remarkImage, requests } from './social-contacts.ts'
import { groups } from './social-groups.ts'
import { moments } from './social-moments.ts'

function catalog(name: 'contacts' | 'groups') {
  return {
    list: action('query', paging, ({ search, cursor, limit }) => {
      // Native list --search does not filter; find is the matching endpoint.
      if (search) return [name, 'find', search]
      return [name, 'list', '--limit', String(limit ?? 100), ...option('--cursor', cursor)]
    }),
    find: action('query', { query: text }, p => [name, 'find', p.query]),
    sync: action('query', {}, () => [name, 'sync', '--wait', '60']),
  }
}

const domains = {
  contacts: domain({ ...catalog('contacts'), ...contacts }),
  contact_labels: domain(labels),
  friend_requests: domain(requests),
  groups: domain({ ...catalog('groups'), ...groups }),
  moments: domain(moments),
}

const privacy = '隐私用 chatsOnly、hideMyPosts、hideTheirPosts。'
const lookup = '按名称只填顶层 search（可选 limit），不传 action 或 payload。指定 action 时用 payload：list 可填 search、limit、cursor，find 用 query，'
const descriptions = {
  contacts: '查找、管理微信联系人。' + lookup + 'get/refresh/remove 用 id；lookup 用 ids（1–2 个）。' +
    'search 用 query 在线查微信号（企业微信可带 group），返回加好友用的 recipientRef。' +
    'set 填 id 和一类变更：隐私、remark、description、remarkImage（工作区图片）、labels（标签 ID 数组）、starred 或 blocked。' +
    '清空用 clearRemark、clearDescription、clearRemarkImage 或 clearLabels=true。' + privacy,
  contact_labels: '查询或修改微信联系人标签。create 填 name，rename 填 id、name，delete 填 id；list、refresh 无参数。',
  friend_requests: '微信好友申请。list 可填 direction（incoming/outgoing）、actionable、search、limit、cursor；get 填申请 id。' +
    'send 用 wx_contacts 的 search 返回的 recipientRef 和本人提供的 message。accept、reject、cancel、ignore 用 id 和 list/get 的 version 原值作为 expectedVersion。' +
    'reject 远端拒绝，cancel 和 ignore 仅删除本地记录。send/accept 可带隐私，指定任一项后其余默认为 false。' + privacy,
  groups: '查找、管理微信群。' + lookup + 'create 用 members（2–40 个联系人 ID）及可选 name。' +
    '除 sync 外其他动作填群 id。rename/my-name 加 name，remark 加 remark 或 clear=true，join-approval 加 approval（on/off），announce 加 text。' +
    'admins 增删加 member，members 增删加 members，members-list 可按 search、limit、cursor 查，members-get 加 username。' +
    'pins-add 加 messageId、可选 replaceEarliest，pins-remove 加 pinId。qr-code 下载群二维码。',
  moments: '微信朋友圈。list 可填 author、pinned、before、limit、refresh；notices 可填 unread、before、limit。read 标记已读，可填 upTo（秒）。' +
    '按帖操作填 id，get 可刷新 refresh，article 仅读公众号文章；comment 加 text、可选 replyTo，uncomment 加 commentId。' +
    'media 可加 index、thumb；download 用 ids，可填 format（zip/dir）、thumb、dryRun。' +
    'post 用 text，可配工作区 images（最多 9 张）或 video，或分享 link/article + title 或 card 对象。' +
    '封面 cover 支持工作区路径或网址，图集文章可加 brandType、photoCount 和 photoCover。' +
    '范围用 onlyMe、visibleTo/visibleToLabels 或 hiddenFrom/hiddenFromLabels，提醒填 mentions。结果未知不自动重发。',
}
const exportFile = { type: 'boolean', description: '下载默认私存。仅本人要求导出到工作区时设为 true。' } as const
const shortQuery = {
  search: { type: 'string', description: '本地名单关键词，不指定 action 时使用。' },
  limit: { type: 'integer', description: '快捷查询返回 1–100 项，默认 20。' },
} as const

function registerDomain(kit: WechatKit, name: keyof typeof domains) {
  const { actions, execute } = domains[name]
  const list = name === 'contacts' || name === 'groups'
  const parameters = {
    action: { type: 'string', enum: Object.keys(actions), ...(list ? {} : { required: true as const }), description: '微信动作。' },
    payload: { type: 'object', additionalProperties: true, description: '只填所选动作的参数。' },
    ...(list ? shortQuery : {}),
    ...(name === 'moments' || name === 'groups' ? { export_to_workspace: exportFile } : {}),
  } as const
  kit.tool(({ action }) => {
    if (list && action === undefined) return 'query'
    if (!action || !Object.hasOwn(actions, action)) throw new WechatDenied('请指定有效的微信动作。')
    return actions[action]
  }, 'wx_' + name, descriptions[name] + '修改微信状态需完全权限。', parameters, async (op, args) => {
    if (list && args.action === undefined && args.payload === undefined) return directory(op, name, args)
    if (!args.action || args.search !== undefined || args.limit !== undefined) {
      throw new WechatDenied('按名称查找只填顶层 search（可选 limit），去掉 action 和 payload。其他动作的参数放在 payload 内。')
    }
    return execute(kit, op, args.action, args.payload ?? {})
  })
}

export function registerSocial(kit: WechatKit, nativeExtensions?: Record<string, unknown>) {
  // The installed native build includes remote reject; cancel and ignore only remove local history.
  kit.tool('query', 'wx_social_capabilities', '查看当前已登录微信支持的社交功能和事件类型。', {}, async () => ({
    adapter: 'native-api', connected: true, contacts: true, contactLabels: true, friendRequests: true,
    friendRequestRemoteReject: true, friendRequestRemoteCancel: false, moments: true, groups: true,
    actions: Object.fromEntries(Object.entries(domains).map(([name, entry]) => [name, entry.actions])),
    events: ['friend_request.updated', 'contact.updated', 'contacts.labels.updated', 'group.updated',
      'moment_feed.updated', 'moment_notice.committed', 'moment_notice.removed', 'moment_notice.read'],
    nativeExtensions,
  }))
  for (const name of Object.keys(domains) as (keyof typeof domains)[]) registerDomain(kit, name)

  kit.tool('query', 'wx_get_avatar', '下载自己、联系人或群头像。', {
    kind: { type: 'string', enum: ['self', 'contact', 'group'], description: '默认 contact。' },
    target: { type: 'string', description: '联系人或群 ID，self 时省略。' }, export_to_workspace: exportFile,
  }, (op, { kind, target }) => avatar.run(kit, op, { kind, target }))
  kit.tool('query', 'wx_get_group_qr', '下载微信群邀请二维码。', {
    group_id: { type: 'string', required: true, description: '群 ID。' }, export_to_workspace: exportFile,
  }, (op, { group_id }) => groups['qr-code'].run(kit, op, { id: group_id }))
  kit.tool('query', 'wx_get_remark_image', '下载微信联系人备注图片。', {
    contact_id: { type: 'string', required: true, description: '联系人 ID。' }, export_to_workspace: exportFile,
  }, (op, { contact_id }) => remarkImage.run(kit, op, { contact_id }))
  kit.tool('query', 'wx_get_moment_media', '下载一条朋友圈里的指定图片或视频。', {
    id: { type: 'string', required: true, description: '朋友圈帖子 ID。' },
    index: { type: 'integer', description: '媒体序号，从 0 开始，默认 0。' },
    thumb: { type: 'boolean', description: '只下载缩略图或视频封面。' }, export_to_workspace: exportFile,
  }, (op, { id, index, thumb }) => moments.media.run(kit, op, { id, index, thumb }))
  kit.tool('query', 'wx_download_moments', '下载一组朋友圈的图片或视频，单个媒体直接保存。', {
    ids: { type: 'array', items: { type: 'string' }, required: true, description: '1–50 个帖子 ID。' },
    format: { type: 'string', enum: ['zip', 'dir'], description: '多文件默认 zip，dir 逐个保存。' },
    thumb: { type: 'boolean', description: '只下载缩略图。' },
    dry_run: { type: 'boolean', description: '只预览，不下载。' }, export_to_workspace: exportFile,
  }, async (op, { ids, format, thumb, dry_run }) => {
    if (!ids.length || ids.length > 50) throw new WechatDenied('请提供 1–50 个朋友圈帖子 ID。')
    return moments.download.run(kit, op, { ids, format, thumb, dryRun: dry_run })
  })
}
