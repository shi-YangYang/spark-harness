import { useEffect, useState, type ReactNode } from 'react'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend, Message } from '../../src/shared/team.ts'
import { api, describe, useAction, type Team } from './team.ts'

export function Answer({ client, team, friend, id }: {
  client: Team; team: TeamState; friend: Friend; id: number
}) {
  const { busy, run } = useAction(client)
  const question = { peer: friend.handle, friendshipId: friend.friendshipId, id }
  const resendId = team.resendIds[id]
  const stage = team.answerStage
  if (stage && team.answering.includes(id)) {
    const label = stage.phase === 'generating' ? '助手正在答复' : stage.phase === 'stopping' ? '正在停止答复'
      : resendId ? '正在重新发送' : '正在发送答复'
    return <div className="spark-row">
      <small className="spark-row" role="status"><StateDot state="ongoing" />{label}</small>
      {stage.phase === 'generating' && <Button variant="outline" size="sm" disabled={busy}
        title="只停止这次答复，已发起的调用仍可能计费"
        onClick={() => void run(() => api('cancelAnswer', { ...question, runId: stage.runId }))}>
        停止答复
      </Button>}
    </div>
  }
  if (!team.pending.includes(id)) return null
  const failure = team.failures[id]
  const stopped = team.stopped.includes(id)
  return <>
    {stopped && <small role="status" className="spark-subtle">答复已停止，已发起的调用仍可能计费。</small>}
    {failure && <small role="alert" className="spark-error">{failure}</small>}
    <Button variant="outline" size="sm" disabled={busy || team.answering.length > 0}
      title={resendId ? '只发送已生成的答复，不再调用模型' : '只将这条提问交给模型，答复直接发回好友，可能产生费用'}
      onClick={() => void run(() => api('answer', { ...question, resendId }))}>
      {resendId ? '重新发送' : failure || stopped ? '重试答复' : '让助手答复'}
    </Button>
  </>
}

const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

export function MessageTime({ createdAt }: { createdAt: number }) {
  return <time dateTime={new Date(createdAt).toISOString()}>{date.format(createdAt)}</time>
}

type QuestionRef = Pick<Message, 'id' | 'from' | 'to'>
export type QuestionLookup = { target: QuestionRef; cached?: Message }

export function matchesQuestion(item: Message, target: QuestionRef) {
  return item.kind === 'ask' && item.id === target.id && item.from === target.from && item.to === target.to
}

type QuestionSource =
  | { source: 'pending'; id: number; children: ReactNode }
  | ({ source: 'original'; children?: never } & QuestionLookup)

export function QuestionContent(props: QuestionSource & { friend: Friend }) {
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
      ? api('history', { peer, friendshipId, before: id + 1 }, controller.signal).then(({ messages }) => {
        const match = messages.find(item => matchesQuestion(item, target))
        if (!match) throw new Error('未找到原提问')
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
  if (!question) return <div className="spark-row" role="status"><StateDot state="ongoing" />正在加载提问</div>
  return <div className="spark-stack">
    <div className="spark-row spark-subtle">
      <span className="spark-grow">@{target?.from ?? peer}</span>
      <MessageTime createdAt={question.createdAt} />
    </div>
    <div className="spark-question spark-message spark-scroll" dir="auto" tabIndex={0}>{question.text}</div>
    {props.children}
  </div>
}
