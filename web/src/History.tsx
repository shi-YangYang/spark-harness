import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  Button, IconAgentPresetOutlineRegular, IconChevronDownOutlineRegular, isBehindModal, StateDot, Toast, UserMessageBubble,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend, HistoryPage, Message } from '../../src/shared/team.ts'
import { messageAuthor, messageStamp, TaskProgress } from './MessageParts.tsx'
import { api, describe, useAction, type Team } from './team.ts'

// After reconnect the latest page may no longer overlap. Do not imply continuity.
function mergeLatest(old: HistoryPage | undefined, next: HistoryPage): HistoryPage {
  if (!old?.messages.length || !next.hasMore || !next.messages.length) return next
  const start = old.messages.findIndex(m => m.id === next.messages[0].id)
  if (start < 0) return next
  return { messages: [...old.messages.slice(0, start), ...next.messages], hasMore: old.hasMore }
}

function awayFromTail(node: HTMLElement) {
  // scrollTop can be fractional even though scrollHeight and clientHeight are rounded.
  return node.scrollHeight - node.scrollTop - node.clientHeight > 1
}

type Props = { client: Team; team: TeamState; friend: Friend }
type Pin = { top: number; bottom: number } | null

function Entry({ message, previous, answered, tabStop, onFocusMessage, ...props }: Props & {
  message: Message; previous?: Message; answered: boolean
  tabStop: boolean; onFocusMessage: (id: number) => void
}) {
  const { kind, text, from } = message
  const own = from !== props.friend.handle
  const author = messageAuthor(message, props.friend)
  const { joined, iso, exact, divider } = messageStamp(message, previous)
  const [timeAnchor, setTimeAnchor] = useState<HTMLElement | null>(null)
  function showTime(bubble: HTMLElement) {
    setTimeAnchor(bubble.closest<HTMLElement>('.spark-log'))
  }
  return <article className="spark-entry" data-own={own} data-message-id={message.id} data-joined={joined}
    data-agent={kind === 'reply'} title={exact} aria-label={author}>
    <time className={divider ? 'spark-divider spark-subtle' : 'spark-exact-time'} dateTime={iso}
      title={exact} aria-label={exact}>{divider ?? exact}</time>
    <small className="spark-row spark-subtle spark-entry-meta">
      <span className="spark-row spark-task-author">
        {kind === 'reply' && <IconAgentPresetOutlineRegular size={15} />}
        {author}
      </span>
      {kind === 'ask' && own && !answered && <span>未收到回复</span>}
    </small>
    {/* Only the incoming message body counts as read, not its label. */}
    <UserMessageBubble className="spark-bubble" tabIndex={tabStop ? 0 : -1}
      aria-description="按上下方向键切换消息，按回车查看发送时间"
      onFocus={({ currentTarget }) => {
        onFocusMessage(message.id)
        if (currentTarget.matches(':focus-visible')) showTime(currentTarget)
      }}
      onBlur={() => setTimeAnchor(null)}
      onClick={({ currentTarget }) => {
        // A drag or double-click belongs to native text selection.
        if (timeAnchor || !window.getSelection()?.isCollapsed) setTimeAnchor(null)
        else showTime(currentTarget)
      }}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
        const { key, currentTarget } = event
        if (key === 'Enter' || key === ' ') {
          event.preventDefault()
          showTime(currentTarget)
        } else if (key === 'Escape' && timeAnchor) {
          event.stopPropagation()
          setTimeAnchor(null)
        } else if (key === 'ArrowUp' || key === 'ArrowDown') {
          const row = currentTarget.closest('article')!
          const next = key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling
          const bubble = next?.querySelector<HTMLElement>('.spark-bubble')
          if (!bubble) return
          event.preventDefault()
          bubble.focus({ preventScroll: true })
          bubble.scrollIntoView({ block: 'nearest' })
        }
      }}>
      <div className={own ? undefined : 'spark-message'} dir="auto">{text}</div>
    </UserMessageBubble>
    {timeAnchor && <Toast text={exact} anchor={timeAnchor} onDone={() => setTimeAnchor(null)} />}
    {!own && kind === 'ask' && !answered && <TaskProgress {...props} id={message.id} />}
  </article>
}

