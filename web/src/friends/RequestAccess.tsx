import { useLayoutEffect, useRef, useState } from 'react'
import { Button, isBehindModal, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Friend } from '../../../src/shared/team.ts'
import { describe, type Team } from '../team.ts'
import { requestRevision } from './access.ts'

type Props = {
  client: Team
  friend: Friend
  compact?: boolean
  reverse?: boolean
  disabled?: boolean
  canRequest?: () => boolean
  focusOnRequest?: () => void
}

export function requestStatus(friend: Friend, compact = false) {
  const access = friend.agentAccess
  if (access?.canAsk !== false || access.canAskRevision === undefined || access.onThisDevice === undefined) {
    return '授权状态待同步'
  }
  if (!friend.accessRequest) return compact ? '请对方在聊天设置中开启' : '请对方在「聊天设置」中允许你访问 Agent。'
  if (friend.accessRequest.outgoing === 'pending') return compact ? '已申请' : '已申请，等待对方同意'
  if (friend.accessRequest.outgoing === 'declined') return compact ? '对方已拒绝' : '对方已拒绝访问申请'
}

export function RequestAccess({ client, friend, compact, reverse, disabled, canRequest, focusOnRequest }: Props) {
  const busy = client.useValue(view => view.applying?.has(friend.friendshipId) ?? false)
  const [error, setError] = useState<string>()
  const button = useRef<HTMLButtonElement>(null)
  const status = requestStatus(friend, compact)
  useLayoutEffect(() => {
    if (focusOnRequest) return
    const target = button.current
    if (error && target && document.activeElement === document.body && !isBehindModal(target)) target.focus()
  }, [error, focusOnRequest])
  if (status) return <span role="status" className="spark-access-state">{status}</span>
  if (requestRevision(friend) === undefined) return null
  return <>
    <Button ref={button} className="spark-apply" variant={reverse ? 'ghost' : compact ? 'outline' : 'primary'}
      aria-description={'@' + friend.handle + ' 的 Agent'} disabled={disabled || busy} aria-busy={busy}
      onKeyDown={event => {
        if (event.key === 'Enter' && (event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
          event.preventDefault()
        }
      }}
      onClick={() => {
        if (canRequest && !canRequest()) return
        // Move before the button disables. A late receipt must not interrupt typing elsewhere.
        focusOnRequest?.()
        setError(undefined)
        void client.requestAccess(friend).catch(reason => setError(describe(reason)))
      }}>
      {busy && <StateDot state="ongoing" />}{reverse ? '申请使用对方的 Agent' : '申请访问'}
    </Button>
    {error && <span className="spark-error" role="alert">{error}</span>}
  </>
}
