import { useCallback, useRef } from 'react'
import { Button, IconNewChatOutlineRegular, isBehindModal, StateDot, Tag, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Friend } from '../../../src/shared/team.ts'
import { LocalModelSetup } from './AgentAccess.tsx'
import { Contacts } from './Contacts.tsx'
import { SignIn } from './SignIn.tsx'
import { FriendChat } from './FriendChat.tsx'
import type { Team } from '../team.ts'

export function Unread({ client, wide }: { client: Team; wide: boolean }) {
  const snapshot = client.useValue(view => view.state?.team?.snapshot)
  if (!snapshot) return null
  const count = snapshot.friends.reduce((n, friend) => n + friend.unread, snapshot.incoming.length)
  if (!count) return null
  return wide ? <Tag tone="info">{count}</Tag> : <StateDot state="warning" size={7} />
}

export function Friends({ client, openApi }: { client: Team; openApi: () => void }) {
  const { state, issue, retry, selected, alert } = client.useView()
  const pages = useRef<HTMLDivElement>(null)
  const team = state?.team
  const friend = team?.snapshot?.friends.find(f => f.friendshipId === selected)
  const enter = useCallback((target: Friend) => {
    client.open(target)
    // Explicit navigation or a starter can move focus; a new message never does.
    queueMicrotask(() => {
      const chat = pages.current?.querySelector<HTMLElement>('.spark-chat')
      if (!chat || isBehindModal(chat)) return
      const control = chat.querySelector<HTMLTextAreaElement>('textarea:enabled')
        ?? chat.querySelector<HTMLButtonElement>('.spark-chat-options')
      control?.focus()
    })
  }, [client])
  const warning = issue || team?.error || (team?.status === 'offline' && '团队中转已离线，正在重连')
  const connection = warning && <div role="alert" className="spark-error">
    {warning} {retry && <Button size="sm" variant="outline" onClick={retry}>立即重试</Button>}
  </div>
  return <section className="spark-team" aria-label="团队/好友">
    {alert && <Toast text={alert} holdMs={4500} onDone={() => client.alert()} />}
    {(!team || team.user) && connection}
    {!team ? !issue && <StateDot state="ongoing" />
      : !team.user ? <SignIn relay={team.relay} connection={connection} />
        : <div ref={pages} key={team.relay + '#' + team.user.handle} className="spark-friend-pages" data-chat={!!friend}>
          <LocalModelSetup value={state?.modelNeedsSetup === true ? openApi : undefined}>
            <Contacts client={client} user={team.user} team={team} selected={friend?.friendshipId} onOpen={enter} />
            {friend ? <FriendChat key={friend.friendshipId} client={client} team={team} friend={friend} onOpen={enter} />
              : !!team.snapshot?.friends.length && <div className="spark-chat-placeholder">
                <IconNewChatOutlineRegular size={40} />
                <h2>与好友的 Agent 聊天</h2>
                <span>从左侧选择一位好友。</span>
              </div>}
          </LocalModelSetup>
        </div>}
  </section>
}
