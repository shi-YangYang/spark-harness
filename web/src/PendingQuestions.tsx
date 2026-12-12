import { useEffect, useState } from 'react'
import { Button, Modal, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { StudioApi, TeamState } from '../../src/shared/studio.ts'
import type { Friend } from '../../src/shared/team.ts'
import { Answer, MessageTime } from './History.tsx'
import { api, describe, type Team } from './team.ts'

type Props = { client: Team; friend: Friend; team: TeamState; model: string }

function Question({ client, team, friend, model, id }: Props & { id: number }) {
  const { handle: peer, friendshipId } = friend
  const [question, setQuestion] = useState<StudioApi['pendingQuestion'][1]>()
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
  if (!question) return <div className="spark-row" role="status"><StateDot state="ongoing" />正在加载提问</div>
  return <div className="spark-stack">
    <div className="spark-row spark-subtle">
      <span className="spark-grow">@{peer}</span>
      <MessageTime createdAt={question.createdAt} />
    </div>
    <div className="spark-question spark-message spark-scroll" dir="auto" tabIndex={0}>{question.text}</div>
    <small className="spark-subtle">仅将这条提问和好友账号交给 {model}，答复直接发回好友，可能产生费用。</small>
    <Answer client={client} team={team} friend={friend} id={id} />
  </div>
}

export function PendingQuestions({ ids, onClose, ...props }: Props & { ids: number[]; onClose: () => void }) {
  // Keep the current question across new arrivals. If it was answered, show the oldest remaining one.
  const [selected, select] = useState(ids[0])
  const index = Math.max(0, ids.indexOf(selected))
  const id = ids[index]
  return <Modal open title="待答提问" closeLabel="关闭" onClose={onClose}
    className="spark-modal" contentClassName="spark-scroll"
    footer={ids.length > 1 ? <>
      <span className="spark-grow spark-subtle" role="status">{index + 1} / {ids.length}</span>
      <Button size="sm" disabled={index === 0} onClick={() => select(ids[index - 1])}>上一条</Button>
      <Button size="sm" disabled={index === ids.length - 1} onClick={() => select(ids[index + 1])}>下一条</Button>
    </> : undefined}>
    {id ? <Question key={id} {...props} id={id} /> : <span role="status">暂无待答提问</span>}
  </Modal>
}
