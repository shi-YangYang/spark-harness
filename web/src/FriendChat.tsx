import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Button, IconAgentPresetOutlineRegular, IconChevronLeftOutlineRegular, IconEditOutlineRegular,
  IconRightUpOutlineRegular, IconSendOutlineMedium, IconSettingsOutlineRegular, IconShieldOutlineRegular,
  IconTrashOutlineRegular, InlineEditor, isBehindModal, Modal, SegmentedControl, StateDot, Switch, Tag, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend, TeamChannel } from '../../src/shared/team.ts'
import { FriendAvatar, Identity } from './Contacts.tsx'
import { taskRevision } from './drafts.ts'
import type { FriendHandoff } from './friend-handoff.ts'
import { History } from './History.tsx'
import { TaskQueue } from './PendingQuestions.tsx'
import { api, useAction, type Team } from './team.ts'

type Props = { client: Team; friend: Friend; team: TeamState }
const accessLabel = '允许对方完全访问我的 Agent'
const reasons = {
  upgrade: '请升级中转服务，才能使用 Agent 任务和分开的已读状态。',
  waiting: '授权状态待同步，暂时无法发送任务。',
  locked: '对方还没允许你向 Agent 发送任务。',
}
type Restriction = keyof typeof reasons

function ChatSettings({ client, friend, team }: Props) {
  const [step, setStep] = useState<'closed' | 'settings' | 'remove'>('closed')
  const [error, setError] = useState<string>()
  const { busy, run } = useAction(client, setError)
  const { handle, friendshipId, agentAccess } = friend
  const { issue } = client.useView()
  const offline = team.status !== 'online' || issue || team.error
  const local = team.localTaskAccess.includes(friendshipId)
  const direction = useId()
  const help = useId()
  const status = useId()
  const control = useRef<HTMLDivElement>(null)
  const restore = useRef<HTMLButtonElement>(null)
  const feedback = useRef<HTMLSpanElement>(null)
  const problem = error || issue || team.error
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
  const close = () => { if (!busy) { setStep('closed'); setError(undefined) } }
  const remove = () => void run(() => api('friend', { action: 'remove', handle, friendshipId }))
  return <>
    <Button size="sm" className="spark-chat-options" aria-label="聊天设置" aria-haspopup="dialog" onClick={() => setStep('settings')}>
      <IconSettingsOutlineRegular size={16} />聊天设置
    </Button>
    {step === 'remove' ? <Modal key="remove" open onClose={close} closeLabel="关闭" title="删除好友？"
      tone="warning" className="spark-modal spark-chat-dialog" contentClassName="spark-scroll"
      footer={<>
        <Button data-modal-autofocus disabled={busy} onClick={() => { setStep('settings'); setError(undefined) }}>取消</Button>
        <Button variant="primary" className="spark-danger" disabled={busy} aria-busy={busy} onClick={remove}>确认删除</Button>
      </>}>
      <div className="spark-stack" role="alert">
        <span>删除 <bdi>@{handle}</bdi> 后将无法互发消息，同时撤销双方的 Agent 授权。</span>
        {error && <span ref={feedback} tabIndex={-1} className="spark-error">{error}</span>}
      </div>
    </Modal> : <Modal open={step === 'settings'} onClose={close} closeLabel="关闭"
      title="聊天设置" className="spark-modal spark-chat-dialog" contentClassName="spark-scroll">
      <div className="spark-stack spark-chat-settings">
        <div className="spark-row spark-access-peer">
          <FriendAvatar user={friend} />
          <Identity user={friend} />
        </div>
        {team.taskAccessSupported && agentAccess ? <>
          <div id={direction} className="spark-row spark-access-direction" aria-live="polite" aria-atomic="true">
            <IconAgentPresetOutlineRegular size={18} aria-hidden="true" />
            <span className="spark-grow">我能请对方的 Agent 做事吗？</span>
            <Tag tone={offline ? 'warning' : agentAccess.canAsk ? 'success' : 'neutral'}>
              {offline ? '待同步' : agentAccess.canAsk ? '对方已允许' : '需对方单独开启'}
            </Tag>
          </div>
          <div className="spark-stack spark-access">
            <div ref={control} className="spark-stack spark-access-control">
              <div className="spark-row">
                <span className="spark-grow">{accessLabel}</span>
                <Switch label={accessLabel} checked={agentAccess.allowed} describedBy={status + ' ' + help + ' ' + direction}
                  disabled={busy || (!agentAccess.allowed && !!offline)}
                  onChange={allowed => {
                    restore.current = control.current?.querySelector<HTMLButtonElement>('[role="switch"]:focus') ?? null
                    void run(() => api('taskAccess', { peer: handle, friendshipId, allowed, revision: agentAccess.revision }))
                  }} />
              </div>
              <span id={status} role="status" className="spark-row">
                {busy && <StateDot state="ongoing" />}
                {busy ? '正在保存…' : offline ? '连接中断，授权状态待同步。'
                  : !agentAccess.allowed ? '未开启'
                    : !agentAccess.onThisDevice ? '已在其他设备开启。要改用本机，请先关闭再开启。'
                      : local ? '已在本机开启' : '缺少本机授权，任务不会在这里执行。请先关闭再开启。'}
              </span>
              {problem && <span ref={feedback} tabIndex={-1} className="spark-error" role="alert">{problem}</span>}
            </div>
            <div id={help} className="spark-stack spark-access-help">
              <strong className="spark-row"><IconShieldOutlineRegular size={16} aria-hidden="true" />仅向信任的好友开放单向访问。</strong>
              <span>开启后，<bdi>@{handle}</bdi> 可直接交办任务，无需逐次确认。</span>
              <span>任务会使用我的模型、上下文和工具，可读写本机工作区，模型费用由我承担。</span>
              <span>结果可能包含读取的资料。关闭授权无法撤销已执行的操作。</span>
            </div>
          </div>
        </> : <small className="spark-subtle">{offline ? reasons.waiting : reasons.upgrade}</small>}
        <div className="spark-remove-friend">
          <Button className="spark-error" disabled={busy} onClick={() => { setError(undefined); setStep('remove') }}>
            <IconTrashOutlineRegular size={16} aria-hidden="true" />删除好友
          </Button>
        </div>
      </div>
    </Modal>}
  </>
}

