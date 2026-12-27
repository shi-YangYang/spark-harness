import { createContext, useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import { Button, IconShieldOutlineRegular, Modal, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../../src/shared/studio.ts'
import type { User } from '../../../src/shared/team.ts'
import { api, describe, type Team } from '../team.ts'
import { incomingId, type Review } from './access.ts'
import { FriendAvatar, Identity } from './FriendIdentity.tsx'

export const LocalModelSetup = createContext<(() => void) | undefined>(undefined)

export function AccessPeer({ user }: { user: User }) {
  return <div className="spark-row spark-access-peer" tabIndex={-1} data-modal-autofocus>
    <FriendAvatar user={user} />
    <Identity user={user} />
  </div>
}

export function AccessRisk({ handle, id }: { handle: string; id: string }) {
  return <div id={id} className="spark-stack spark-access-help">
    <strong className="spark-row"><IconShieldOutlineRegular size={16} aria-hidden="true" />只授予信任的好友完全访问权限</strong>
    <span>单向授权后，<bdi>@{handle}</bdi> 可直接给我的 Agent 交办任务，无需逐次确认。</span>
    <span>任务会使用我的模型、上下文和工具，可读写本机工作区，模型费用由我承担。回复可能包含读取的资料。</span>
    <span>可随时撤销访问，但无法撤销已执行的操作。</span>
  </div>
}

export function ModelSetup({ id, open, busy }: { id: string; open: () => void; busy: boolean }) {
  return <span className="spark-row spark-access-setup">
    <span id={id} className="spark-grow">本机默认模型未配置</span>
    <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" aria-describedby={id}
      disabled={busy} onClick={open}>去配置模型</Button>
  </span>
}

// Approval is a decision about the displayed request, not a toggle bound to
// whichever request (or grant) happens to be live when the button is clicked.
export function AccessDecision({ client, team, review, onClose }: {
  client: Team; team: TeamState; review: Review; onClose: (handled: boolean) => void
}) {
  const { friendshipId, handle: peer, revision, requestId } = review
  const [login] = useState(team.friendSummaries?.revision)
  const friend = team.snapshot?.friends.find(f => f.friendshipId === friendshipId)
  const current = team.taskAccessSupported && team.friendSummaries?.revision === login &&
    friend?.handle === peer && friend.agentAccess?.revision === revision && incomingId(friend) === requestId
  const issue = client.useValue(view => view.issue) || team.error
  const online = !issue && team.status === 'online'
  const setup = useContext(LocalModelSetup)
  const hint = useId()
  const risk = useId()
  const [busy, setBusy] = useState<'approve' | 'decline'>()
  const [error, setError] = useState<string>()
  const feedback = useRef<HTMLSpanElement>(null)
  const saving = useRef(false)
  useLayoutEffect(() => {
    if (error) feedback.current?.focus()
  }, [error])

  async function decide(action: 'approve' | 'decline') {
    const view = client.snapshot()
    if (saving.current || !current || !online || view.issue || view.state?.team !== team) return
    saving.current = true
    setBusy(action)
    setError(undefined)
    const target = { peer, friendshipId, revision, requestId }
    try {
      if (action === 'approve') await api('taskAccess', { ...target, allowed: true })
      else await api('accessRequest', { ...target, action }, AbortSignal.timeout(10000))
      onClose(true)
    } catch (reason) {
      saving.current = false
      setBusy(undefined)
      setError(describe(reason))
    }
  }

  return <Modal open title="访问申请" closeLabel="关闭" onClose={() => { if (!saving.current) onClose(false) }}
    className="spark-modal spark-chat-dialog" contentClassName="spark-scroll">
    <div className="spark-stack spark-access-review">
      <AccessPeer user={review} />
      {current || busy ? <>
        <AccessRisk id={risk} handle={peer} />
        {setup && online && <ModelSetup id={hint} open={setup} busy={!!busy} />}
      </> : <span role="status">这条申请已处理或失效。</span>}
      {(error || !online) && <span ref={feedback} role="alert" tabIndex={-1} className="spark-error">
        {error || issue || '重新连接后可处理申请。'}
      </span>}
      {(current || busy) && <div className="spark-row spark-decision-actions">
        <Button variant="outline" disabled={!!busy || !online} aria-busy={busy === 'decline'}
          onClick={() => void decide('decline')}>{busy === 'decline' && <StateDot state="ongoing" />}拒绝</Button>
        <Button variant="primary" disabled={!!busy || !online} aria-busy={busy === 'approve'}
          aria-describedby={setup && online ? risk + ' ' + hint : risk}
          onClick={() => void decide('approve')}>{busy === 'approve' && <StateDot state="ongoing" />}允许访问</Button>
      </div>}
    </div>
  </Modal>
}
