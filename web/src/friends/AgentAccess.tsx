import { useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Button, IconChevronDownOutlineRegular,
  IconShieldOutlineRegular, IconTrashOutlineRegular, isBehindModal, Modal, StateDot, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../../src/shared/studio.ts'
import type { Friend } from '../../../src/shared/team.ts'
import { reviewOf, type Review } from './access.ts'
import { AccessDecision, AccessPeer, AccessRisk, LocalModelSetup, ModelSetup } from './AccessDecision.tsx'
import { FriendAvatar, Identity } from './FriendIdentity.tsx'
import { api, useAction, type Team } from '../team.ts'

type Props = { client: Team; friend: Friend; team: TeamState }
const accessLabel = '允许对方完全访问我的 Agent'
export const reasons = {
  upgrade: '请联系管理员升级服务后再使用 Agent 聊天。',
  waiting: '授权状态待同步',
}

export function useAccessConnection(client: Team, team: TeamState) {
  const problem = client.useValue(view => view.issue) || team.error
  return { problem, online: !problem && team.status === 'online' }
}

function device(team: TeamState, friend: Friend) {
  if (!friend.agentAccess?.onThisDevice) {
    return { local: false, label: '其他设备', detail: '已在其他设备开启。要改用本机，请先关闭再开启。' }
  }
  return team.localTaskAccess.includes(friend.friendshipId)
    ? { local: true, label: '本机', detail: '已在本机开启' }
    : { local: false, label: '缺少本机授权', detail: '缺少本机授权，任务不会在这里执行。请先关闭再开启。' }
}

type AccountProps = Pick<Props, 'client' | 'team'> & { online: boolean }

export function FriendSummaries({ client, team, online }: AccountProps) {
  const [error, setError] = useState<string>()
  const { busy, run } = useAction(client, setError)
  const choice = team.friendSummaries
  const description = useId()
  const label = '好友模式带入本机 DSH 摘要'
  return <section className="spark-stack spark-access-control">
    <div className="spark-row">
      <span className="spark-grow">{label}</span>
      <Switch label={label} describedBy={description} checked={!!choice?.enabled}
        disabled={!choice || busy || (!choice.enabled && !online)}
        onChange={enabled => {
          if (choice) void run(() => api('setFriendSummaries', { enabled, ifMatch: choice.revision }, AbortSignal.timeout(10_000)))
        }} />
    </div>
    <span id={description} className="spark-subtle">仅你发起新的好友模式会话时读取一次。摘要可能含私人信息，会保存在会话中并交给你的模型，不自动发给好友。退出登录或重启后关闭。</span>
    {error && <span role="alert" className="spark-error">{error}</span>}
  </section>
}

export function AccountAccess({ client, team, online }: AccountProps) {
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState<string>()
  const summary = useRef<HTMLButtonElement>(null)
  const friends = team.snapshot?.friends
  const granted = team.taskAccessSupported && friends
    ? friends.filter(friend => friend.agentAccess?.allowed).sort((a, b) => a.handle.localeCompare(b.handle))
    : undefined
  // A revocation removes the row, not the settings dialog. A new friendship must never inherit it.
  const selected = friends?.find(friend => friend.friendshipId === editing)
  const count = !granted ? online && friends ? '需升级服务' : '待同步'
    : online ? '已授权 ' + granted.length + ' 人' : '上次 ' + granted.length + ' 人 · 待同步'
  useLayoutEffect(() => {
    if (editing && !selected) setEditing(undefined)
    const button = summary.current
    // If the original row disappeared, the host restores focus to the underlying modal.
    if (!selected && button && button.closest('[role="dialog"]') === document.activeElement) button.focus()
  }, [editing, selected])
  useLayoutEffect(() => {
    if (expanded) summary.current?.scrollIntoView({ block: 'start' })
  }, [expanded])

  return <div className="spark-stack spark-grants">
    <Button ref={summary} aria-expanded={expanded} aria-label="管理 Agent 访问" aria-description={count}
      onClick={() => setExpanded(!expanded)}>
      <IconShieldOutlineRegular size={16} aria-hidden="true" />
      <span className="spark-grow">管理 Agent 访问</span>
      <span className="spark-subtle" aria-live="polite">{count}</span>
      <IconChevronDownOutlineRegular size={14} aria-hidden="true" />
    </Button>
    {expanded && <div className="spark-stack" role="region" aria-label="我已授权的好友">
      <small className="spark-subtle">{!granted ? online && friends ? reasons.upgrade : '授权状态待同步。'
        : !online ? '授权状态待同步，仅显示上次同步的记录。'
          : granted.length ? '我已向以下好友开放 Agent：' : '尚未授权好友。可在对应好友的「聊天设置」中开启。'}</small>
      {granted?.map(friend => {
        const status = online ? device(team, friend).label : '待同步'
        return <div key={friend.friendshipId} className="spark-row spark-grant" role="group" aria-label={'@' + friend.handle}>
          <FriendAvatar user={friend} />
          <Identity user={friend} />
          <div className="spark-stack">
            <span className="spark-subtle">{status}</span>
            <Button size="sm" aria-label={'@' + friend.handle + ' 的聊天设置'} aria-description={status}
              aria-haspopup="dialog" onClick={() => setEditing(friend.friendshipId)}>聊天设置</Button>
          </div>
        </div>
      })}
    </div>}
    {selected && <ChatSettings key={selected.friendshipId} client={client} team={team} friend={selected}
      onClose={() => setEditing(undefined)} />}
  </div>
}

export function DraftLossWarning({ client, friendshipId }: { client: Team; friendshipId?: string }) {
  const statuses = client.drafts.useStatuses()
  const delivery = '未收到回执的消息可能已送达，也可能稍后送达。'
  if (friendshipId !== undefined) {
    const status = statuses.get(friendshipId)
    return status ? <span>此会话的草稿也会被清除。{status !== 'draft' && delivery}</span> : null
  }
  if (!statuses.size) return null
  const pending = [...statuses.values()].some(status => status !== 'draft')
  return <span role="status">退出后将清除本页 {statuses.size} 个会话的草稿。{pending && delivery}</span>
}

export function ChatSettings({ client, friend, team, onClose }: Props & { onClose: () => void }) {
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string>()
  const { busy, run } = useAction(client, setError)
  const { handle, friendshipId, agentAccess } = friend
  const { problem: connection, online } = useAccessConnection(client, team)
  const openModels = useContext(LocalModelSetup)
  const grant = agentAccess?.allowed ? device(team, friend) : undefined
  const setup = online && (!grant || grant.local) ? openModels : undefined
  const incoming = reviewOf(friend)
  const [review, setReview] = useState<Review>()
  const help = useId()
  const status = useId()
  const modelHint = useId()
  const control = useRef<HTMLDivElement>(null)
  const restore = useRef<HTMLButtonElement>(null)
  const feedback = useRef<HTMLSpanElement>(null)
  const problem = error || connection
  useLayoutEffect(() => {
    if (busy) return
    const toggle = restore.current
    restore.current = null
    if (error) {
      feedback.current?.focus({ preventScroll: true })
      feedback.current?.scrollIntoView({ block: 'nearest' })
    } else if (toggle?.isConnected && !toggle.disabled && document.activeElement === document.body && !isBehindModal(toggle)) {
      // Disabling the native button during the save can drop focus onto the document.
      toggle.focus()
    }
  }, [busy, error])
  const close = () => { if (!busy) onClose() }
  const remove = () => void run(() => api('friend', { action: 'remove', handle, friendshipId }))
  if (review) return <AccessDecision client={client} team={team} review={review}
    onClose={handled => handled ? onClose() : setReview(undefined)} />
  return removing ? <Modal key="remove" open onClose={close} closeLabel="关闭" title="删除好友？"
    tone="warning" className="spark-modal spark-chat-dialog" contentClassName="spark-scroll"
    footer={<>
      <Button data-modal-autofocus disabled={busy} onClick={() => { setRemoving(false); setError(undefined) }}>取消</Button>
      <Button variant="primary" className="spark-danger" disabled={busy} aria-busy={busy} onClick={remove}>确认删除</Button>
    </>}>
    <div className="spark-stack" role="alert">
      <span>删除 <bdi>@{handle}</bdi> 后将无法继续与彼此的 Agent 聊天，同时撤销双方的授权。</span>
      <DraftLossWarning client={client} friendshipId={friendshipId} />
      {error && <span ref={feedback} tabIndex={-1} className="spark-error">{error}</span>}
    </div>
  </Modal> : <Modal open onClose={close} closeLabel="关闭"
    title="聊天设置" className="spark-modal spark-chat-dialog" contentClassName="spark-scroll">
    <div className="spark-stack spark-chat-settings">
      <AccessPeer user={friend} />
      {team.taskAccessSupported && agentAccess ? incoming ? <div className="spark-row spark-review-link">
        <span className="spark-grow">申请访问我的 Agent</span>
        <Button variant="outline" onClick={() => setReview(incoming)}>处理访问申请</Button>
      </div> : <div className="spark-stack spark-access">
          <AccessRisk id={help} handle={handle} />
          <div ref={control} className="spark-stack spark-access-control">
            <div className="spark-row">
              <span className="spark-grow">{accessLabel}</span>
              <Switch label={accessLabel} checked={agentAccess.allowed}
                describedBy={[status, setup && modelHint, help].filter(Boolean).join(' ')}
                disabled={busy || (!agentAccess.allowed && !online)}
                onChange={allowed => {
                  const view = client.snapshot()
                  if (view.state?.team !== team || (allowed && (view.issue || !online || friend.accessRequest?.incoming))) return
                  restore.current = control.current?.querySelector<HTMLButtonElement>('[role="switch"]:focus') ?? null
                  void run(() => api('taskAccess', { peer: handle, friendshipId, allowed, revision: agentAccess.revision }))
                }} />
            </div>
            <span id={status} role="status" className="spark-row">
              {busy && <StateDot state="ongoing" />}
              {busy ? '正在保存…' : !online ? '连接中断，授权状态待同步。' : grant?.detail}
            </span>
            {setup && <ModelSetup id={modelHint} open={setup} busy={busy} />}
            {problem && <span ref={feedback} tabIndex={-1} className="spark-error" role="alert">{problem}</span>}
          </div>
        </div> : <small className="spark-subtle">{!online ? reasons.waiting : reasons.upgrade}</small>}
      <div className="spark-remove-friend">
        <Button className="spark-error" disabled={busy} onClick={() => { setError(undefined); setRemoving(true) }}>
          <IconTrashOutlineRegular size={16} aria-hidden="true" />删除好友
        </Button>
      </div>
    </div>
  </Modal>
}
