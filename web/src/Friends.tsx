import { useState } from 'react'
import { Button, StateDot, Tag, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend, User } from '../../src/shared/team.ts'
import { Contacts, type ContactPosition } from './Contacts.tsx'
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

// The list unmounts during chat. Keep its return position only in this signed-in panel.
function FriendPages({ client, team, user, friend, model }: {
  client: Team; team: TeamState; user: User; friend?: Friend; model: string
}) {
  const [position, setPosition] = useState<ContactPosition>()
  if (friend) return <FriendChat key={friend.friendshipId} client={client} team={team} friend={friend} model={model} />
  return <Contacts client={client} user={user} team={team} position={position} onOpen={(next, query) => {
    setPosition({ friendshipId: next.friendshipId, query })
    client.open(next)
  }} />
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
        : <FriendPages key={team.user.handle} client={client} user={team.user} team={team} friend={friend} model={state.model} />}
  </section>
}
