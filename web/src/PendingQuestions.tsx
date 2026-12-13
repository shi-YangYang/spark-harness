import { useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend } from '../../src/shared/team.ts'
import { Answer, QuestionContent } from './MessageParts.tsx'
import type { Team } from './team.ts'

type Props = { client: Team; friend: Friend; team: TeamState; model: string }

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
    {id ? <QuestionContent key={id} source="pending" friend={props.friend} id={id}>
      {!props.team.resendIds[id] && <small className="spark-subtle">
        由我的 Harness 使用当前模型（{props.model}）、个人偏好和预设工具处理这条提问。答复直接发回好友，可能产生费用。
      </small>}
      <Answer client={props.client} team={props.team} friend={props.friend} id={id} />
    </QuestionContent> : <span role="status">暂无待答提问</span>}
  </Modal>
}
