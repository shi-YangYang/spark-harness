import { useRef, type ReactNode } from 'react'
import { Button, IconSearchOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Friend } from '../../src/shared/team.ts'
import { FriendAvatar, Identity } from './Contacts.tsx'
import { taskRevision } from './drafts.ts'

// The caller owns the action: a locked friend can be inspected in the
// personal picker, but can never receive a shared draft.
type Choice = { label: string; action?: string; reason?: string; onPick?: () => void }
type Props = {
  friends: Friend[]
  query: string
  onQuery: (query: string) => void
  choice: (friend: Friend, locked: boolean) => Choice
  warning?: string
  empty?: ReactNode
}

export function FriendChoices({ friends, query, onQuery, choice, warning, empty }: Props) {
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const term = query.trim().toLowerCase()
  const matches = friends.filter(({ handle, displayName }) => term.startsWith('@') ? handle.includes(term.slice(1))
    : handle.includes(term) || displayName.toLowerCase().includes(term))
  return <div className="spark-stack spark-picker">
    <Input ref={search} data-modal-autofocus icon={<IconSearchOutlineRegular size={16} />}
      aria-label="搜索好友" placeholder="搜索昵称或 @账号" autoComplete="off" autoCapitalize="none" autoCorrect="off"
      value={query} onChange={event => onQuery(event.target.value)} onKeyDown={event => {
        if (!event.nativeEvent.isComposing && event.key === 'ArrowDown') {
          event.preventDefault()
          list.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus()
        }
      }} />
    {warning && <span className="spark-error" role="alert">{warning}</span>}
    <div className="spark-stack spark-directory spark-scroll" ref={list} data-long={friends.length > 6 || undefined}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')]
        const at = buttons.indexOf(event.target as HTMLButtonElement)
        if (event.key === 'ArrowUp' && at === 0) search.current?.focus()
        else buttons[at + (event.key === 'ArrowDown' ? 1 : -1)]?.focus()
      }}>
      {!friends.length ? empty : !matches.length && <span role="status" className="spark-subtle">没有找到好友，试试其他昵称或账号。</span>}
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