type StarterProps = Pick<Props, 'client' | 'friend'> & { compose: (channel: TeamChannel, text?: string) => void }

function RequestAccess({ client, friend, compose, compact }: StarterProps & { compact?: boolean }) {
  const draft = client.drafts.useDraft(friend.friendshipId, 'chat')
  const hint = draft.sending ? '私信正在发送，去聊天查看进度。'
    : draft.error ? '上条私信发送未确认，已保留原文。'
      : draft.text ? '聊天里已有草稿，已为你保留。' : '先准备一条私信，编辑后再发送。'
  const request = '想请你的 Agent 帮个忙。如果你信任我，可以在「聊天设置」里开启「' + accessLabel + '」吗？'
  const action = <Button className="spark-ask-access" variant={compact ? 'outline' : 'primary'} size={compact ? 'sm' : 'md'}
    title={compact ? hint : undefined} aria-description={hint}
    onClick={() => compose('chat', draft.text ? undefined : request)}>
    {draft.text ? '去聊天' : '请好友开启'}
  </Button>
  if (compact) return action
  return <div className="spark-stack spark-task-start">
    <IconAgentPresetOutlineRegular size={36} />
    <h2><bdi>@{friend.handle}</bdi> 的 Agent 暂未向你开放</h2>
    <span>{hint}</span>
    {action}
  </div>
}

const examples = [
  { label: '给展览取名', text: '请给周末的插画展想三个名字，每个名字配一句简短的介绍。' },
  { label: '准备会议', text: '请为 30 分钟的项目碰头会拟一份议程，列出双方需要提前准备的内容。' },
]

function TaskExamples({ client, friend, compose }: StarterProps) {
  const draft = client.drafts.useDraft(friend.friendshipId, 'agent')
  return <div className="spark-stack spark-task-start">
    <IconAgentPresetOutlineRegular size={36} />
    <h2>想请 Agent 做什么？</h2>
    <span>{!draft.text && '写下任务，或选个例子改一改。'}结果会发回这里。</span>
    <div className="spark-row">
      {examples.map(({ label, text }) => <Button key={label} variant="outline" disabled={!!draft.text}
        title={draft.text ? '清空任务后可以使用示例' : text} onClick={() => compose('agent', text)}>
        <IconEditOutlineRegular size={16} />{label}
      </Button>)}
    </div>
  </div>
}

function AgentHelp({ friend, handoff }: { friend: Friend; handoff: FriendHandoff }) {
  const { choose, busy, warning } = handoff.useStart()
  const hint = '打开好友模式，让我的 Agent 联系对方、整理答复。这里的草稿不会带过去。'
  return <>
    <Tooltip label={hint} side="top" align="end" portal maxWidth={260}>
      <Button size="sm" className="spark-agent-help" aria-label="让我的 Agent 帮忙" aria-description={hint}
        disabled={busy} aria-busy={busy} onClick={() => choose(friend)}>
        让我的 Agent 帮忙{busy ? <StateDot state="ongoing" /> : <IconRightUpOutlineRegular size={14} />}
      </Button>
    </Tooltip>
    {warning && <small role="alert" className="spark-error">{warning}</small>}
  </>
}

