import { useId, useState } from 'react'
import {
  Button, IconChevronLeftOutlineRegular, IconEllipsisOutlineRegular, InlineEditor, Modal, Pill, StateDot, Switch, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend } from '../../src/shared/team.ts'
import { FriendAvatar, Identity } from './Contacts.tsx'
import { canAsk } from './drafts.ts'
import { History } from './History.tsx'
import { PendingQuestions } from './PendingQuestions.tsx'
import { api, useAction, type Team } from './team.ts'

type Props = { client: Team; friend: Friend }
type Step = 'closed' | 'settings' | 'remove' | { action: 'consent' | 'block'; revision?: number }
const accessLabel = '允许对方与我的 Agent 聊天'

function ChatSettings({ client, friend, enabled, model }: Props & { enabled: boolean; model: string }) {
  const [dialog, setStep] = useState<Step>('closed')
  const { busy, run } = useAction(client)
  const { handle, friendshipId, agentAccess } = friend
  const revision = agentAccess?.revision
  // A second device may revoke and reopen while this confirmation is still on screen.
  const step = typeof dialog !== 'object' ? dialog : dialog.revision === revision ? dialog.action : 'changed'
  const help = useId()
  const update = (setting: 'auto' | 'agentAccess', value: boolean) => void run(async () => {
    const target = { peer: handle, friendshipId, revision }
    if (setting === 'auto') await api('auto', { ...target, enabled: value })
    else await api('agentAccess', { ...target, allowed: value })
    setStep(current => current === 'closed' ? 'closed' : 'settings')
  })
  const remove = () => void run(() => api('friend', { action: 'remove', handle, friendshipId }))
  const confirm = step === 'consent' || step === 'block' || step === 'remove'
  return <>
    <Button size="sm" aria-label="聊天设置" title="聊天设置" onClick={() => setStep('settings')}>
      <IconEllipsisOutlineRegular size={18} />
    </Button>
    {confirm ? <Modal key="confirm" open onClose={() => setStep('closed')} closeLabel="关闭"
      title={step === 'remove' ? '删除好友？' : step === 'block' ? '关闭 Agent 聊天？' : '开启自动答复？'}
      tone="warning" className="spark-modal spark-chat-dialog" contentClassName="spark-scroll"
      footer={<>
        <Button data-modal-autofocus disabled={busy} onClick={() => setStep('settings')}>取消</Button>
        <Button variant="primary" className={step === 'consent' ? undefined : 'spark-danger'}
          disabled={busy} onClick={step === 'remove' ? remove
            : step === 'block' ? () => update('agentAccess', false) : () => update('auto', true)}>
          {step === 'remove' ? '确认删除' : step === 'block' ? '确认关闭' : '确认开启'}
        </Button>
      </>}>
      <div className="spark-stack" role="alert">
        {step === 'block' && <>关闭后，@{handle} 的待答提问将失效，自动答复授权也会撤销。已发送的消息会保留。</>}
        {step === 'consent' && <>
          本机在线时，@{handle} 的新提问由当前模型（{model}）按我的个人偏好和此前问答直接回复。只聊天，不调用工具。可能产生费用，请只授权可信好友。
        </>}
        {step === 'remove' && <>删除 @{handle} 后将无法互发消息，同时撤销自动答复授权。</>}
      </div>
    </Modal> : <Modal open={step !== 'closed'} onClose={() => setStep('closed')} closeLabel="关闭"
      title="聊天设置" className="spark-modal spark-chat-dialog" contentClassName="spark-scroll">
      <div className="spark-stack">
        {step === 'changed' && !busy && <div role="alert">聊天权限已变更，请重新选择。</div>}
        <Identity user={friend} />
        {agentAccess ? <>
          <div className="spark-row">
            <span className="spark-grow">{accessLabel}</span>
            <Switch label={accessLabel} checked={agentAccess.allowed} disabled={busy} describedBy={help}
              onChange={next => next ? update('agentAccess', true) : setStep({ action: 'block', revision })} />
          </div>
          <small className="spark-subtle" id={help}>{agentAccess.allowed
            ? '不影响私信，也不会改变对方为我设置的权限。'
            : '对方仍可发私信。重新允许后，新提问需要我逐条确认。'}</small>
        </> : <small className="spark-subtle">请升级中转服务，以管理 Agent 聊天权限。</small>}
        <div className="spark-row">
          <span className="spark-grow">自动答复</span>
          <Switch label="自动答复" checked={enabled} disabled={busy || agentAccess?.allowed === false}
            onChange={next => next ? setStep({ action: 'consent', revision }) : update('auto', false)} />
        </div>
        {agentAccess?.allowed !== false && <small className="spark-subtle">{enabled
          ? '只自动答复这位好友的新提问，不答复私信。' : '默认由我逐条确认是否答复。'}</small>}
        <Button className="spark-error" disabled={busy} onClick={() => setStep('remove')}>删除好友</Button>
      </div>
    </Modal>}
  </>
}

