import { useState } from 'react'
import { Button, IconShareOutlineRegular, Modal, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AssistantActionOwnerProps, ChatSnapshot, UseChat } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { Friend } from '../../src/shared/team.ts'
import { Identity } from './Contacts.tsx'
import { canAsk } from './drafts.ts'
import type { Team } from './team.ts'

type Props = AssistantActionOwnerProps & { useChat: UseChat; client: Team; showFriends: () => void }
const label = '发给好友助手'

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
  const { state, issue } = client.useView()
  const friends = state?.team.snapshot?.friends
  const [replace, setReplace] = useState<{ id: string; clientId: string }>()
  const draft = client.drafts.useDraft(replace?.id)
  const target = replace?.clientId === draft.clientId && friends?.find(friend => friend.friendshipId === replace.id)

  function choose(friend?: Friend) {
    if (friend) {
      const conflict = client.drafts.share(friend.friendshipId, text, target ? replace?.clientId : undefined)
      if (conflict) return setReplace(conflict)
    }
    client.open(friend)
    close()
    showFriends()
  }

  return <Modal open title={label} closeLabel="关闭" onClose={close}
    className="spark-modal" contentClassName="spark-scroll"
    description="仅将这条答复放入草稿。核对后点击发送，好友和对方的助手才能看到。">
    <div className="spark-stack">
      {issue ? <span role="alert">{issue}</span>
        : !text.trim() ? <span role="alert">这条消息已不可用。</span>
          : target ? <>
            {canAsk(target) ? <span>@{target.handle} 的聊天中已有草稿，要替换吗？</span>
              : <span role="status">@{target.handle} 已关闭 Agent 聊天，原草稿已保留。</span>}
            <div className="spark-row">
              <Button onClick={() => setReplace(undefined)}>取消</Button>
              <Button variant="primary" disabled={!canAsk(target)} onClick={() => choose(target)}>替换草稿</Button>
            </div>
          </> : friends?.length ? friends.map(friend =>
            <Button key={friend.friendshipId} className="spark-contact"
              aria-description={!canAsk(friend) ? '已关闭 Agent 聊天' : undefined}
              aria-label={'选择 @' + friend.handle} disabled={!canAsk(friend)} onClick={() => choose(friend)}>
              <Identity user={friend} />
              {!canAsk(friend) && <small className="spark-subtle">已关闭 Agent 聊天</small>}
            </Button>) : <Button onClick={() => choose()}>前往好友，{state?.team.user ? '添加好友' : '登录团队'}</Button>}
    </div>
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
