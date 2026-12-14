import { useRef } from 'react'
import { Button, IconNewChatOutlineRegular, isBehindModal, StateDot, Tag, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Friend, TeamChannel } from '../../src/shared/team.ts'
import { Contacts } from './Contacts.tsx'
import { SignIn } from './SignIn.tsx'
import { FriendChat } from './FriendChat.tsx'
import type { FriendHandoff } from './friend-handoff.ts'
import type { Team } from './team.ts'

export function Unread({ client, wide }: { client: Team; wide: boolean }) {
  const snapshot = client.useView().state?.team.snapshot
  if (!snapshot) return null
  const count = snapshot.friends.reduce((n, friend) => n + friend.unread, snapshot.incoming.length)
  if (!count) return null
  return wide ? <Tag tone="info">{count}</Tag> : <StateDot state="warning" size={7} />
}

export function Friends({ client, handoff }: { client: Team; handoff: FriendHandoff }) {
  const { state, issue, retry, selected, channel, alert } = client.useView()
  const pages = useRef<HTMLDivElement>(null)
  const team = state?.team
  const friend = team?.snapshot?.friends.find(f => f.friendshipId === selected)
  function enter(target: Friend, next: TeamChannel) {
    client.open(target, next)
    // A tab switch temporarily makes the editor inert. Only an explicit
    // directory or draft action moves focus after that layout update.
    queueMicrotask(() => {
      const chat = pages.current?.querySelector<HTMLElement>('.spark-chat')
      if (!chat || isBehindModal(chat)) return
      const control = chat.querySelector<HTMLTextAreaElement>('textarea:enabled')
        ?? chat.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
      control?.focus()
    })
  }
  const warning = issue || team?.error || (team?.status === 'offline' && '团队中转已离线，正在重连')
  const connection = warning && <div role="alert" className="spark-error">
    {warning} {retry && <Button size="sm" variant="outline" onClick={retry}>立即重试</Button>}
  </div>
  return <section className="spark-team" aria-label="好友">
    {alert && <Toast text={alert} holdMs={4500} onDone={() => client.alert()} />}
    {(!team || team.user) && connection}
    {!team ? !issue && <StateDot state="ongoing" />
      : !team.user ? <SignIn relay={team.relay} connection={connection} />
        : <div ref={pages} key={team.relay + '#' + team.user.handle} className="spark-friend-pages" data-chat={!!friend}>
          <Contacts client={client} user={team.user} team={team} selected={friend?.friendshipId} channel={channel} onOpen={enter} />
          {friend ? <FriendChat key={friend.friendshipId} client={client} team={team} friend={friend} onOpen={enter} handoff={handoff} />
            : !!team.snapshot?.friends.length && <div className="spark-chat-placeholder">
              <IconNewChatOutlineRegular size={40} />
              <h2>想和谁聊聊？</h2>
              <span>选好友发消息，点名字旁的 Agent 交办任务。</span>
            </div>}
        </div>}
  </section>
}
