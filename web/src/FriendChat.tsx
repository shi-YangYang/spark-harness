import { useId, useLayoutEffect, useState } from 'react'
import {
  Button, IconChevronLeftOutlineRegular, IconEllipsisOutlineRegular, InlineEditor, Modal, SegmentedControl, StateDot, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend, TeamChannel } from '../../src/shared/team.ts'
import { FriendAvatar, Identity } from './Contacts.tsx'
import { taskRevision } from './drafts.ts'
import { History } from './History.tsx'
import { TaskQueue } from './PendingQuestions.tsx'
import { api, useAction, type Team } from './team.ts'

type Props = { client: Team; friend: Friend; team: TeamState }
const accessLabel = '允许对方完全访问我的 Agent'
const upgrade = '请升级中转服务，才能使用 Agent 任务和分开的已读状态。'

function ChatSettings({ client, friend, team }: Props) {
  const [step, setStep] = useState<'closed' | 'settings' | 'remove'>('closed')
  const [error, setError] = useState<string>()
  const { busy, run } = useAction(client, setError)
  const { handle, friendshipId, agentAccess } = friend
  const { issue } = client.useView()
  const offline = team.status !== 'online' || issue
  const local = team.localTaskAccess.includes(friendshipId)
  const help = useId()
  const close = () => { if (!busy) { setStep('closed'); setError(undefined) } }
  const remove = () => void run(() => api('friend', { action: 'remove', handle, friendshipId }))
  return <>
    <Button size="sm" aria-label="聊天设置" title="聊天设置" aria-haspopup="dialog" onClick={() => setStep('settings')}>
      <IconEllipsisOutlineRegular size={18} />
    </Button>
    {step === 'remove' ? <Modal key="remove" open onClose={close} closeLabel="关闭" title="删除好友？"
      tone="warning" className="spark-modal spark-chat-dialog" contentClassName="spark-scroll"
      footer={<>
        <Button data-modal-autofocus disabled={busy} onClick={() => { setStep('settings'); setError(undefined) }}>取消</Button>
        <Button variant="primary" className="spark-danger" disabled={busy} onClick={remove}>确认删除</Button>
      </>}>
      <div className="spark-stack" role="alert">
        删除 @{handle} 后将无法互发消息，同时撤销双方的 Agent 授权。
        {error && <span className="spark-error">{error}</span>}
      </div>
    </Modal> : <Modal open={step === 'settings'} onClose={close} closeLabel="关闭"
      title="聊天设置" className="spark-modal spark-chat-dialog" contentClassName="spark-scroll">
      <div className="spark-stack">
        <Identity user={friend} />
        {team.taskAccessSupported && agentAccess ? <>
          <div className="spark-row">
            <span className="spark-grow">{accessLabel}</span>
            <Switch label={accessLabel} checked={agentAccess.allowed} describedBy={help}
              disabled={busy || (!agentAccess.allowed && !!(offline || team.error))}
              onChange={allowed => void run(() => api('taskAccess', {
                peer: handle, friendshipId, allowed, revision: agentAccess.revision,
              }))} />
          </div>
          <div id={help} className="spark-stack spark-access">
            <span role="status">{busy ? '正在保存…' : offline ? '连接中断，授权状态待同步。'
              : !agentAccess.allowed ? '未开启。此开关不改变对方给我的权限。'
                : !agentAccess.onThisDevice ? '已在其他设备开启。如需改用本机，请先关闭再开启。'
                  : local ? '已在本机开启。' : '缺少本机授权，任务不会在这里执行。请先关闭再开启。'}</span>
            <span>仅授权信任的好友。开启后，<bdi>@{handle}</bdi> 可以直接交办任务，使用我的模型、上下文和工具读写本机工作区，可能产生费用。</span>
            <span>结果可能包含读取的内容。关闭授权无法撤销已执行的操作。</span>
          </div>
        </> : <small className="spark-subtle">{upgrade}</small>}
        {error && <span className="spark-error" role="alert">{error}</span>}
        <Button className="spark-error" disabled={busy} onClick={() => { setError(undefined); setStep('remove') }}>删除好友</Button>
      </div>
    </Modal>}
  </>
}