function MessageDraft({ client, friend }: Props) {
  const { friendshipId } = friend
  const draft = client.drafts.useDraft(friendshipId)
  const { text, kind, sending } = draft
  const asking = kind === 'ask'
  const blocked = !canAsk(friend)
  const tooLong = text.length > 16384
  const canSend = !sending && !(asking && blocked) && !tooLong && text.trim().length > 0
  function send() {
    if (canSend) void client.drafts.send(friend, draft)
  }
  return <fieldset disabled={sending} className="spark-editor">
    <div className="spark-row" role="group" aria-label="消息类型">
      <Pill active={!asking} aria-pressed={!asking} onClick={() => client.drafts.edit(friendshipId, { kind: 'text' })}>私信</Pill>
      <Pill active={asking} aria-pressed={asking} disabled={blocked}
        onClick={() => client.drafts.edit(friendshipId, { kind: 'ask' })}>问助手</Pill>
    </div>
    <div className="spark-stack spark-draft-notes">
      {tooLong && <small role="alert" className="spark-error">消息不能超过 16,384 个字符。</small>}
      {draft.error && <small role="alert" className="spark-error">{draft.error}</small>}
      {draft.shared && <small className="spark-subtle">发给 <bdi>@{friend.handle}</bdi> 的答复草稿，请核对后点击发送。</small>}
      {blocked ? <small role="status" className="spark-subtle">对方已关闭 Agent 聊天，仍可发送私信。</small>
        : asking && <small className="spark-subtle">好友和对方的助手都能看到这条提问。</small>}
    </div>
    <div className="spark-row spark-compose-line">
      <InlineEditor label="消息" value={text} onChange={text => client.drafts.edit(friendshipId, { text })}
        onSave={() => { if (!draft.shared) send() }} onCancel={() => client.open()} />
      <Button variant="primary" disabled={!canSend} aria-busy={sending} onClick={send}>
        {sending && <StateDot state="ongoing" />}发送
      </Button>
    </div>
  </fieldset>
}

export function FriendChat({ client, friend, team, model }: Props & { team: TeamState; model: string }) {
  const enabled = team.auto.includes(friend.friendshipId)
  const pending = team.pendingByFriend[friend.friendshipId] ?? []
  const [showPending, setShowPending] = useState(false)
  return <div className="spark-chat">
    <header className="spark-row">
      <Button size="sm" aria-label="返回好友列表" title="返回好友列表" onClick={() => client.open()}>
        <IconChevronLeftOutlineRegular size={16} />
      </Button>
      <FriendAvatar user={friend} />
      <Identity user={friend} />
      {(enabled || pending.length > 0) && <span className="spark-row spark-chat-status">
        {enabled && <Tag tone="info">自动答复</Tag>}
        {pending.length > 0 && <Button size="sm" variant="outline" className="spark-pending" aria-haspopup="dialog"
          onClick={() => setShowPending(true)}>{pending.length} 条待答</Button>}
      </span>}
      <ChatSettings client={client} friend={friend} enabled={enabled} model={model} />
    </header>
    <History client={client} team={team} friend={friend} obscured={showPending} />
    <MessageDraft client={client} friend={friend} />
    {showPending && <PendingQuestions client={client} team={team} friend={friend} model={model}
      ids={pending} onClose={() => setShowPending(false)} />}
  </div>
}
