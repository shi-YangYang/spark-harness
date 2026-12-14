import { useLayoutEffect, useRef, useState } from 'react'
import { Button, IconShareOutlineRegular, Modal, StateDot, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AssistantActionOwnerProps, ChatSnapshot, UseChat } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { Friend } from '../../src/shared/team.ts'
import { FriendChoices } from './FriendChoices.tsx'
import { SignInDialog } from './SignIn.tsx'
import { taskRevision } from './drafts.ts'
import type { Team } from './team.ts'

type Props = AssistantActionOwnerProps & { useChat: UseChat; client: Team; showFriends: () => void }
const label = '发给好友 Agent'

// Only the selected, completed assistant message's prose. No DOM, request,
// reasoning, tool result, attachment or neighboring turn enters a draft.
function prose({ timeline }: ChatSnapshot, messageId: Props['messageId']) {
  for (const turn of timeline.turns.values()) {
    const answer = turn.data.get('turn-tail')?.closing
    if (answer?.status === 'settled' && answer.finalNode.messageId === messageId) {
      return answer.blocks.flatMap(block => block.kind === 'text' ? [block.text] : []).join('')
    }
  }
  return ''
}

function Picker({ client, messageId, useChat, showFriends, close }: Props & { close: () => void }) {
  const text: string = useChat((snapshot: ChatSnapshot) => prose(snapshot, messageId))
  const { state, issue, retry } = client.useView()
  const team = state?.team
  const friends = team?.snapshot?.friends
  const [loginRelay, setLoginRelay] = useState<string>()
  const signingIn = team && !team.user && loginRelay === team.relay && !!text.trim()
  const [query, setQuery] = useState('')
  const [replace, setReplace] = useState<ReturnType<typeof client.drafts.share>>()
  const draft = client.drafts.useDraft(replace?.id, 'agent')
  const target = replace?.clientId === draft.clientId && friends?.find(friend => friend.friendshipId === replace.id)
  const replacing = !!target
  const step = useRef<HTMLDivElement>(null)
  // The team stream determines when to resume this answer, not the form response.
  useLayoutEffect(() => {
    if (loginRelay !== undefined && !signingIn) setLoginRelay(undefined)
  }, [loginRelay, signingIn])
  // Recover focus only if the previous step (sync, search or conflict) disappeared.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) step.current?.querySelector<HTMLElement>('[data-modal-autofocus]')?.focus()
  }, [replacing, team?.status, !!friends])

  function choose(friend?: Friend) {
    if (friend) {
      const conflict = client.drafts.share(friend, text, target ? replace?.clientId : undefined)
      if (conflict) return setReplace(conflict)
    }
    client.open(friend, friend ? 'agent' : 'chat')
    close()
    showFriends()
  }

  const warning = issue || team?.error
  const connection = warning && <div role="alert" className="spark-error">
    {warning} {retry && <Button size="sm" variant="outline" onClick={retry}>立即重试</Button>}
  </div>
  if (signingIn) return <SignInDialog relay={team.relay} connection={connection}
    onClose={() => setLoginRelay(undefined)} />

  function content() {
    if (issue) return connection
    if (!text.trim()) return <span role="alert">这条消息已不可用。</span>
    if (team && !team.user) return <>
      {connection || <span>登录后在这里选好友，不会自动发送。</span>}
      <Button variant="primary" data-modal-autofocus aria-haspopup="dialog"
        onClick={() => setLoginRelay(team.relay)}>登录团队</Button>
    </>
    if (!friends) return connection ||
      <span className="spark-row" role="status" data-modal-autofocus tabIndex={-1}><StateDot state="ongoing" />正在同步通讯录</span>
    if (!friends.length) return <>
      <span>暂无好友。添加好友后，再回来分享这条答复。</span>
      <Button variant="primary" onClick={() => choose()}>前往好友列表</Button>
    </>
    if (team.error || team.status !== 'online') return <span role="alert" data-modal-autofocus tabIndex={-1}>
      {team.error || '团队中转已离线，请稍后再试。'}
    </span>
    if (!team.taskAccessSupported) return <span role="alert">请升级中转服务后再使用 Agent 聊天。</span>
    if (target) {
      const changed = taskRevision(target) !== replace?.revision
      return <>
        {changed ? <span role="status">@{target.handle} 的授权已变化，原草稿已保留。</span>
          : <span>@{target.handle} 的 Agent 聊天已有草稿，要替换吗？{draft.sending && '替换不会撤回正在发送的任务。'}</span>}
        <div className="spark-row spark-replace-actions">
          <Button data-modal-autofocus onClick={() => setReplace(undefined)}>取消</Button>
          <Button variant="primary" disabled={changed} onClick={() => choose(target)}>替换草稿</Button>
        </div>
      </>
    }
    return <FriendChoices friends={friends} query={query} onQuery={setQuery}
      choice={(friend, locked) => ({
        label: '选择 @' + friend.handle,
        action: locked ? undefined : '选择',
        reason: locked ? '对方尚未授权' : undefined,
        onPick: locked ? undefined : () => choose(friend),
      })} />
  }

  return <Modal open title={label} closeLabel="关闭" onClose={close}
    className="spark-modal spark-people-dialog spark-choice-dialog" contentClassName="spark-scroll"
    description={!issue && text.trim() && friends?.length && !target
      ? '将这条答复放入所选好友的 Agent 聊天草稿，不会自动发送。' : undefined}>
    <div className="spark-stack" ref={step}>{content()}</div>
  </Modal>
}

export function Share(props: Props) {
  const [open, setOpen] = useState(false)
  return <>
    <Tooltip label={label} side="bottom" portal>
      <Button size="sm" className="spark-share" aria-label={label} data-action-ongoing={open || undefined}
        onClick={() => setOpen(true)}><IconShareOutlineRegular size={16} /></Button>
    </Tooltip>
    {open && <Picker {...props} close={() => setOpen(false)} />}
  </>
}