// Keyed by the latest incoming message inside the current friendship. A late
// failure can't replace a newer cursor's state or surface in a different chat.
function ReadReceipt({ friend, through, ready, scroller, content, pinned }: {
  friend: Friend; through: number; ready: boolean
  scroller: RefObject<HTMLDivElement | null>; content: RefObject<HTMLDivElement | null>; pinned: RefObject<Pin>
}) {
  const { handle: peer, friendshipId } = friend
  type Intent = 'automatic' | 'explicit'
  const [failed, setFailed] = useState<Intent>()
  const [clipped, setClipped] = useState(false)
  const sent = useRef(false)

  function confirm(intent: Intent) {
    if (sent.current) return
    sent.current = true
    setClipped(false)
    void api('read', { peer, friendshipId, through }, AbortSignal.timeout(10000)).catch(() => {
      setFailed(intent)
    })
  }

  // Revoke the timer in the same commit that changes the cursor or hides the chat.
  useLayoutEffect(() => {
    if (!ready || failed || sent.current) return
    const node = scroller.current!
    const body = node.querySelector(`[data-message-id="${through}"] .spark-message`)!
    const readable = () => {
      if (sent.current || document.hidden || !body.isConnected || !pinned.current || awayFromTail(node)) return false
      if (node.closest('[inert],[hidden],[aria-hidden="true"]') || isBehindModal(node)) return false
      // At the bottom, a task control or our own messages may be the only
      // visible content. Wait for at least one line of the incoming text.
      const log = node.getBoundingClientRect()
      const text = body.getBoundingClientRect()
      const visible = Math.min(text.bottom, log.bottom, innerHeight) - Math.max(text.top, log.top, 0)
      const width = Math.min(text.right, log.right, innerWidth) - Math.max(text.left, log.left, 0)
      if (width <= 0 || !text.height || visible + 1 < Math.min(text.height, parseFloat(getComputedStyle(body).lineHeight))) {
        setClipped(true)
        return false
      }
      return true
    }
    let timer: number | undefined
    const check = () => {
      if (!readable()) {
        window.clearTimeout(timer)
        timer = undefined
        return
      }
      // A glimpse while navigating isn't a read. Unrelated resizes
      // don't restart the interval if the incoming line stays visible.
      timer ??= window.setTimeout(() => {
        timer = undefined
        if (readable()) confirm('automatic')
      }, 300)
    }
    // Watch both opening and closing: the drawer makes an ancestor inert,
    // while host dialogs are portals mounted directly under the body.
    const blocker = new MutationObserver(check)
    for (let el: HTMLElement | null = node; el; el = el.parentElement) {
      blocker.observe(el, { childList: el === document.body, attributeFilter: ['inert', 'hidden', 'aria-hidden'] })
    }
    const resize = new ResizeObserver(check)
    resize.observe(node)
    resize.observe(content.current!)
    node.addEventListener('scroll', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearTimeout(timer)
      blocker.disconnect()
      resize.disconnect()
      node.removeEventListener('scroll', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [ready, failed, friendshipId, peer, through, scroller, content, pinned])

  if (!ready) return null
  if (failed) return <div className="spark-row spark-unread" role="alert">
    <span className="spark-error">已读状态未同步</span>
    <Button size="sm" onClick={() => {
      sent.current = false
      setFailed(undefined)
      // Only "mark all" can retry without seeing the incoming text again.
      if (failed === 'explicit') confirm(failed)
    }}>重试已读</Button>
  </div>
  if (clipped && through !== friend.last?.id) return <div className="spark-row spark-unread">
    <Button size="sm" onClick={() => confirm('explicit')}>全部标为已读</Button>
  </div>
  return null
}

export function History(props: Props & { obscured: boolean; empty: ReactNode }) {
  const { client, friend, team, obscured } = props
  const { issue } = client.useView()
  const { handle: peer, friendshipId } = friend
  const newest = friend.last?.id
  const unread = friend.unread
  const [page, setPage] = useState<HistoryPage>()
  const [error, setError] = useState('')
  const [cycle, setCycle] = useState(0)
  const { busy, run } = useAction(client)
  const messages = page?.messages ?? []
  const index = new Map(messages.map(item => [item.id, item]))
  const me = team.user?.handle
  const answered = new Set<number>()
  for (const { kind, from, to, replyTo } of messages) {
    if (kind !== 'reply' || !replyTo) continue
    if (!((from === peer && to === me) || (from === me && to === peer))) continue
    const ask = index.get(replyTo)
    if (ask?.kind === 'ask' && ask.from === to && ask.to === from) answered.add(replyTo)
  }
  const first = messages[0]?.id
  const last = messages.at(-1)?.id
  // Keep one Tab stop for the bubbles, even after loading many earlier pages.
  const [focusId, setFocusId] = useState<number>()
  const tabStop = focusId && index.has(focusId) ? focusId : last
  const through = !error && !issue && !team.error && team.status === 'online' && last === newest ? last : undefined
  // The relay counts incoming messages only. Its read cursor covers the entire prefix.
  const incoming = (message: Message) => message.from === peer
  const received = messages.filter(incoming)
  const missing = Math.max(0, unread - received.length)
  const receipt = unread && !missing ? received.at(-1)?.id : undefined
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const previous = useRef<{ savedHeight: number; first: number; reveal?: number } | null>(null)
  // Track both edges of the last pinned viewport, or null while reading history.
  const pinned = useRef<Pin>({ top: 0, bottom: 0 })
  const [away, setAway] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    void api('history', { peer, friendshipId }, controller.signal).then(data => {
      if (controller.signal.aborted) return
      setError('')
      setPage(p => mergeLatest(p, data))
    }).catch(e => { if (!controller.signal.aborted) setError(describe(e)) })
    return () => controller.abort()
  }, [peer, friendshipId, newest, cycle])

  function more(showUnread = false) {
    if (!first) return
    void run(async () => {
      const older = await api('history', { peer, friendshipId, before: first })
      if (!scroller.current) return
      // An older page may begin with already-read messages, or contain only our own.
      const reveal = showUnread ? (older.messages.filter(incoming).slice(-missing)[0] ?? older.messages[0])?.id : undefined
      previous.current = { first, savedHeight: scroller.current.scrollHeight, reveal }
      setPage(p => p?.messages[0]?.id === first
        ? { messages: [...older.messages, ...p.messages], hasMore: older.hasMore } : p)
    })
  }

  function rememberPosition(node: HTMLElement) {
    const reading = awayFromTail(node)
    pinned.current = reading ? null : { top: node.scrollTop, bottom: node.scrollHeight }
    setAway(reading)
  }

  function toLatest(node: HTMLElement) {
    if (!node.clientHeight) return
    node.scrollTop = node.scrollHeight
    rememberPosition(node)
  }

  function followTail(node: HTMLElement) {
    const pin = pinned.current
    if (!pin) return
    // A growing viewport clamps scrollTop to keep the old end visible. New rows
    // can arrive before the browser reports that resize or the resulting scroll.
    const clamped = Math.abs(node.scrollTop + node.clientHeight - pin.bottom) <= 1
    if (node.scrollTop < pin.top && !clamped) rememberPosition(node)
    else toLatest(node)
  }

  useLayoutEffect(() => {
    const node = scroller.current!
    const saved = previous.current
    if (saved && first && first < saved.first) {
      const target = saved.reveal && node.querySelector(`[data-message-id="${saved.reveal}"]`)
      node.scrollTop += target
        ? target.getBoundingClientRect().top - node.getBoundingClientRect().top
        : node.scrollHeight - saved.savedHeight
      rememberPosition(node)
    } else followTail(node)
    previous.current = null
  }, [first, last, obscured])

  useLayoutEffect(() => {
    const node = scroller.current!
    const observer = new ResizeObserver(() => followTail(node))
    observer.observe(node) // viewport, including composer height changes
    observer.observe(content.current!) // wrapping and inline controls
    return () => observer.disconnect()
  }, [])

  return <>
    <div className="spark-log" role="log" aria-label="对话内容" ref={scroller}
      onScroll={({ currentTarget: node }) => {
        if (!pinned.current) rememberPosition(node)
        else if (node.scrollTop !== pinned.current.top) followTail(node)
      }}>
      <div className="spark-log-content" ref={content}>
        {error ? <div className="spark-row spark-error" role="alert">{error}
          <Button size="sm" onClick={() => setCycle(n => n + 1)}>重试</Button>
        </div> : !page && <StateDot state="ongoing" />}
        {page?.hasMore && <Button size="sm" disabled={busy} onClick={() => more()}>加载更早消息</Button>}
        {page && !messages.length && !error && props.empty}
        {messages.map((message, i) => <Entry key={message.id} {...props} message={message} previous={messages[i - 1]}
          tabStop={message.id === tabStop} onFocusMessage={setFocusId} answered={answered.has(message.id)} />)}
      </div>
    </div>
    {receipt && <ReadReceipt key={receipt} friend={friend} through={receipt}
      ready={!!through && !obscured && !away} scroller={scroller} content={content} pinned={pinned} />}
    {through && missing > 0 && <div className="spark-row spark-unread">
      <span className="spark-subtle" role="status">还有 {missing} 条更早的未读消息</span>
      {page?.hasMore && <Button size="sm" variant="outline" disabled={busy}
        onClick={() => more(true)}>加载更早未读</Button>}
      <Button size="sm" disabled={busy}
        onClick={() => void run(() => api('read', { peer, friendshipId, through }))}>全部标为已读</Button>
    </div>}
    {away && <Button size="sm" icon={<IconChevronDownOutlineRegular />}
      onClick={() => toLatest(scroller.current!)}>回到最新消息</Button>}
  </>
}
