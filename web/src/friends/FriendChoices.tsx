import { memo, useRef, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { friendQuery } from '../../../src/shared/friend-query.ts'
import type { Friend, User } from '../../../src/shared/team.ts'
import { ContactRows } from './ContactRows.tsx'
import { PickerSearch } from './DirectoryControls.tsx'
import { FriendAvatar, Identity } from './FriendIdentity.tsx'
import type { Team } from '../team.ts'
import { RequestAccess } from './RequestAccess.tsx'
import { taskRevision } from './drafts.ts'

// The caller owns the action: a locked friend can be inspected in the
// personal picker, but can never receive a shared draft.
type Choice = { label: string; onPick?: () => void }
type Props = {
  client: Team
  friends: Friend[]
  excludeId?: string
  query: string
  onQuery: (query: string) => void
  choice: (friend: Friend) => Choice
  openLocked?: (friend: Friend) => void
  busy?: boolean
  warning?: string
  empty?: ReactNode
}

// Keep the live grant and draft callbacks outside the memoized presentation.
const ChoiceIdentity = memo(function ChoiceIdentity(user: User) {
  return <><FriendAvatar user={user} /><Identity user={user} /></>
})

export function FriendChoices({ client, friends, excludeId, query, onQuery, choice, openLocked, busy, warning, empty }: Props) {
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const candidates = excludeId ? friends.filter(friend => friend.friendshipId !== excludeId) : friends
  const { term, exact, matches: matchesQuery } = friendQuery(friends, query)
  const matches = candidates.filter(matchesQuery)
  return <div className="spark-stack spark-picker">
    <PickerSearch search={search} rows={list} query={query} onQuery={onQuery} />
    {warning && <span className="spark-error" role="alert">{warning}</span>}
    <ContactRows rows={list} search={search} matches={matches} term={term} picker={candidates.length > 6 ? 'long' : 'short'}>
      {!candidates.length ? empty : !matches.length && <span role="status" className="spark-subtle">
        {exact && exact.friendshipId === excludeId
          ? '@' + exact.handle + ' 已是当前会话的好友，请选择其他好友。'
          : '没有找到好友，试试其他昵称或账号。'}
      </span>}
      {matches.map(friend => {
        const revision = taskRevision(friend)
        const identity = <ChoiceIdentity handle={friend.handle} displayName={friend.displayName} />
        if (revision === undefined) {
          const label = '打开 @' + friend.handle + ' 的 Agent 聊天'
          return <div key={friend.friendshipId + ':locked'} className="spark-row spark-contact spark-locked-choice"
            data-choice={friend.friendshipId} role="group" aria-label={'@' + friend.handle}>
            {openLocked ? <Button className="spark-grow spark-contact" aria-label={label} title={label}
              disabled={busy} onClick={() => openLocked(friend)}>{identity}</Button> : identity}
            <RequestAccess key={friend.agentAccess?.canAskRevision} compact client={client} friend={friend} disabled={busy}
              focusOnRequest={() => search.current?.focus()} />
          </div>
        }
        const { label, onPick } = choice(friend)
        return <Button key={friend.friendshipId + ':' + revision} className="spark-contact" data-choice={friend.friendshipId}
          aria-label={label} aria-description={friend.displayName} disabled={busy || !onPick} onClick={() => {
            const { state, issue } = client.snapshot()
            const team = state?.team
            if (!issue && team?.status === 'online' && !team.error && team.taskAccessSupported &&
                team.snapshot?.friends.includes(friend)) onPick?.()
          }}>
          {identity}
          <span className="spark-choice-action">选择</span>
        </Button>
      })}
    </ContactRows>
  </div>
}
