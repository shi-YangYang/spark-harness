import { useLayoutEffect, useRef, useState } from 'react'
import { Button, IconShareOutlineRegular, Modal, StateDot, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AssistantActionOwnerProps, ChatSnapshot, UseChat } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { Friend } from '../../../src/shared/team.ts'
import { FriendChoices } from './FriendChoices.tsx'
import { SignInDialog } from './SignIn.tsx'
import { appendIssue, taskRevision, type ShareConflict, type ShareDecision } from './drafts.ts'
import type { Team } from '../team.ts'

type Props = AssistantActionOwnerProps & { useChat: UseChat; client: Team; showFriends: () => void }
const label = '发给好友 Agent'
const warnings = {
  sending: '替换不会撤回正在发送的消息。',
  unconfirmed: '原消息发送未确认，不能追加。',
  empty: '原草稿只有空白，不能追加。',
  stale: '原草稿的授权已变化，不能追加。',
  tooLong: '追加后会超过 16,384 个字符。',
}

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
  const view = client.useView()
  const { state, issue, retry } = view
  const team = state?.team
  const friends = team?.snapshot?.friends
  const [loginRelay, setLoginRelay] = useState<string>()
  const signingIn = team && !team.user && loginRelay === team.relay && !!text.trim()
  const [query, setQuery] = useState('')
  const [conflict, setConflict] = useState<ShareConflict>()
  const draft = client.drafts.useDraft(conflict?.id)
  const target = conflict?.clientId === draft.clientId && friends?.find(friend => friend.friendshipId === conflict.id)
  const step = useRef<HTMLDivElement>(null)
  // The team stream determines when to resume this answer, not the form response.
  useLayoutEffect(() => {
    if (loginRelay !== undefined && !signingIn) setLoginRelay(undefined)
  }, [loginRelay, signingIn])
  // Recover focus only if the previous step (sync, search or conflict) disappeared.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) step.current?.querySelector<HTMLElement>('[data-modal-autofocus]')?.focus()
  }, [!!target, team?.status, !!friends])

  function choose(friend?: Friend, decision?: ShareDecision) {
    if (client.snapshot() !== view) return
    if (friend) {
      const result = client.drafts.share(friend, text, decision)
      if (result !== 'shared') return setConflict(result)
    }
    client.open(friend)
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
        onClick={() => setLoginRelay(team.relay)}>登录 Spark</Button>
    </>
    if (!friends) return connection ||
      <span className="spark-row" role="status" data-modal-autofocus tabIndex={-1}><StateDot state="ongoing" />正在同步通讯录</span>
    if (!friends.length) return <>
      <span>暂无好友。添加好友后，再回来分享这条答复。</span>
      <Button variant="primary" onClick={() => choose()}>前往好友列表</Button>
    </>
    if (team.error || team.status !== 'online') return <span role="alert" data-modal-autofocus tabIndex={-1}>
      {team.error || '连接已断开，请稍后再试。'}
    </span>
    if (!team.taskAccessSupported) return <span role="alert">请联系管理员升级服务后再使用 Agent 聊天。</span>
    if (target && conflict) {
      const changed = taskRevision(target) !== conflict.revision
      const reason = appendIssue(draft, conflict.revision, text)
      const canAppend = !changed && !reason
      return <>
        {changed ? <span role="status">@{target.handle} 的授权已变化，原草稿已保留。</span>
          : <span>@{target.handle} 的 Agent 聊天已有草稿。{reason ? warnings[reason] : '追加会保留原文，把答复另起一段。'}</span>}
        <div className="spark-row spark-replace-actions">
          <Button data-modal-autofocus onClick={() => setConflict(undefined)}>取消</Button>
          <Button variant={canAppend ? 'outline' : 'primary'} disabled={changed}
            onClick={() => choose(target, { ...conflict, action: 'replace' })}>替换草稿</Button>
          {canAppend && <Button variant="primary"
            onClick={() => choose(target, { ...conflict, action: 'append' })}>追加到草稿</Button>}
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
    {open && <Picker key={props.messageId} {...props} close={() => setOpen(false)} />}
  </>
}
