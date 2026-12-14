import { useEffect, useState, type ReactNode } from 'react'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend, Message } from '../../src/shared/team.ts'
import { api, describe, useAction, type Team } from './team.ts'

export function agentLabel(message: Message, friend: Friend) {
  const own = message.from !== friend.handle
  if (message.kind === 'ask') return own ? '发给对方的 Agent' : '发给我的 Agent'
  return own ? '我的 Agent' : '对方的 Agent'
}

export function TaskProgress({ client, team, friend, id }: {
  client: Team; team: TeamState; friend: Friend; id: number
}) {
  const { busy, run } = useAction(client)
  const task = { peer: friend.handle, friendshipId: friend.friendshipId, id }
  const resendId = team.resendIds[id]
  const stage = team.answerStage
  if (stage && team.answering.includes(id)) {
    const label = stage.phase === 'generating' ? '正在执行' : stage.phase === 'stopping' ? '正在停止'
      : resendId ? '正在重发结果' : '正在发送结果'
    return <div className="spark-row">
      <small className="spark-row" role="status"><StateDot state="ongoing" />{label}</small>
      {stage.phase === 'generating' && <Button variant="outline" size="sm" disabled={busy}
        title="只停止这次任务，不撤销已发生的操作和费用"
        onClick={() => void run(() => api('cancelAnswer', { ...task, runId: stage.runId }))}>
        停止任务
      </Button>}
    </div>
  }
  if (team.stopped.includes(id)) {
    return <small role="status" className="spark-subtle">任务已停止，已发生的操作和费用无法撤销。</small>
  }
  const failure = team.failures[id]
  if (failure) return <>
    <small role="alert" className="spark-error">{failure}</small>
    {resendId && <Button variant="outline" size="sm" disabled={busy || team.answering.length > 0}
      title="只发送原结果，不会再次执行任务"
      onClick={() => void run(() => api('answer', { ...task, resendId }))}>重发结果</Button>}
  </>
  return team.pending.includes(id) ? <small role="status" className="spark-subtle">排队中</small> : null
}

const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' })
const fullDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' })
const datedClock = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

// Group by adjacent messages, not clock buckets. A task and a result have
// different authors even when they came from the same side of the conversation.
export function messageStamp(message: Message, previous?: Message) {
  const when = new Date(message.createdAt)
  const newDay = !previous || new Date(previous.createdAt).toDateString() !== when.toDateString()
  const separate = newDay || message.createdAt - previous.createdAt >= 5 * 60_000
  const showDate = newDay && (previous || when.toDateString() !== new Date().toDateString())
  return {
    joined: !separate && message.from === previous.from && message.kind === previous.kind,
    iso: when.toISOString(), exact: fullDate.format(when),
    divider: separate ? (showDate ? datedClock : clock).format(when) : undefined,
  }
}

export function MessageTime({ createdAt, compact }: { createdAt: number; compact?: boolean }) {
  const when = new Date(createdAt)
  const format = !compact ? date : when.toDateString() === new Date().toDateString() ? clock : day
  return <time dateTime={when.toISOString()} title={fullDate.format(when)}>{format.format(when)}</time>
}

type TaskRef = Pick<Message, 'id' | 'from' | 'to'>
export type TaskLookup = { target: TaskRef; cached?: Message }

export function matchesTask(item: Message, target: TaskRef) {
  return item.kind === 'ask' && item.id === target.id && item.from === target.from && item.to === target.to
}

type TaskSource =
  | { source: 'pending'; id: number; children: ReactNode }
  | ({ source: 'original'; children?: never } & TaskLookup)

export function TaskContent(props: TaskSource & { friend: Friend }) {
  const { handle: peer, friendshipId } = props.friend
  const target = props.source === 'original' ? props.target : undefined
  const cached = props.source === 'original' ? props.cached : undefined
  const id = props.source === 'pending' ? props.id : props.target.id
  const [fetched, setFetched] = useState<Pick<Message, 'text' | 'createdAt'>>()
  const question = cached ?? fetched
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (cached) return
    const controller = new AbortController()
    // History has an exclusive upper bound. Keep the lookup separate from the conversation's read cursor.
    const request = target
      ? api('history', { peer, friendshipId, channel: 'agent', before: id + 1 }, controller.signal).then(({ messages }) => {
        const match = messages.find(item => matchesTask(item, target))
        if (!match) throw new Error('未找到原任务')
        return match
      })
      : api('pendingQuestion', { peer, friendshipId, id }, controller.signal)
    void request.then(data => {
      if (!controller.signal.aborted) setFetched(data)
    }).catch(e => { if (!controller.signal.aborted) setError(describe(e)) })
    return () => controller.abort()
  }, [peer, friendshipId, id, target, cached, attempt])

  if (error) return <div className="spark-stack spark-error" role="alert">{error}
    <Button size="sm" onClick={() => { setError(''); setAttempt(n => n + 1) }}>重试</Button>
  </div>
  if (!question) return <div className="spark-row" role="status"><StateDot state="ongoing" />正在加载任务</div>
  return <TaskDetail author={'@' + (target?.from ?? peer)} message={question}>{props.children}</TaskDetail>
}

export function TaskDetail({ author, message, children }: {
  author: string; message: Pick<Message, 'text' | 'createdAt'>; children?: ReactNode
}) {
  return <div className="spark-stack">
    <div className="spark-row spark-subtle">
      <span className="spark-grow">{author}</span>
      <MessageTime createdAt={message.createdAt} />
    </div>
    <div className="spark-question spark-message spark-scroll" dir="auto" tabIndex={0}>{message.text}</div>
    {children}
  </div>
}
