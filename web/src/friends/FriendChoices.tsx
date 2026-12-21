import { useRef, type ReactNode } from 'react'
import { Button, IconSearchOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Friend } from '../../../src/shared/team.ts'
import { FriendAvatar, Identity } from './FriendIdentity.tsx'
import { taskRevision } from './drafts.ts'

export function friendQuery(friends: Friend[], query: string) {
  const term = query.trim().toLowerCase()
  const byHandle = term.startsWith('@')
  const text = byHandle ? term.slice(1) : term
  // Resolve an explicit account before any filter can hide it and expose a namesake instead.
  const exact = byHandle ? friends.find(friend => friend.handle === text) : undefined
  const matches = ({ handle, displayName }: Friend) => exact ? handle === exact.handle
    : handle.includes(text) || (!byHandle && displayName.toLowerCase().includes(text))
  return { term, exact, matches }
}

// The caller owns the action: a locked friend can be inspected in the
// personal picker, but can never receive a shared draft.
type Choice = { label: string; action?: string; reason?: string; onPick?: () => void }
type Props = {
  friends: Friend[]
  excludeId?: string
  query: string
  onQuery: (query: string) => void
  choice: (friend: Friend, locked: boolean) => Choice
  warning?: string
  empty?: ReactNode
}

export function FriendChoices({ friends, excludeId, query, onQuery, choice, warning, empty }: Props) {
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const candidates = excludeId ? friends.filter(friend => friend.friendshipId !== excludeId) : friends
  const { exact, matches: matchesQuery } = friendQuery(friends, query)
  const matches = candidates.filter(matchesQuery)
  return <div className="spark-stack spark-picker">
    <Input ref={search} data-modal-autofocus icon={<IconSearchOutlineRegular size={16} />}
      aria-label="搜索好友" placeholder="昵称或账号" autoComplete="off" autoCapitalize="none" autoCorrect="off"
      value={query} onChange={event => onQuery(event.target.value)} onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          list.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus()
        }
      }} />
    {warning && <span className="spark-error" role="alert">{warning}</span>}
    <div className="spark-stack spark-directory spark-scroll" ref={list} data-long={candidates.length > 6 || undefined}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')]
        const at = buttons.indexOf(event.target as HTMLButtonElement)
        if (event.key === 'ArrowUp' && at === 0) search.current?.focus()
        else buttons[at + (event.key === 'ArrowDown' ? 1 : -1)]?.focus()
      }}>
      {!candidates.length ? empty : !matches.length && <span role="status" className="spark-subtle">
        {exact && exact.friendshipId === excludeId
          ? '@' + exact.handle + ' 已是当前会话的好友，请选择其他好友。'
          : '没有找到好友，试试其他昵称或账号。'}
      </span>}
      {matches.map(friend => {
        const revision = taskRevision(friend)
        const { label, action, reason, onPick } = choice(friend, revision === undefined)
        return <Button key={friend.friendshipId + ':' + revision} className="spark-contact"
          aria-label={label} aria-description={reason ? friend.displayName + '，' + reason : friend.displayName}
          disabled={!onPick} onClick={onPick}>
          <FriendAvatar user={friend} />
          <Identity user={friend} />
          <span className="spark-choice-action">
            {reason && <span className="spark-subtle">{reason}</span>}
            {action}
          </span>
        </Button>
      })}
    </div>
  </div>
}
