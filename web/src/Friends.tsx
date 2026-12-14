import { Button, IconNewChatOutlineRegular, StateDot, Tag, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Contacts } from './Contacts.tsx'
import { SignIn } from './SignIn.tsx'
import { FriendChat } from './FriendChat.tsx'
import type { Team } from './team.ts'

export function Unread({ client, wide }: { client: Team; wide: boolean }) {
  const snapshot = client.useView().state?.team.snapshot
  if (!snapshot) return null
  const count = snapshot.friends.reduce((n, friend) => n + friend.unread, snapshot.incoming.length)
  if (!count) return null
  return wide ? <Tag tone="info">{count}</Tag> : <StateDot state="warning" size={7} />
}

export function Friends({ client }: { client: Team }) {
  const { state, issue, retry, selected, alert } = client.useView()
  const team = state?.team
  const friend = team?.snapshot?.friends.find(f => f.friendshipId === selected)
  const warning = issue || team?.error || (team?.status === 'offline' && '团队中转已离线，正在重连')
  const connection = warning && <div role="alert" className="spark-error">
    {warning} {retry && <Button size="sm" variant="outline" onClick={retry}>立即重试</Button>}
  </div>
  return <section className="spark-team" aria-label="好友">
    {alert && <Toast text={alert} holdMs={4500} onDone={() => client.alert()} />}
    {(!team || team.user) && connection}
    {!team ? !issue && <StateDot state="ongoing" />
      : !team.user ? <SignIn relay={team.relay} connection={connection} />
        : <div key={team.relay + '#' + team.user.handle} className="spark-friend-pages" data-chat={!!friend}>
          <Contacts client={client} user={team.user} team={team} selected={friend?.friendshipId} />
          {friend ? <FriendChat key={friend.friendshipId} client={client} team={team} friend={friend} />
            : !!team.snapshot?.friends.length && <div className="spark-chat-placeholder">
              <IconNewChatOutlineRegular size={40} />
              选择一位好友，开始聊天
            </div>}
        </div>}
  </section>
}
