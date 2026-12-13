import { useState } from 'react'
import {
  Button, IconChevronLeftOutlineRegular, IconEllipsisOutlineRegular, InlineEditor, Modal, Pill, Switch, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend } from '../../src/shared/team.ts'
import { Identity } from './Contacts.tsx'
import { History } from './History.tsx'
import { PendingQuestions } from './PendingQuestions.tsx'
import { api, useAction, type Team, type Draft } from './team.ts'

type Props = { client: Team; friend: Friend }
type Step = 'closed' | 'settings' | 'consent' | 'remove'

function ChatSettings({ client, friend, enabled, model }: Props & { enabled: boolean; model: string }) {
  const [step, setStep] = useState<Step>('closed')
  const { busy, run } = useAction(client)
  const { handle, friendshipId } = friend
  const toggle = (next: boolean) => void run(async () => {
    await api('auto', { peer: handle, friendshipId, enabled: next })
    setStep('settings')
  })
  const remove = () => void run(() => api('friend', { action: 'remove', handle, friendshipId }))
  const confirm = step === 'consent' || step === 'remove'
  return <>
    <Button size="sm" aria-label="聊天设置" title="聊天设置" onClick={() => setStep('settings')}>
      <IconEllipsisOutlineRegular size={18} />
    </Button>
    <Modal open={step !== 'closed'} onClose={() => setStep('closed')} closeLabel="关闭"
      title="聊天设置" className="spark-modal" contentClassName="spark-scroll"
      footer={confirm ? <>
        <Button disabled={busy} onClick={() => setStep('settings')}>取消</Button>
        <Button variant="primary" className={step === 'remove' ? 'spark-danger' : undefined}
          disabled={busy} onClick={step === 'remove' ? remove : () => toggle(true)}>
          {step === 'remove' ? '确认删除' : '确认开启'}
        </Button>
      </> : undefined}>
      <div className="spark-stack">
        <Identity user={friend} />
        <div className="spark-row">
          <span className="spark-grow">自动答复</span>
          <Switch label="自动答复" checked={enabled} disabled={busy || confirm}
            onChange={next => next ? setStep('consent') : toggle(false)} />
        </div>
        <small className="spark-subtle">只答复这位好友新发来的「问助手」提问，不答复普通私信。</small>
        {step === 'consent' && <div role="alert">
          本机在线时，@{handle} 的新提问由我的 Harness 答复，使用当前模型（{model}）、个人偏好和预设工具。答复直接发回好友，可能产生费用；请只授权可信好友。
        </div>}
        {step === 'remove' && <div role="alert">删除 @{handle} 后将无法互发消息，同时撤销自动答复授权。</div>}
        {!confirm && <Button className="spark-error" disabled={busy} onClick={() => setStep('remove')}>删除好友</Button>}
      </div>
    </Modal>
  </>
}

const empty: Draft = { text: '', kind: 'text', clientId: '' }

function MessageDraft({ client, friend }: Props) {
  const { friendshipId, handle: peer } = friend
  const [draft, setDraft] = useState(() => client.drafts.get(friendshipId) ?? empty)
  const { busy, run } = useAction(client)
  const { text, kind, clientId } = draft
  const asking = kind === 'ask'
  const tooLong = text.length > 16384
  const canSend = !busy && !tooLong && text.trim().length > 0
  function edit(next: Partial<Draft>) {
    const updated = { ...draft, ...next, clientId: crypto.randomUUID() }
    client.drafts.set(friendshipId, updated)
    setDraft(updated)
  }
  function send() {
    if (!canSend) return
    // Retry the same unedited draft with its original id after an unknown outcome.
    void run(async () => {
      await api('send', { peer, friendshipId, text, kind, clientId })
      if (client.drafts.get(friendshipId) !== draft) return
      client.drafts.delete(friendshipId)
      setDraft(empty)
    })
  }
  return <fieldset disabled={busy} className="spark-editor">
    <div className="spark-row" role="group" aria-label="消息类型">
      <Pill active={!asking} aria-pressed={!asking} onClick={() => edit({ kind: 'text' })}>私信</Pill>
      <Pill active={asking} aria-pressed={asking} onClick={() => edit({ kind: 'ask' })}>问助手</Pill>
    </div>
    {draft.shared && <small className="spark-subtle">这是个人助手的答复草稿，请核对后点击发送。</small>}
    {asking && <small className="spark-subtle">好友和对方的助手都能看到这条提问。</small>}
    {tooLong && <small role="alert" className="spark-error">消息不能超过 16,384 个字符。</small>}
    <div className="spark-row">
      <InlineEditor label="消息" value={text} onChange={text => edit({ text })}
        onSave={() => { if (!draft.shared) send() }} onCancel={() => client.open()} />
      <Button variant="primary" disabled={!canSend} onClick={send}>发送</Button>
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
