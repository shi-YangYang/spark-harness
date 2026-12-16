import type { StartedToolCall, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'

type Stage =
  | { phase: 'preparing' }
  | { phase: 'start'; block: Pick<StartedToolCall, 'argsRaw'> }
  | { phase: 'result'; block: Pick<ToolResultNode, 'call' | 'content' | 'error' | 'isError' | 'meta'> }

type Progress = { title: string; tone?: 'warning' | 'error'; taskId?: number; note?: string }

function fields(raw?: string): Record<string, unknown> {
  if (!raw) return {}
  try {
    const value = JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    // A truncated record is still inspectable, but not a receipt.
  }
  return {}
}

function taskId(id: unknown): number | undefined {
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return id
}

export function friendToolInput(stage: Stage) {
  if (stage.phase === 'start') return stage.block.argsRaw
  if (stage.phase === 'result') return stage.block.call?.argsRaw
}

/** Only the dispatched arguments and the tool's single JSON envelope can label a row. */
export function friendToolProgress(tool: string, stage: Stage): Progress {
  const list = tool === 'list_friends'
  const ask = tool === 'ask_friend_agent'
  const args = fields(friendToolInput(stage))
  const handle = typeof args.handle === 'string' && /^[a-z0-9_-]{3,32}$/.test(args.handle) ? args.handle : undefined
  const agent = handle ? '@' + handle + ' 的 Agent' : '好友的 Agent'
  const requested = tool === 'get_friend_reply' ? taskId(args.id) : undefined
  const action = list ? '查看好友' : ask ? (handle ? '联系 ' : '联系') + agent
    : requested ? '查收任务 #' + requested + ' 的回复' : '查收回复'
  if (stage.phase !== 'result') return { title: (stage.phase === 'preparing' ? '准备' : '正在') + action }

  const { content, isError, error, meta } = stage.block
  if (error?.code === 'interrupted' || (meta && typeof meta === 'object' && 'stopped' in meta && meta.stopped === true)) {
    return ask ? { title: '已停止等待 · ' + agent, tone: 'warning', note: '停止等待不会撤回已提交的任务。' }
      : { title: '已停止' + action, tone: 'warning' }
  }
  if (isError || error) return { title: action + ' · 操作出错', tone: 'error' }

  const part = content?.length === 1 ? content[0] : undefined
  const receipt = fields(part?.type === 'text' ? part.text : undefined)
  const unknown: Progress = { title: action + ' · 结果未知', tone: 'warning' }
  if (receipt.status === 'denied') return { title: action + ' · 请求未获受理', tone: 'warning' }
  if (list) return receipt.status === 'ok' && Array.isArray(receipt.friends)
    ? { title: '已查看好友 · ' + receipt.friends.length + ' 位' } : unknown

  if (receipt.status === 'unknown' || receipt.status === 'unconfirmed') {
    return { title: '任务是否送达尚未确认' + (ask ? ' · ' + agent : ''), tone: 'warning' }
  }
  const id = taskId(receipt.id)
  if (!id || (requested && requested !== id)) return unknown
  const subject = ask ? agent : '任务 #' + id
  const note = '收到的回复会显示在「Agent 聊天」里。'
  switch (receipt.status) {
    case 'answered':
      if (typeof receipt.text !== 'string' || !receipt.text.trim()) return unknown
      return { title: '已收到回复 · ' + subject, taskId: id }
    case 'pending':
      return { title: (ask ? '任务已提交，' : '') + '暂未收到回复 · ' + subject, taskId: id, note }
    case 'sent':
      return { title: '任务已提交，结果待确认 · ' + subject, taskId: id, note }
    case 'revoked':
      return { title: '本次任务的授权已失效 · ' + subject, taskId: id, tone: 'warning' }
    default:
      return unknown
  }
}
