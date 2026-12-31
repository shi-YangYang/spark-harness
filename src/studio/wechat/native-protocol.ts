import { explicitKey, WechatDenied } from './access.ts'
import { chatDomains } from './chat.ts'
import type { WechatKit } from './kit.ts'
import { maintenanceDomains } from './maintenance.ts'
import { profileDomains } from './profile.ts'

const domains = { ...profileDomains, ...chatDomains, ...maintenanceDomains }
const names = Object.keys(domains) as (keyof typeof domains)[]
const actions = [...new Set(names.flatMap(name => Object.keys(domains[name].actions)))]

function capabilities(kind: 'query' | 'write') {
  const entries: Record<string, string[]> = {}
  for (const name of names) {
    const { actions } = domains[name]
    const selected = Object.keys(actions).filter(action => actions[action] === kind)
    if (selected.length) entries[name] = selected
  }
  return entries
}

export const nativeExtensions = { domains: capabilities('query'), writes: capabilities('write') }

const fields = '参数放在 payload 内，用驼峰字段名；无参数可省略。文件只填工作区相对路径。' +
  'me：get 可传 refresh；set 传 nickname、gender、signature、country/province/city 或 clearSignature、clearRegion；' +
  'qr、qr-reset 获取或重置个人名片码，可传 style（classic/colorful）；avatar-set、cover-set 传 path，封面可加 offset。' +
  'favorites：list 可传 type、tag、limit、cursor；get、article、media、star、set-tags、edit-note 用数字 id，' +
  'star 加 starred，set-tags 加 addTags/removeTags 数组，remove、download 用 ids 数组；' +
  'add-text 用 text，add-message 用 messageId，笔记用 note、images/videos/files 或 fromMessages；标签用 tagId，改名加 name。' +
  'messages：转写、翻译、文章、红包和转账用 messageId，translate 加 to 或 clear=true；' +
  'reminder-add 用 messageId 和带时区的 ISO 时间 at，reminder-remove 用 reminderId；' +
  '下载用 messageIds 和可选 fromChat，downloads-* 用 bundleId，发送状态或取消用 sendId，voice-* 用 jobId。' +
  'media-jobs 用 jobId，repair-writeback 可填 limit；account-operations 用 operationId。' +
  'transfers/list 可按 direction（sent/received）筛选；miniprogram 用 appId。' +
  'chats/find 用 query，变更用 conversationId；stickers 用 id 或 packId，prepare 用 file，add 用 file、prepared 或 messageId 和 assetId。'

export function registerNativeProtocol(kit: WechatKit) {
  kit.tool(({ domain, action }) => {
    if (!Object.hasOwn(domains, domain) || !Object.hasOwn(domains[domain].actions, action)) {
      throw new WechatDenied('此微信功能不支持该动作。请按 wx_social_capabilities 的 nativeExtensions 选择。')
    }
    return domains[domain].actions[action]
  }, 'wx_native_protocol', '按本人要求操作微信资料、收藏、消息、会话、表情、通话状态、小程序、转账记录或任务。' +
    '下载优先使用专用工具。文章仅支持微信公众平台链接。修改需完全权限；涉及资金先核对具体消息和操作，结果未确认勿自动重试。', {
    domain: { type: 'string', required: true, enum: names, description: '微信功能域。' },
    action: { type: 'string', required: true, enum: actions,
      description: '须与 domain 匹配。wx_social_capabilities 的 nativeExtensions.domains 列出查询，writes 列出变更。' },
    payload: { type: 'object', additionalProperties: true, description: fields },
    idempotency_key: { type: 'string', description: '可选的本次写入去重键。messages/sends-lookup 必须提供原发送幂等键，不能新建。' },
    export_to_workspace: { type: 'boolean', description: '文件默认仅私存。仅本人明确要求导出至工作区时设 true，至少需「工作区内修改」。' },
  }, (op, args) => {
    const { domain, action } = args
    const entry = domains[domain]
    const payload = { ...args.payload }
    // The owner boundary has already checked all write keys for conflicts.
    // A lookup needs the original key, never the ID of this tool invocation.
    if (entry.actions[action] === 'write') {
      if (args.idempotency_key !== undefined) payload.idempotencyKey = args.idempotency_key
    } else {
      const lookup = domain === 'messages' && action === 'sends-lookup'
      const key = explicitKey(args, lookup ? payload.key : undefined)
      if (lookup) {
        if (!key) throw new WechatDenied('请提供原发送幂等键 idempotency_key。')
        delete payload.key
        delete payload.idempotency_key
      }
      if (key && (lookup || domain === 'stickers' && action.endsWith('download'))) payload.idempotencyKey = key
    }
    return entry.execute(kit, op, action, payload)
  })
}
