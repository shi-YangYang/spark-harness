import type { StartedToolCall, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'

type Stage =
  | { phase: 'preparing' }
  | { phase: 'start'; block: Pick<StartedToolCall, 'argsRaw'> }
  | { phase: 'result'; block: Pick<ToolResultNode, 'call' | 'content' | 'error' | 'isError' | 'meta'> }

type Fields = Record<string, unknown>
type Progress = { title: string; tone?: 'warning' | 'error' }

export const wechatActions: Record<string, string> = {
  wx_list_conversations: '查看微信会话',
  wx_get_chat_info: '查看微信会话信息',
  wx_get_messages: '读取微信消息',
  wx_contacts: '查找微信联系人',
  wx_groups: '查找微信群聊',
  wx_get_group_members: '查看微信群成员',
  wx_get_media: '下载微信附件',
  wx_send_message: '发送微信消息',
  wx_send_image: '发送微信图片',
  wx_send_file: '发送微信文件',
  wx_send_voice: '发送微信语音',
  wx_send_video: '发送微信视频',
}

function parse(raw: string): unknown {
  try { return JSON.parse(raw) }
  catch { return undefined }
}

function fields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isChat(row: Fields) {
  return row.conversation_type === 'private' || row.conversation_type === 'group' || row.conversation_type === 'system'
}

function listSummary(tool: string, args: Fields, items: unknown[], clipped: boolean) {
  const member = tool === 'wx_get_group_members'
  if (member && !hasText(args.conversation_id)) return
  if (!items.every(item => {
    if (!fields(item) || (tool === 'wx_list_conversations' && !isChat(item))) return false
    if (member) return hasText(item.id)
    if (item.ambiguous === true) return clipped && hasText(args.search) && item.conversation_id === undefined
    return hasText(item.conversation_id)
  })) return
  if (!items.length) return args.search ? '无匹配项' : '列表为空'
  const unit = member || tool === 'wx_contacts' ? ' 位' : ' 个'
  return (clipped ? '仅预览 ' : args.search ? '找到 ' : '') + items.length + unit
}

function noMatch(scope: string) {
  return scope.includes('暂无已同步消息') ? '暂无已同步消息' : '最近同步的消息中无匹配项'
}

function querySummary(tool: string, args: Fields, value: unknown) {
  const receipt = fields(value) ? value : undefined
  if (tool === 'wx_get_media' && receipt?.status === 'not_found' && hasText(receipt.scope)) return noMatch(receipt.scope)
  if (receipt && ('status' in receipt || 'error' in receipt)) return
  if (tool === 'wx_list_conversations' && args.unread_only === true) {
    if (!Array.isArray(receipt?.items) || !hasText(receipt.scope) || !receipt.items.every(item =>
      fields(item) && typeof item.unread === 'number' && Number.isSafeInteger(item.unread) && item.unread > 0)) return
    if (!receipt.items.length) return '已检查最近会话'
    return (receipt.scope.includes('仅预览前') ? '仅预览 ' : '') + receipt.items.length + ' 个未读会话'
  }
  switch (tool) {
    case 'wx_list_conversations':
    case 'wx_contacts':
    case 'wx_groups':
    case 'wx_get_group_members':
      if (Array.isArray(value)) return listSummary(tool, args, value, false)
      if (Array.isArray(receipt?.items) && hasText(receipt.scope)) return listSummary(tool, args, receipt.items, true)
      return
  }
  if (!receipt || !hasText(args.conversation_id)) return
  if (tool === 'wx_get_chat_info') {
    if (receipt.conversation_id === args.conversation_id && isChat(receipt)) return '已获取'
    return
  }
  const exported = args.export_to_workspace === true
  const saved = hasText(receipt.dsh_path) && (exported ? hasText(receipt.file_path) : receipt.file_path === undefined)
  if (tool === 'wx_get_media') {
    if (hasText(args.message_id) === hasText(args.latest)) return
    if (saved && typeof receipt.bytes === 'number' && Number.isSafeInteger(receipt.bytes) && receipt.bytes > 0) {
      return exported ? '已导出到工作区' : '已保存到本机'
    }
    return
  }
  const { items, scope } = receipt
  if (tool !== 'wx_get_messages' || !Array.isArray(items) || !hasText(scope)) return
  if (!items.length) return noMatch(scope)
  if (!saved || !items.every(item => fields(item) && item.conversation_id === args.conversation_id &&
      hasText(item.message_id) && hasText(item.kind))) return
  // The saved set can be larger than the preview. Never call the preview count a total.
  const clipped = scope.includes('仅预览前') || items.some(item => item.truncated === true)
  return (clipped ? '仅预览 ' : '') + items.length + ' 条' + (exported ? ' · 已导出到工作区' : '')
}

/** Only fixed labels and row counts reach the summary. Never echo arguments, paths, scope or error text. */
export function wechatToolProgress(tool: string, stage: Stage): Progress {
  const action = wechatActions[tool]
  if (stage.phase !== 'result') return { title: (stage.phase === 'preparing' ? '准备' : '正在') + action }

  const sending = tool.startsWith('wx_send_')
  const row = (detail: string, tone?: Progress['tone']): Progress => ({ title: action + ' · ' + detail, tone })
  const unknown = row(sending ? '结果未确认，请在微信核实' : '结果未确认', 'warning')
  const { call, content, error, isError, meta } = stage.block
  if (error?.code === 'interrupted' || (fields(meta) && meta.stopped === true)) {
    return row(sending ? '已中断，结果未确认' : '已中断', 'warning')
  }
  if (isError || error) return row(sending ? '操作出错，结果未确认' : '操作出错', 'error')
  const part = content?.length === 1 ? content[0] : undefined
  if (call?.name !== tool || part?.type !== 'text') return unknown
  const args = parse(call.argsRaw)
  if (!fields(args)) return unknown
  const value = parse(part.text)
  if (fields(value)) {
    if (value.status === 'denied') {
      // A disconnect after dispatch can also return a generic denial.
      if (sending && hasText(value.message)) {
        if (value.message.startsWith('微信发送未完成')) return unknown
        if (value.message.startsWith('未发送。')) return row('未发送', 'warning')
      }
      return row('请求未获准', 'warning')
    }
    if (value.status === 'error') {
      if (value.error === 'read_attempt_limit') return row((sending ? '未发送，' : '') + '读取重试已达上限', 'error')
      if (sending && value.error === 'attempt_limit') return row('未发送，已达尝试上限', 'error')
      if (sending && value.error === 'invalid_input') return row('未发送，参数有误', 'warning')
      return row('操作出错', 'error')
    }
    if (sending) {
      if (value.status === 'blocked') return row('未发送', 'warning')
      if (value.status === 'deferred') return row('未发送，不会自动补发', 'warning')
      const input = tool === 'wx_send_message' ? 'text' : tool.slice('wx_send_'.length) + '_path'
      if (value.status === 'sent' && value.retryable === false && hasText(value.message) && !('error' in value) &&
          hasText(args.conversation_id) && hasText(args[input])) return row('已受理')
      return unknown
    }
  }
  const summary = querySummary(tool, args, value)
  return summary ? row(summary) : unknown
}
