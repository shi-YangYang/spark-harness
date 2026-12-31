import type { StartedToolCall, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { wechatAction } from './wechat-tool-actions.ts'

export { wechatActions } from './wechat-tool-actions.ts'

type Stage =
  | { phase: 'preparing' }
  | { phase: 'start'; block: Pick<StartedToolCall, 'argsRaw'> }
  | { phase: 'result'; block: Pick<ToolResultNode, 'call' | 'content' | 'error' | 'isError' | 'meta'> }

type Fields = Record<string, unknown>
type Progress = { title: string; kind: ReturnType<typeof wechatAction>['kind']; tone?: 'warning' | 'error' }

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

function isUnreadChat(item: unknown) {
  if (!fields(item)) return false
  const { unread, marked_unread } = item
  if (marked_unread !== undefined && typeof marked_unread !== 'boolean') return false
  if (unread === undefined) return marked_unread === true
  return typeof unread === 'number' && Number.isSafeInteger(unread) && (unread > 0 || unread === 0 && marked_unread === true)
}

function chatSummary(tool: string, args: Fields, value: unknown) {
  const receipt = fields(value) ? value : undefined
  if (receipt && ('status' in receipt || 'error' in receipt)) return
  if (tool === 'wx_list_conversations' && args.unread_only === true) {
    if (!Array.isArray(receipt?.items) || !hasText(receipt.scope) || !receipt.items.every(isUnreadChat)) return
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
  const { items, scope } = receipt
  if (tool !== 'wx_get_messages' || !Array.isArray(items) || !hasText(scope)) return
  if (!items.length) return noMatch(scope)
  if (!savedAt(receipt, exported) || !items.every(item => fields(item) && item.conversation_id === args.conversation_id &&
      hasText(item.message_id) && hasText(item.kind))) return
  // The saved set can be larger than the preview. Never call the preview count a total.
  const clipped = scope.includes('仅预览前') || items.some(item => item.truncated === true)
  return (clipped ? '仅预览 ' : '') + items.length + ' 条' + (exported ? ' · 已导出到工作区' : '')
}

function savedAt(item: Fields, exported: boolean) {
  return hasText(item.dsh_path) && (exported ? hasText(item.file_path) : item.file_path === undefined)
}

function downloadSummary(tool: string, args: Fields, value: Fields) {
  if (tool === 'wx_get_media' && (!hasText(args.conversation_id) || hasText(args.message_id) === hasText(args.latest))) return
  const input = fields(args.payload) ? args.payload : args
  if (input.dryRun === true || input.dry_run === true || value.dry_run === true || value.dryRun === true) {
    if (fields(value.summary) || value.dry_run === true || value.dryRun === true) return '仅预览，未保存'
    return
  }
  if (value.state === 'not_cached' && (tool === 'wx_get_favorite_media' ||
      tool === 'wx_native_protocol' && args.domain === 'favorites' && args.action === 'media')) return '没有缓存，未下载'
  if (value.status !== undefined || value.state !== undefined && value.state !== 'ready' && value.state !== 'available') return
  const exported = args.export_to_workspace === true
  const files = value.files === undefined ? [value] : value.files
  if (!Array.isArray(files) || !files.length || !files.every(file => fields(file) && savedAt(file, exported) &&
      typeof file.bytes === 'number' && Number.isSafeInteger(file.bytes) && file.bytes > 0)) return
  if (files.reduce((total, file) => total + file.bytes, 0) !== value.bytes) return
  return exported ? '已导出到工作区' : '已保存到本机'
}

function sendInput(tool: string, args: Fields) {
  if (tool === 'wx_reply_message') return hasText(args.message_id) && hasText(args.text)
  if (!hasText(args.conversation_id)) return false
  switch (tool) {
    case 'wx_send_message': return hasText(args.text)
    case 'wx_send_sticker': return hasText(args.sticker_id)
    case 'wx_send_link':
    case 'wx_send_music': return hasText(args.url) && hasText(args.title)
    case 'wx_send_contact_card': return hasText(args.contact_id)
    case 'wx_send_location': return hasText(args.title) && Number.isFinite(args.latitude) && Number.isFinite(args.longitude)
    case 'wx_send_group_note': return hasText(args.text) && hasText(args.title) !== hasText(args.join_message_id)
    case 'wx_send_pat': return hasText(args.user_id)
    case 'wx_forward_message':
    case 'wx_send_media_batch': {
      const items = tool === 'wx_forward_message' ? args.message_ids : args.files
      return Array.isArray(items) && items.length > 0 && items.every(hasText)
    }
    default: return hasText(args[tool.slice('wx_send_'.length) + '_path'])
  }
}

function querySummary(tool: string, value: Fields) {
  if (tool === 'wx_social_capabilities') return value.connected === true && fields(value.actions) ? '已获取' : undefined
  if (tool === 'wx_get_user_profile') return fields(value.profile) && Array.isArray(value.memories) ? '已获取' : undefined
  // A ready download bundle lists its items, but hasn't been saved yet.
  if (value.state === 'ready') return '已就绪'
  const items = value.items ?? value.devices
  if (Array.isArray(items) && items.every(fields)) {
    if (!items.length) return '列表为空'
    return (value.nextCursor || typeof value.total === 'number' && value.total > items.length ? '本页 ' : '') + items.length + ' 项'
  }
  // A send lookup is evidence about a request, never about the recipient.
  if (value.state === 'accepted' || value.state === 'sent') return '已受理'
  if (value.state === 'found') return '已找到'
  if (value.state === 'available' || value.state === 'completed' || value.state === 'succeeded') return '已完成'
  if (value.state || value.outcome || value.status) return
  if (Object.keys(value).some(key => !['message', 'retryable', 'scope', 'error'].includes(key))) return '已获取'
}

function momentSummary(action: unknown, input: Fields, value: Fields) {
  if (!hasText(input.id) || value.id !== input.id) return
  // Deletion returns a MomentDeletion, not a post with a "deleted" flag.
  if (action === 'delete') {
    if (value.profileError === null) return '已完成'
    if (hasText(value.profileError)) return '已删除，本机资料待同步'
    return
  }
  if (value.deleted === true) return
  if (action === 'like' || action === 'unlike') return value.likedByMe === (action === 'like') ? '已完成' : undefined
  if (action === 'pin' || action === 'unpin') return value.pinned === (action === 'pin') ? '已完成' : undefined
  if (action === 'uncomment' && hasText(input.commentId) && Array.isArray(value.comments) &&
      value.comments.every(item => fields(item) && hasText(item.id) && item.id !== input.commentId)) return '已完成'
}

function messageChangeSummary(action: unknown, input: Fields, value: Fields) {
  if (action === 'reminder-remove') {
    const id = input.reminderId ?? input.id
    return hasText(id) && value.id === id && Object.keys(value).length === 1 ? '已完成' : undefined
  }
  const id = input.messageId ?? input.id
  if (!hasText(id) || value.messageId !== undefined && value.messageId !== id) return
  if (action === 'reminder-add') {
    const at = input.at ?? input.time
    if (hasText(at) && hasText(value.remindAt) && hasText(value.id) && hasText(value.serverId) && hasText(value.threadId) &&
        Math.floor(Date.parse(at) / 1000) === Date.parse(value.remindAt) / 1000) return '已完成'
    return
  }
  // Only removal echoes the message ID. A translation returns provider, text and the normalized language.
  if (input.clear === true) {
    if (input.to === undefined && value.messageId === id && Object.keys(value).length === 1) return '已完成'
    return
  }
  if (hasText(input.to) && hasText(value.to) && input.to.replace('-', '_').toLowerCase() === value.to.toLowerCase() &&
      value.provider === 'wechat' && hasText(value.text)) return '已完成'
}

// A cancel command returns the original task, not a receipt for a new write.
function cancellationTarget(tool: string, args: Fields) {
  const { action, domain } = args
  if (tool === 'wx_manage_media_jobs' && action === 'cancel') return { id: args.job_id }
  if (tool === 'wx_manage_message_downloads' && action === 'cancel') return { id: args.bundle_id }
  if (tool === 'wx_manage_messages' && action === 'sends-cancel') return { id: args.send_id }
  if (tool !== 'wx_native_protocol') return
  const p = fields(args.payload) ? args.payload : {}
  if (domain === 'account-operations' && action === 'cancel') return { id: p.operationId ?? p.id }
  if (domain === 'media-jobs' && action === 'cancel') return { id: p.jobId ?? p.id }
  if (domain !== 'messages') return
  if (action === 'voice-cancel') return { id: p.jobId ?? p.id }
  if (action === 'sends-cancel') return { id: p.sendId ?? p.id }
  if (action === 'downloads-cancel') return { id: p.bundleId ?? p.downloadId ?? p.id }
}

// Reading a thread has two receipts. Clearing a manual mark can remove zero
// rows; a lost reply on an empty thread can leave the local projection null.
function threadReadSummary(args: Fields, result: Fields) {
  const { projection, phoneNotification: phone, phoneReceiptSent } = result
  if (args.action !== 'read' || result.threadId !== args.conversation_id || result.readScope !== 'thread' ||
      result.markedUnread !== undefined && result.markedUnread !== false ||
      !fields(projection) || projection.sessionPresent !== true || projection.wholeThread !== true ||
      projection.unreadCountAfter !== 0 || typeof projection.removedUnreadRows !== 'number' ||
      !Number.isSafeInteger(projection.removedUnreadRows) || projection.removedUnreadRows < 0) return
  if (phoneReceiptSent === true && fields(phone) && phone.state === 'accepted' &&
      phone.serviceCode === 0 && phone.retryable === false) return '已完成'
  if (phoneReceiptSent === false) {
    const refused = fields(phone) && phone.state === 'rejected' && phone.retryable === false &&
      Number.isInteger(phone.serviceCode) && phone.serviceCode !== 0
    return { warning: refused ? '本机已读，手机同步被拒绝' : '本机已读，手机同步未确认' }
  }
}

function writeSummary(tool: string, args: Fields, value: Fields) {
  if (tool === 'wx_recall_message') {
    if (value.state === 'succeeded' && value.recalled === true && hasText(args.message_id) &&
        value.local_message_id === args.message_id) return '已撤回'
    return
  }
  if (tool === 'wx_remember' || tool === 'wx_update_profile') {
    const saved = tool === 'wx_remember' ? hasText(value.id) : fields(value.profile)
    return saved && Number.isSafeInteger(value.updated_at) ? '已保存到本机' : undefined
  }
  if (tool === 'wx_friend_requests' && value.localOnly === true) return '仅移除本机记录'
  const input = fields(args.payload) ? args.payload : args
  if (tool === 'wx_groups') {
    if (args.action === 'pins-add' || args.action === 'pins-remove') {
      if (!hasText(input.id) || typeof value.id !== 'number' || !Number.isInteger(value.id) ||
          value.id < 0 || value.id > 0xffffffff) return
      if (args.action === 'pins-add') return hasText(input.messageId) && value.messageId === input.messageId ? '已完成' : undefined
      const pin = input.pinId
      if ((typeof pin === 'number' || hasText(pin) && /^\d+$/.test(pin)) && Number(pin) === value.id) return '已完成'
      return
    }
    if (Array.isArray(value.administratorIds) && (args.action === 'admins-add' || args.action === 'admins-remove')) {
      const id = input.member ?? input.wxid
      if (hasText(id) && value.administratorIds.includes(id) === (args.action === 'admins-add')) return '已更新'
      return
    }
    if (args.action === 'join-approval' && typeof value.required === 'boolean') {
      return input.approval === (value.required ? 'on' : 'off') ? '已更新' : undefined
    }
  }
  if (tool === 'wx_moments') {
    if (args.action === 'read' && value.remoteSync === 'not_supported' && typeof value.cleared === 'boolean') return '仅在本机标为已读'
    if (args.action === 'like' || args.action === 'unlike' || args.action === 'pin' || args.action === 'unpin' ||
        args.action === 'delete' || args.action === 'uncomment') return momentSummary(args.action, input, value)
  }
  if (tool === 'wx_native_protocol' && args.domain === 'messages' &&
      (args.action === 'translate' || args.action === 'reminder-add' || args.action === 'reminder-remove')) {
    return messageChangeSummary(args.action, input, value)
  }
  if (args.action === 'typing' && value.delivered === true && value.status === 'sent') return '已提交'
  if (tool === 'wx_set_chat_state') {
    if (value.action !== args.action || !hasText(args.conversation_id) || value.conversation_id !== args.conversation_id ||
        !fields(value.result)) return
    const result = value.result
    if (result.threadId !== undefined && result.threadId !== args.conversation_id) return
    if ('readScope' in result || 'phoneReceiptSent' in result || 'phoneNotification' in result ||
        args.action === 'read' && 'projection' in result) return threadReadSummary(args, result)
    if (result.state === 'completed' || result.state === 'succeeded') return '已完成'
    if (args.action === 'read' && result.markedUnread === false ||
        args.action === 'unread' && result.markedUnread === true) return '已完成'
    if (result.state === 'accepted') return '已受理'
    return
  }
  if (tool === 'wx_manage_favorites' || tool === 'wx_native_protocol' && args.domain === 'favorites') {
    if (args.action === 'star' && typeof input.starred === 'boolean' && value.starred === input.starred) return '已更新'
    const rows = args.action === 'set-tags' ? value.tags : value.items
    if (Array.isArray(rows) && rows.length && rows.every(row => row?.outcome === 'applied')) return '已完成'
    if (value.outcome === 'applied' && value.id !== undefined) return '已完成'
    return
  }
  if (tool === 'wx_set_my_avatar' || tool === 'wx_set_moments_cover' || tool === 'wx_native_protocol' && args.domain === 'me') {
    if (value.avatarAvailable === true || value.coverAvailable === true || hasText(value.nickname)) return '已更新'
    return
  }
  if (value.state === 'accepted' || value.remoteSync === 'accepted' ||
      tool === 'wx_friend_requests' && args.action === 'send' && value.state === 'succeeded') return '已受理'
  if (value.state === 'ready') return '已就绪'
  if (value.state === 'succeeded' || value.state === 'completed' || value.state === 'available' ||
      value.outcome === 'applied' || value.remoteSync === 'not_needed') return '已完成'
}

/** Only fixed labels and row counts reach the summary. Never echo arguments, paths, scope or error text. */
export function wechatToolProgress(tool: string, stage: Stage): Progress {
  const raw = stage.phase === 'start' ? stage.block.argsRaw
    : stage.phase === 'result' && stage.block.call?.name === tool ? stage.block.call.argsRaw : undefined
  const args = raw && parse(raw)
  const { title, kind } = wechatAction(tool, fields(args) ? args : undefined)
  if (stage.phase !== 'result') return { kind, title: (stage.phase === 'preparing' ? '准备' : '正在') + title }

  const sending = kind === 'send'
  const mutation = sending || kind === 'payment' || kind === 'write'
  const row = (detail: string, tone?: Progress['tone']): Progress => ({ kind, title: title + ' · ' + detail, tone })
  const unknown = row(mutation ? '结果未确认，请在微信核实' : '结果未确认', 'warning')
  const { content, error, isError, meta } = stage.block
  if (error?.code === 'interrupted' || (fields(meta) && meta.stopped === true)) {
    return row(mutation ? '已中断，结果未确认' : '已中断', 'warning')
  }
  if (isError || error) return row(mutation ? '操作出错，结果未确认' : '操作出错', 'error')
  const part = content?.length === 1 ? content[0] : undefined
  if (!fields(args) || part?.type !== 'text') return unknown
  const value = parse(part.text)
  const legacy = tool === 'wx_list_conversations' || tool === 'wx_get_group_members' ||
    tool === 'wx_get_chat_info' || tool === 'wx_get_messages' ||
    (tool === 'wx_contacts' || tool === 'wx_groups') && args.action === undefined
  if (!fields(value)) {
    const detail = legacy && chatSummary(tool, args, value)
    return detail ? row(detail) : unknown
  }

  const message = hasText(value.message) ? value.message : ''
  if (value.status === 'denied') {
    if (sending && message.startsWith('微信发送未完成')) return unknown
    if (sending && message.startsWith('未发送。')) return row('未发送', 'warning')
    if (message.startsWith('不能发送微信消息和附件')) return row('需要「完全权限」', 'warning')
    if (message.startsWith('当前不能导出到工作区')) return row('需要工作区写入权限', 'warning')
    if (message.startsWith('当前会话的微信操作权限不可用')) return row('当前会话权限不可用', 'warning')
    return row('请求未获准', 'warning')
  }
  if (value.status === 'error') {
    if (value.error === 'read_attempt_limit') return row((sending ? '未发送，' : '') + '读取重试已达上限', 'error')
    if (sending && value.error === 'attempt_limit') return row('未发送，已达尝试上限', 'error')
    if (value.error === 'invalid_input') return row((sending ? '未发送，' : '') + '参数有误', 'warning')
    return row('操作出错', 'error')
  }
  if (tool === 'wx_get_media' && value.status === 'not_found' && hasText(value.scope)) return row(noMatch(value.scope))
  if (sending && value.status === 'blocked') return row('未发送', 'warning')
  if (sending && value.status === 'deferred') return row('未发送，不会自动补发', 'warning')
  if (sending && value.status === 'unknown') {
    if (message.startsWith('微信返回权限限制。')) return row('权限受限，结果未确认，请在微信核实', 'warning')
    if (value.media_status === 'sent' && hasText(args.caption) && sendInput(tool, args)) {
      const failed = value.caption_status === 'blocked' || value.caption_status === 'deferred'
      return row(failed ? '附件已受理，附言未发送' : '附件已受理，附言结果未确认', 'warning')
    }
  }

  // A successful outer job can still have an unconfirmed remote result.
  const result = fields(value.result) ? value.result : {}
  const codes = [value.status, value.state, value.outcome, result.status, result.state, result.outcome,
    result.remoteOutcome, result.memberOutcome]
  const has = (...states: string[]) => states.some(state => codes.includes(state))
  const bundle = tool === 'wx_download_messages' || tool === 'wx_manage_message_downloads' ||
    tool === 'wx_native_protocol' && args.domain === 'messages' && hasText(args.action) && args.action.startsWith('download')
  const totals = bundle && fields(value.summary) ? value.summary : undefined
  const fallback = typeof totals?.fallbackItems === 'number' && totals.fallbackItems > 0
  const partial = row(fallback ? '仅部分完成，部分文件清晰度降低，请核实' : '仅部分完成，请核实', 'warning')
  if (has('partial') || value.partial === true || result.partial === true) return partial
  if (has('refused', 'rejected', 'denied')) return row('请求被拒绝', 'warning')
  if (has('unknown', 'unconfirmed', 'needs_review') || value.clientInterrupted) return unknown
  const cancel = cancellationTarget(tool, args)
  if (cancel && (!hasText(cancel.id) || value.id !== cancel.id)) return unknown
  if (!cancel && has('cancelled', 'canceled')) return row('已取消', 'warning')
  if (kind === 'query' && has('failed')) return row('任务失败', 'error')
  if (has('error', 'failed', 'expired', 'unavailable', 'unsupported') || value.ok === false || value.success === false ||
      result.ok === false || result.success === false ||
      'error' in value || value.errorCode) return row(mutation ? '操作出错，结果未确认' : '操作出错', 'error')
  if (cancel) {
    if (value.state === 'cancelled' || value.state === 'canceled') return row('已取消', 'warning')
    if (value.state === 'accepted' || value.state === 'sent') return row('原任务已受理，未取消', 'warning')
    if (value.state === 'ready') return row('原任务已就绪，未取消', 'warning')
    if (value.state === 'succeeded' || value.state === 'completed' || value.state === 'available') {
      return row('原任务已完成，未取消', 'warning')
    }
  }
  if (value.cancelRequested === true) return row('已请求取消，结果未确认', 'warning')
  if (has('running', 'preparing', 'uploading', 'submitting', 'starting', 'resuming')) {
    return row(cancel ? '原任务仍在处理，取消未确认' : '处理中', 'warning')
  }
  if (has('pending', 'queued', 'waiting') || value.clientWaitExpired) {
    return row(cancel ? '原任务待处理，取消未确认' : '待处理', 'warning')
  }
  if (cancel) return unknown
  if ([value.remoteSync, result.remoteSync].some(state => state === 'failed' || state === 'rejected') ||
      value.profile_sync_pending === true) {
    return row('同步未完成', 'warning')
  }
  if (value.outcome === 'conflict_copy' && Number.isSafeInteger(value.conflictCopyId)) {
    return row('已另存副本，未覆盖原笔记', 'warning')
  }
  if (value.truncated === true) return row('仅显示部分结果', 'warning')
  if (sending) {
    const caption = hasText(args.caption) || 'media_status' in value || 'caption_status' in value
    if (caption && (value.media_status !== 'sent' || value.caption_status !== 'sent')) return unknown
    return value.status === 'sent' && value.retryable === false && message && sendInput(tool, args) ? row('已受理') : unknown
  }
  if (kind === 'payment') {
    const input = fields(args.payload) ? args.payload : args
    const id = input.messageId ?? input.id ?? input.message_id
    if (!hasText(id) || id !== value.messageId || typeof value.sent !== 'boolean' || value.retryable !== false) return unknown
    if (value.outcome === 'settled') return row('已结束，请在微信核实', 'warning')
    return value.outcome === 'done' && value.sent ? row('已完成') : unknown
  }

  const summary = legacy ? chatSummary(tool, args, value)
    : kind === 'download' ? downloadSummary(tool, args, value)
    : kind === 'query' ? querySummary(tool, value)
    : kind === 'write' ? writeSummary(tool, args, value) : undefined
  if (!summary) return unknown
  if (typeof summary !== 'string') return row(summary.warning, 'warning')
  if (totals && (value.state === 'ready' || value.bytes !== undefined)) {
    if (typeof totals.failedItems === 'number' && totals.failedItems > 0 ||
        typeof totals.skippedItems === 'number' && totals.skippedItems > 0 ||
        typeof totals.includedItems === 'number' && typeof totals.totalItems === 'number' &&
        totals.includedItems < totals.totalItems) return partial
    if (fallback) return row(summary + '，部分文件清晰度降低', 'warning')
  }
  return row(summary)
}
