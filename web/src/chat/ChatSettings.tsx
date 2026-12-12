import { useState } from 'react'
import { Ellipsis, Trash2 } from 'lucide-react'
import type { Friend } from '../../../src/shared/team.ts'
import { api } from '../api.ts'
import { Avatar, Button, Modal, Switch, useAction } from '../ui.tsx'

type Step = 'closed' | 'open' | 'autopilot' | 'remove'

export function ChatSettings({ friend, enabled }: { friend: Friend; enabled: boolean }) {
  const [step, setStep] = useState<Step>('closed')
  const { busy, perform } = useAction()
  const { handle, friendshipId } = friend
  const toggle = (next: boolean) => void perform(async () => {
    await api('auto', { peer: handle, friendshipId, enabled: next })
    setStep('open')
  }, next ? '已为这位好友开启自动答复' : '已关闭自动答复')
  const remove = () => void perform(() => api('friend', { action: 'remove', handle }), '已删除好友')

  return <>
    <Button variant="ghost" size="icon" aria-label="聊天设置" title="聊天设置" onClick={() => setStep('open')}>
      <Ellipsis />
    </Button>
    {step !== 'closed' && <Modal title="聊天设置" onClose={() => setStep('closed')}>
      <div className="chat-settings stack">
        <div className="flex account-full">
          <Avatar large user={friend} />
          <div className="grow identity">
            <div className="truncate">{friend.displayName}</div><small className="truncate">@{handle}</small>
          </div>
        </div>
        <Switch label="自动答复" checked={enabled} disabled={busy || step !== 'open'}
          description="仅对这位好友新发来的「问助手」消息生效，不答复普通私信。"
          onChange={next => next ? setStep('autopilot') : toggle(false)} />
        {step === 'autopilot' && <div className="prompt">
          <p>开启后，本机助手会将 @{handle} 的新提问交给你配置的模型，并直接发回结果。工作台在线时生效，可能产生费用。</p>
          <p>每次只使用这条提问，不提供个人历史、工作区或工具。</p>
          <div className="modal-actions">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setStep('open')}>取消</Button>
            <Button size="sm" disabled={busy} onClick={() => toggle(true)}>确认开启</Button>
          </div>
        </div>}
        {step === 'remove' ? <div className="prompt">
          <p>确认删除 @{handle}？你们将无法继续互发消息，自动答复授权也会撤销。</p>
          <div className="modal-actions">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setStep('open')}>取消</Button>
            <Button size="sm" variant="danger" disabled={busy} onClick={remove}>确认删除</Button>
          </div>
        </div> :
          <Button disabled={busy || step !== 'open'} className="remove" variant="ghost"
            onClick={() => setStep('remove')}><Trash2 />删除好友</Button>}
      </div>
    </Modal>}
  </>
}