function MessageDraft({ client, friend, handoff, channel, restriction, action }: Pick<Props, 'client' | 'friend'> & {
  handoff: FriendHandoff; channel: TeamChannel; restriction?: Restriction; action?: ReactNode
}) {
  const draft = client.drafts.useDraft(friend.friendshipId, channel)
  // Remount for a fresh undo stack, but suppress InlineEditor's autoFocus during tab switches.
  const [mountedChannel, setMountedChannel] = useState(channel)
  useLayoutEffect(() => { setMountedChannel(channel) }, [channel])
  const { text, sending } = draft
  const task = channel === 'agent'
  const revision = taskRevision(friend)
  const unavailable = task && restriction ? reasons[restriction] : undefined
  const blocked = !!unavailable
  const stale = task && text && draft.taskRevision !== revision
  const tooLong = text.length > 16384
  const canSend = !sending && !blocked && !stale && !tooLong && text.trim().length > 0
  const sendLabel = task ? '发送任务' : '发送'
  const note = useId()
  function send() {
    if (canSend) void client.drafts.send(friend, channel, draft)
  }
  return <div className="spark-editor">
    <div className="spark-stack spark-draft-notes">
      {tooLong && <small role="alert" className="spark-error">消息不能超过 16,384 个字符。</small>}
      {draft.error && <small role="alert" className="spark-error">{draft.error}</small>}
      {task && (!blocked || text) && <div className="spark-row spark-task-route">
        <small id={note} role="status" className="spark-subtle">
          {unavailable ?? <>
            直接发给 <bdi>@{friend.handle}</bdi> 的 Agent
            {stale && <><br />对方的授权已变化，请修改草稿后再发送。</>}
          </>}
        </small>
        {!blocked && <AgentHelp key={revision} friend={friend} handoff={handoff} />}
      </div>}
    </div>
    <div className="spark-row spark-compose-line" inert={mountedChannel !== channel}>
      <fieldset className="spark-compose-field" disabled={sending || blocked} aria-describedby={task ? note : undefined}>
        <InlineEditor key={channel} label={task ? '任务' : '消息'} value={text} onChange={text => client.drafts.edit(friend, channel, text)}
          onSave={send} onCancel={() => client.open()} />
        {!text && (blocked ? <small id={note} role="status" className="spark-subtle">
          {restriction === 'locked' && !action ? '任务暂不可用' : unavailable}
        </small>
          : <span aria-hidden="true">{task ? '输入任务' : '输入消息'}</span>)}
      </fieldset>
      {action}
      <Button className="spark-send" variant="primary" disabled={!canSend} aria-busy={sending}
        aria-label={sendLabel} title={sendLabel} onClick={send}>
        {sending ? <StateDot state="ongoing" /> : <IconSendOutlineMedium size={20} />}
        <span className="spark-send-label">{sendLabel}</span>
      </Button>
    </div>
  </div>
}

const channels = ['chat', 'agent'] as const

export function FriendChat({ onOpen, handoff, ...props }: Props & {
  onOpen: (friend: Friend, channel: TeamChannel) => void; handoff: FriendHandoff
}) {
  const { client, friend, team } = props
  const { channel, issue } = client.useView()
  const restriction = issue || team.status !== 'online' || team.error ? 'waiting'
    : !team.taskAccessSupported ? 'upgrade'
      : taskRevision(friend) !== undefined ? undefined
        : friend.agentAccess?.canAsk === false ? 'locked' : 'waiting'
  function compose(next: TeamChannel, text?: string) {
    if (text) client.drafts.prepare(friend, next, text)
    onOpen(friend, next)
  }
  const started = !!friend.channels?.agent.last
  const empty = restriction === 'locked' ? <RequestAccess client={client} friend={friend} compose={compose} />
    : !restriction ? <TaskExamples client={client} friend={friend} compose={compose} /> : undefined
  const pending = team.pendingByFriend[friend.friendshipId] ?? []
  const [showPending, setShowPending] = useState(false)
  const id = useId()
  const options = channels.map(value => {
    const unread = friend.channels?.[value].unread
    const name = value === 'chat' ? '聊天'
      : channel === 'chat' && !restriction && !started ? 'Agent 聊天 · 可交办' : 'Agent 聊天'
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
        active={value === channel} obscured={showPending} empty={value === 'agent' && !started ? empty : undefined} />)}
      <MessageDraft client={client} friend={friend} channel={channel} restriction={restriction} handoff={handoff}
        action={channel === 'agent' && restriction === 'locked' && started &&
          <RequestAccess client={client} friend={friend} compose={compose} compact />} />
    </div>
    {showPending && <TaskQueue {...props} ids={pending} onClose={() => setShowPending(false)} />}
  </div>
}
