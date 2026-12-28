import { useEffect, useState, type ReactNode } from 'react'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../../src/shared/studio.ts'
import type { Friend, Message } from '../../../src/shared/team.ts'
import { api, describe, useAction, type Team } from '../team.ts'

export function messageAuthor(message: Message, peer: string, format: 'history' | 'preview' = 'history') {
  const ask = message.kind === 'ask'
  if (message.from !== peer) return ask ? '我' : '我的 Agent'
  if (format === 'preview') return ask ? '好友' : '对方 Agent'
  return ask ? '@' + peer : '@' + peer + ' 的 Agent'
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

export function TaskContent({ friend, id, children }: { friend: Friend; id: number; children: ReactNode }) {
  const { handle: peer, friendshipId } = friend
  const [question, setQuestion] = useState<Pick<Message, 'text' | 'createdAt'>>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void api('pendingQuestion', { peer, friendshipId, id }, controller.signal).then(data => {
      if (!controller.signal.aborted) setQuestion(data)
    }).catch(e => { if (!controller.signal.aborted) setError(describe(e)) })
    return () => controller.abort()
  }, [peer, friendshipId, id, attempt])

  if (error) return <div className="spark-stack spark-error" role="alert">{error}
    <Button size="sm" onClick={() => { setError(''); setAttempt(n => n + 1) }}>重试</Button>
  </div>
  if (!question) return <div className="spark-row" role="status"><StateDot state="ongoing" />正在加载消息</div>
  return <div className="spark-stack">
    <div className="spark-row spark-subtle">
      <span className="spark-grow">@{peer}</span>
      <MessageTime createdAt={question.createdAt} />
    </div>
    <div className="spark-question spark-message spark-scroll" dir="auto" tabIndex={0}>{question.text}</div>
    {children}
  </div>
}