function MessageDraft({ client, friend, team, channel }: Props & { channel: TeamChannel }) {
  const { issue } = client.useView()
  const draft = client.drafts.useDraft(friend.friendshipId, channel)
  // Remount for a fresh undo stack, but suppress InlineEditor's autoFocus during tab switches.
  const [mountedChannel, setMountedChannel] = useState(channel)
  useLayoutEffect(() => { setMountedChannel(channel) }, [channel])
  const { text, sending } = draft
  const task = channel === 'agent'
  const revision = taskRevision(friend)
  const unavailable = !task ? undefined
    : !team.taskAccessSupported ? upgrade
      : issue || team.status !== 'online' || team.error ? '连接恢复后才能发送任务。'
        : revision === undefined ? '对方尚未授权访问其 Agent。' : undefined
  const blocked = !!unavailable
  const stale = task && text && draft.taskRevision !== revision
  const tooLong = text.length > 16384
  const canSend = !sending && !blocked && !stale && !tooLong && text.trim().length > 0
  const note = useId()
  function send() {
    if (canSend) void client.drafts.send(friend, channel, draft)
  }
  return <fieldset disabled={sending || blocked} className="spark-editor" aria-describedby={task ? note : undefined}>
    <div className="spark-stack spark-draft-notes">
      {tooLong && <small role="alert" className="spark-error">消息不能超过 16,384 个字符。</small>}
      {draft.error && <small role="alert" className="spark-error">{draft.error}</small>}
      {task && (!blocked || text) && <small id={note} role="status" className="spark-subtle">
        {unavailable ?? (stale ? '对方的授权已变化，请修改草稿后再发送。'
          : <>发给 <bdi>@{friend.handle}</bdi> 的 Agent</>)}
      </small>}
    </div>
    <div className="spark-row spark-compose-line" inert={mountedChannel !== channel}>
      <div className="spark-compose-field">
        <InlineEditor key={channel} label={task ? '任务' : '消息'} value={text} onChange={text => client.drafts.edit(friend, channel, text)}
          onSave={send} onCancel={() => client.open()} />
        {!text && (blocked ? <small id={note} role="status" className="spark-subtle">{unavailable}</small>
          : <span aria-hidden="true">{task ? '输入任务' : '输入消息'}</span>)}
      </div>
      <Button variant="primary" disabled={!canSend} aria-busy={sending} onClick={send}>
        {sending && <StateDot state="ongoing" />}{task ? '发送任务' : '发送'}
      </Button>
    </div>
  </fieldset>
}

const channels = ['chat', 'agent'] as const

export function FriendChat(props: Props) {
  const { client, friend, team } = props
  const { channel } = client.useView()
  const pending = team.pendingByFriend[friend.friendshipId] ?? []
  const [showPending, setShowPending] = useState(false)
  const id = useId()
  const options = channels.map(value => {
    const unread = friend.channels?.[value].unread
    const name = value === 'chat' ? '聊天' : 'Agent 聊天'
    const title = unread ? name + ' ' + unread + ' 条未读' : undefined
    return { value, label: title ?? name, title }
  })
  return <div className="spark-chat">
    <header className="spark-row">
      <Button size="sm" aria-label="返回好友列表" title="返回好友列表" onClick={() => client.open()}>
        <IconChevronLeftOutlineRegular size={16} />
      </Button>
      <FriendAvatar user={friend} />
      <Identity user={friend} compact />
      {channel === 'agent' && pending.length > 0 && <span className="spark-row spark-chat-status">
        <Button size="sm" variant="outline" className="spark-pending" aria-haspopup="dialog"
          onClick={() => setShowPending(true)}>任务队列 {pending.length}</Button>
      </span>}
      <ChatSettings {...props} />
      <div className="spark-channels">
        <SegmentedControl id={id} options={options} label="会话类型" value={channel}
          onChange={next => client.open(friend, next)} />
      </div>
    </header>
    <div className="spark-chat-panel" role="tabpanel" id={id + '-' + channel + '-panel'} aria-labelledby={id + '-' + channel}>
      {channels.map(value => <History key={value} {...props} channel={value}
        active={value === channel} obscured={showPending} />)}
      <MessageDraft {...props} channel={channel} />
    </div>
    {showPending && <TaskQueue {...props} ids={pending} onClose={() => setShowPending(false)} />}
  </div>
}
