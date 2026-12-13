import { useState } from 'react'
import {
  Button, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular, Modal,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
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
  return <Modal open headless title="待答提问" onClose={onClose} className="spark-modal spark-questions">
    <header className="spark-row">
      <h2 className="spark-grow">待答提问</h2>
      {ids.length > 1 && <>
        <Button aria-label="上一条" title="上一条" disabled={index === 0} onClick={() => select(ids[index - 1])}>
          <IconChevronLeftOutlineRegular size={16} />
        </Button>
        <span className="spark-subtle" role="status">{index + 1} / {ids.length}</span>
        <Button aria-label="下一条" title="下一条" disabled={index === ids.length - 1} onClick={() => select(ids[index + 1])}>
          <IconChevronRightOutlineRegular size={16} />
        </Button>
      </>}
      <Button data-modal-autofocus aria-label="关闭" onClick={onClose}><IconCloseOutlineRegular size={16} /></Button>
    </header>
    {id ? <QuestionContent key={id} source="pending" friend={props.friend} id={id}>
      {!props.team.resendIds[id] && <small className="spark-subtle">
        当前模型（{props.model}）将参考我的个人偏好和此前问答，不调用工具。答复直接发回好友，可能产生费用。
      </small>}
      <Answer client={props.client} team={props.team} friend={props.friend} id={id} />
    </QuestionContent> : <span role="status">暂无待答提问</span>}
  </Modal>
}
