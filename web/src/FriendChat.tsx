import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Button, IconAgentPresetOutlineRegular, IconChevronLeftOutlineRegular, IconEditOutlineRegular,
  IconRightUpOutlineRegular, IconSettingsOutlineRegular, IconShieldOutlineRegular,
  IconTrashOutlineRegular, InlineEditor, isBehindModal, Modal, StateDot, Switch, Tag, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend } from '../../src/shared/team.ts'
import { FriendAvatar, Identity } from './Contacts.tsx'
import { taskRevision } from './drafts.ts'
import type { FriendHandoff } from './friend-handoff.ts'
import { History } from './History.tsx'
import { TaskQueue } from './PendingQuestions.tsx'
import { api, useAction, type Team } from './team.ts'

type Props = { client: Team; friend: Friend; team: TeamState }
const accessLabel = '允许对方完全访问我的 Agent'
const reasons = {
  upgrade: '请升级中转服务后再使用 Agent 聊天。',
  waiting: '授权状态待同步，暂时无法发送消息。',
  locked: '对方暂未开放 Agent 聊天。',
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
        <span>删除 <bdi>@{handle}</bdi> 后将无法继续与彼此的 Agent 聊天，同时撤销双方的授权。</span>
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
            <span className="spark-grow">我能与对方的 Agent 聊天吗？</span>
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
              <span>开启后，<bdi>@{handle}</bdi> 可直接与我的 Agent 聊天并交办任务，无需逐次确认。</span>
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

const examples = [
  { label: '给展览取名', text: '请给周末的插画展想三个名字，每个名字配一句简短的介绍。' },
  { label: '准备会议', text: '请为 30 分钟的项目碰头会拟一份议程，列出双方需要提前准备的内容。' },
]

function Starters({ client, friend, onOpen }: Pick<Props, 'client' | 'friend'> & { onOpen: (friend: Friend) => void }) {
  const draft = client.drafts.useDraft(friend.friendshipId)
  function compose(text: string) {
    client.drafts.prepare(friend, text)
    onOpen(friend)
  }
  return <div className="spark-stack spark-task-start">
    <IconAgentPresetOutlineRegular size={36} />
    <h2>想聊点什么？</h2>
    <div className="spark-row">
      {examples.map(({ label, text }) => <Button key={label} variant="outline" disabled={!!draft.text}
        title={draft.text ? '清空草稿后可以使用示例' : text} onClick={() => compose(text)}>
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

function MessageDraft({ client, friend, handoff, restriction }: Pick<Props, 'client' | 'friend'> & {
  handoff: FriendHandoff; restriction?: Restriction
}) {
  const draft = client.drafts.useDraft(friend.friendshipId)
  const { text, sending } = draft
  const revision = taskRevision(friend)
  const stale = text && draft.taskRevision !== revision
  const tooLong = text.length > 16384
  const canSend = !sending && !restriction && !stale && !tooLong && text.trim().length > 0
  const noteId = useId()
  const note = restriction === 'locked'
    ? <>请 <bdi>@{friend.handle}</bdi> 在与你的「聊天设置」中开启「{accessLabel}」。</>
    : restriction ? reasons[restriction] : stale && '对方的授权已变化，请修改草稿后再发送。'
  const editor = useRef<HTMLDivElement>(null)
  const restore = useRef(false)
  function send() {
    if (!canSend) return
    restore.current = !!editor.current?.contains(document.activeElement)
    void client.drafts.send(friend, draft)
  }
  // Disabling the field during delivery can move focus to the body. Allow a
  // follow-up immediately, but don't steal focus from a dialog or another chat.
  useLayoutEffect(() => {
    if (sending || !restore.current) return
    restore.current = false
    const input = editor.current?.querySelector<HTMLTextAreaElement>('textarea:enabled')
    if (input && document.activeElement === document.body && !isBehindModal(input)) input.focus()
  }, [sending])
  return <div className="spark-editor" ref={editor}>
    <div className="spark-stack spark-draft-notes">
      {tooLong && <small role="alert" className="spark-error">消息不能超过 16,384 个字符。</small>}
      {draft.error && <small role="alert" className="spark-error">{draft.error}</small>}
      <div className="spark-row spark-task-route">
        {note && <small id={noteId} role="status" className="spark-subtle">{note}</small>}
        {!restriction && <AgentHelp key={revision} friend={friend} handoff={handoff} />}
      </div>
    </div>
    <fieldset className="spark-compose-field" disabled={sending || !!restriction} aria-describedby={note ? noteId : undefined}>
      <InlineEditor label="消息" value={text} onChange={text => client.drafts.edit(friend, text)}
        onSave={send} onCancel={() => client.open()} />
      {!text && <span aria-hidden="true">{restriction ? '暂时无法发送' : '输入消息'}</span>}
    </fieldset>
    <Button className="spark-send" variant="primary" disabled={!canSend} aria-busy={sending}
      aria-label="发送消息" title="发送消息" onClick={send}>
      {sending ? <StateDot state="ongoing" /> : (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M2 7.54 6.73 2.81Q8 1.1 9.27 2.81L14 7.54M8 2v13" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
      )}
      <span className="spark-send-label">发送消息</span>
    </Button>
  </div>
}

export function FriendChat({ onOpen, handoff, ...props }: Props & {
  onOpen: (friend: Friend) => void; handoff: FriendHandoff
}) {
  const { client, friend, team } = props
  const { issue } = client.useView()
  const restriction = issue || team.status !== 'online' || team.error ? 'waiting'
    : !team.taskAccessSupported ? 'upgrade'
      : taskRevision(friend) !== undefined ? undefined
        : friend.agentAccess?.canAsk === false ? 'locked' : 'waiting'
  const pending = team.pendingByFriend[friend.friendshipId] ?? []
  const [showPending, setShowPending] = useState(false)
  const empty = restriction ? <div className="spark-stack spark-task-start">
    <IconAgentPresetOutlineRegular size={36} />
    <h2>{restriction === 'locked' ? reasons.locked : '暂无消息'}</h2>
  </div> : <Starters client={client} friend={friend} onOpen={onOpen} />
  return <div className="spark-chat">
    <header className="spark-row">
      <Button size="sm" aria-label="返回好友列表" title="返回好友列表" onClick={() => client.open()}>
        <IconChevronLeftOutlineRegular size={16} />
      </Button>
      <FriendAvatar user={friend} />
      <Identity user={friend} compact agent />
      {pending.length > 0 && <span className="spark-row spark-chat-status">
        <Button size="sm" variant="outline" className="spark-pending" aria-haspopup="dialog"
          onClick={() => setShowPending(true)}>任务队列 {pending.length}</Button>
      </span>}
      <ChatSettings {...props} />
    </header>
    <div className="spark-chat-panel">
      <History {...props} obscured={showPending} empty={empty} />
      <MessageDraft client={client} friend={friend} restriction={restriction} handoff={handoff} />
    </div>
    {showPending && <TaskQueue {...props} ids={pending} onClose={() => setShowPending(false)} />}
  </div>
}
