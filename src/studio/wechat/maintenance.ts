import { WechatDenied } from './access.ts'
import type { WechatKit } from './kit.ts'
import { maintenanceDomains } from './maintenance-actions.ts'

export { maintenanceDomains }

const { messages, miniprogram, 'media-jobs': mediaJobs } = maintenanceDomains
const downloads = { start: 'download-detach', get: 'downloads-get', save: 'downloads-save', cancel: 'downloads-cancel' }
const messageActions = [
  'sync', 'sends-get', 'sends-lookup', 'sends-cancel', 'red-packet-show', 'red-packet-open', 'transfer-accept', 'transfer-refuse',
] as const

const idempotency_key = { type: 'string', description: '查询 sends-lookup 时必填原发送幂等键；写操作可选请求幂等键。' } as const
const saved = '默认仅私存到内置 DSH。本人明确要求导出时才设 export_to_workspace=true。'
const export_to_workspace = { type: 'boolean', description: '同时导出到当前工作区，至少需「工作区内修改」。' } as const
const format = { type: 'string', enum: ['zip', 'dir'], description: '多项默认 ZIP，单项可为原文件；dir 逐个保存。' } as const
const wait = { type: 'integer', description: '等待秒数 0–300。超时不代表后台任务已取消。' } as const
const selection = {
  message_ids: { type: 'array', items: { type: 'string' }, description: '同一会话的 1–100 个微信消息 ID，来自当前登录的查询结果。' },
  from_chat: { type: 'string', description: '来源会话 ID，微信会逐条核对。' },
  standard: { type: 'boolean', description: '优先普通清晰度。' },
  cached_only: { type: 'boolean', description: '只取文本和已有缓存。' },
} as const

// The dedicated tools use snake_case. Their arguments enter exactly the same
// closed action schemas as wx_native_protocol, never the command line directly.
function payload(args: Record<string, unknown>) {
  const body: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(args)) {
    if (key !== 'action' && key !== 'export_to_workspace') {
      body[key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = value
    }
  }
  return body
}

export function registerMaintenance(kit: WechatKit) {
  kit.tool(p => messages.actions[p.action], 'wx_manage_messages',
    '同步微信消息，查询或取消发送，查看红包。拆红包、收款和退回转账会影响真实资金。' +
    '仅按本人对具体消息和操作的明确要求执行；修改需完全权限。结果未确认时请本人在微信核对，不能自动重试。', {
      action: { type: 'string', enum: messageActions, required: true },
      message_id: { type: 'string', description: '红包或转账的原微信消息 ID。' },
      send_id: { type: 'string', description: 'sends-get 和 sends-cancel 的发送 ID。' },
      idempotency_key,
      detail: { type: 'boolean', description: 'red-packet-show 查领取明细，不拆红包。' },
      offset: { type: 'integer', description: '明细偏移 0–1000000，须配合 before_timestamp。' },
      before_timestamp: { type: 'string', description: '上一页返回的 beforeTimestamp。' },
      limit: { type: 'integer', description: '明细条数 1–50。' },
    }, (op, p) => messages.execute(kit, op, p.action, payload(p)))

  kit.tool('query', 'wx_download_messages', '按本人要求下载指定微信消息。等待超时用 bundle_id 查进度，不重复创建。' + saved, {
    ...selection, message_ids: { ...selection.message_ids, required: true }, format,
    dry_run: { type: 'boolean', description: '只预览内容清单和大小，不下载或保存。' },
    wait, export_to_workspace,
  }, (op, p) => messages.execute(kit, op, 'download', payload(p)))

  kit.tool('query', 'wx_download_miniprogram', '按本人要求下载微信小程序的发布包，不执行包内代码。' + saved, {
    app_id: { type: 'string', required: true, description: '小程序 AppID：wx 后接 16 位小写十六进制数。' },
    unpack: { type: 'boolean', description: '设为 true 解包保存；默认保存 .wxapkg。' },
    export_to_workspace,
  }, (op, p) => miniprogram.execute(kit, op, 'fetch', payload(p)))

  kit.tool(p => messages.actions[downloads[p.action]], 'wx_manage_message_downloads',
    '按本人要求管理异步微信消息下载包。start 传 message_ids，get 查进度，save 保存就绪包并释放，cancel 取消。' +
    '创建和取消需完全权限，不自动重试。' + saved, {
      action: { type: 'string', required: true, enum: ['start', 'get', 'save', 'cancel'] },
      ...selection, bundle_id: { type: 'string', description: 'get、save、cancel 必填。' },
      format, export_to_workspace, idempotency_key,
    }, (op, p) => {
      if (p.export_to_workspace && p.action !== 'save') throw new WechatDenied('仅 save 可以导出下载包。')
      return messages.execute(kit, op, downloads[p.action], payload(p))
    })

  kit.tool(p => mediaJobs.actions[p.action], 'wx_manage_media_jobs',
    '查询、取消或重试微信媒体任务，或修复本机资料回写。修改需完全权限和本人明确要求。' +
    '重试可能发送消息，仅在确认任务失败且可重试时使用，不自动重试。', {
      action: { type: 'string', enum: ['get', 'cancel', 'retry', 'repair-writeback'], required: true },
      job_id: { type: 'string', description: 'get、cancel、retry 需提供微信返回的 job_ 开头的任务 ID。' },
      reuse_completed_upload: { type: 'boolean', description: '仅 retry：复用已完成上传、但未提交消息的文件。' },
      limit: { type: 'integer', description: '仅 repair-writeback：处理 1–100 项，默认 25。' },
      detach: { type: 'boolean', description: '仅 repair-writeback：创建后立即返回操作 ID，不等待。' },
      wait, idempotency_key,
    }, (op, p) => mediaJobs.execute(kit, op, p.action, payload(p)))
}
