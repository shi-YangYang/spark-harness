import type { StartedToolCall, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { User } from '../../../../src/shared/team.ts'

type Stage =
  | { phase: 'preparing' }
  | { phase: 'start'; block: Pick<StartedToolCall, 'argsRaw'> }
  | { phase: 'result'; block: Pick<ToolResultNode, 'call' | 'content' | 'error' | 'isError' | 'meta'> }

type ListedFriend = User & { canAsk?: boolean }
type Progress = {
  title: string
  tone?: 'warning' | 'error'
  taskId?: number
  note?: string
  friends?: ListedFriend[]
  question?: string
  reply?: string
}

function fields(raw?: string): Record<string, unknown> | undefined {
  if (!raw) return
  try {
    const value = JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    // A truncated record is still inspectable, but not a receipt.
  }
}

function taskId(id: unknown): number | undefined {
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return id
}

function validHandle(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9_-]{3,32}$/.test(value)
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function listedFriends(value: unknown) {
  if (!Array.isArray(value)) return
  const friends: ListedFriend[] = []
  for (const entry of value) {
    const { handle, displayName, canAsk } = entry ?? {}
    if (!validHandle(handle) || !hasText(displayName)) return
    friends.push({ handle, displayName, ...(typeof canAsk === 'boolean' ? { canAsk } : {}) })
  }
  return friends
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
  const handle = validHandle(args?.handle) ? args.handle : undefined
  const agent = handle ? '@' + handle + ' 的 Agent' : '好友的 Agent'
  const action = list ? '查看好友' : ask ? (handle ? '联系 ' : '联系') + agent : '查收回复'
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
  if (!receipt) return unknown
  if (receipt.status === 'denied') return { title: action + ' · 请求未获受理', tone: 'warning' }
  if (!args || stage.block.call?.name !== tool) return unknown
  if (list) {
    const friends = receipt.status === 'ok' && listedFriends(receipt.friends)
    if (!friends) return unknown
    return friends.length ? { title: '已查看好友 · ' + friends.length + ' 位', friends }
      : { title: '已查看好友 · 0 位', note: '暂无好友。' }
  }

  const subject = ask ? ' · ' + agent : ''
  if (receipt.status === 'unknown' || receipt.status === 'unconfirmed') {
    return { title: '任务是否送达尚未确认' + subject, tone: 'warning' }
  }
  const id = taskId(receipt.id)
  // Only an omitted id requests the latest reply. Invalid input must not silently select it.
  if (!id || (!ask && 'id' in args && taskId(args.id) !== id)) return unknown
  const question = ask && handle && hasText(args.text) ? args.text : undefined
  if (ask && !question) return unknown
  const note = '收到的回复会显示在「Agent 聊天」里。'
  switch (receipt.status) {
    case 'answered':
      if (!hasText(receipt.text)) return unknown
      return { title: '已收到回复' + subject, taskId: id, question, reply: receipt.text }
    case 'pending':
      return { title: (ask ? '任务已提交，' : '') + '暂未收到回复' + subject, taskId: id, question, note }
    case 'sent':
      return { title: '任务已提交，结果待确认' + subject, taskId: id, question, note }
    case 'revoked':
      return { title: '本次任务的授权已失效' + subject, taskId: id, question, tone: 'warning' }
    default:
      return unknown
  }
}
