import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import {
  Button, IconAgentPresetOutlineRegular, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconCopyOutlineRegular,
  isBehindModal, StateDot, Toast, UserMessageBubble,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../../src/shared/studio.ts'
import type { Friend, HistoryPage, Message } from '../../../src/shared/team.ts'
import { useAccessConnection } from './AgentAccess.tsx'
import { HistorySearch, type HistoryHit } from './HistorySearch.tsx'
import { messageAuthor, messageStamp, TaskProgress } from './MessageParts.tsx'
import { useCopy } from './useCopy.ts'
import { api, describe, useAction, type Team } from '../team.ts'

type HistoryView = HistoryPage & { pending?: HistoryPage }

function mergeLatest(old: HistoryView | undefined, next: HistoryPage, reading: boolean): HistoryView {
  if (!old?.messages.length || !next.hasMore || !next.messages.length) return next
  const start = old.messages.findIndex(m => m.id === next.messages[0].id)
  // Don't join disconnected pages or replace the reader's place. Even after
  // closing search, keep only the freshest separate page until an explicit jump.
  if (start < 0) return reading || old.pending ? { ...old, pending: next } : next
  return { messages: [...old.messages.slice(0, start), ...next.messages], hasMore: old.hasMore }
}

function awayFromTail(node: HTMLElement) {
  // scrollTop can be fractional even though scrollHeight and clientHeight are rounded.
  return node.scrollHeight - node.scrollTop - node.clientHeight > 1
}

function firstHitLine(node: HTMLElement) {
  return node.querySelector('.spark-bubble mark')?.getClientRects()[0]
}

type Props = { client: Team; team: TeamState; friend: Friend }
type Pin = { top: number; bottom: number } | null
const copyHint = (navigator.userAgent.includes('Mac') ? '⌘C' : 'Ctrl+C') + ' 复制消息'

function Entry({ message, previous, answered, hit, tabStop, onFocusMessage, ...props }: Props & {
  message: Message; previous?: Message; answered: boolean; hit?: HistoryHit
  tabStop: boolean; onFocusMessage: (id: number) => void
}) {
  const { kind, text, from } = message
  const own = from !== props.friend.handle
  const author = messageAuthor(message, props.friend)
  const { joined, iso, exact, divider } = messageStamp(message, previous)
  const [notice, setNotice] = useState<{ kind: 'time' | 'copy'; anchor: HTMLElement | null }>()
  const { copy, copied, copying, failed, reset } = useCopy(text)
  function show(target: HTMLElement, kind: 'time' | 'copy') {
    setNotice({ kind, anchor: target.closest<HTMLElement>('.spark-log') })
  }
  function dismiss() {
    setNotice(undefined)
    if (copied || failed) reset()
  }
  function copyMessage(target: HTMLElement) {
    void copy()
    show(target, 'copy')
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.altKey || event.shiftKey || event.nativeEvent.isComposing) return
    const { key, currentTarget } = event
    if (event.ctrlKey || event.metaKey) {
      // Leave native copy alone whenever the reader has selected any text.
      if (event.ctrlKey !== event.metaKey && key.toLowerCase() === 'c' && window.getSelection()?.isCollapsed) {
        event.preventDefault()
        if (!event.repeat) copyMessage(currentTarget)
      }
      return
    }
    if (key === 'Enter' || key === ' ') {
      event.preventDefault()
      show(currentTarget, 'time')
    } else if (key === 'Escape' && (notice?.kind === 'time' || copied || failed)) {
      event.stopPropagation()
      dismiss()
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      const row = currentTarget.closest('article')!
      const next = key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling
      const bubble = next?.querySelector<HTMLElement>('.spark-bubble')
      if (!bubble) return
      event.preventDefault()
      bubble.focus({ preventScroll: true })
      bubble.scrollIntoView({ block: 'nearest' })
    }
  }
  return <article className="spark-entry" data-own={own} data-message-id={message.id} data-joined={joined}
    data-agent={kind === 'reply'} title={exact} aria-label={author}>
    <time className={divider ? 'spark-divider spark-subtle' : 'spark-exact-time'} dateTime={iso}
      title={exact} aria-label={exact}>{divider ?? exact}</time>
    <small className="spark-row spark-subtle spark-entry-meta" data-copy-hint={copyHint}>
      <span className="spark-row spark-task-author">
        {kind === 'reply' && <IconAgentPresetOutlineRegular size={15} />}
        {author}
      </span>
      {kind === 'ask' && own && !answered && <span>未收到回复</span>}
    </small>
    <div className="spark-message-line">
      {/* Only the incoming message body counts as read, not its label or action. */}
      <UserMessageBubble className="spark-bubble" tabIndex={tabStop ? 0 : -1} onKeyDown={onKeyDown}
        aria-keyshortcuts="Control+C Meta+C"
        aria-description={'按上下方向键切换消息，按回车查看发送时间，未选中文字时按 ' + copyHint}
        onFocus={({ currentTarget }) => {
          onFocusMessage(message.id)
          // The host's clipboard fallback briefly focuses a temporary textarea.
          if (copying) show(currentTarget, 'copy')
          else if (currentTarget.matches(':focus-visible')) show(currentTarget, 'time')
        }}
        onBlur={dismiss}
        onClick={({ currentTarget }) => {
          // A drag or double-click belongs to native text selection.
          if (notice?.kind === 'time' || !window.getSelection()?.isCollapsed) dismiss()
          else show(currentTarget, 'time')
        }}>
        <div className={own ? undefined : 'spark-message'} dir="auto">{hit ? <>
          {text.slice(0, hit.start)}<mark>{text.slice(hit.start, hit.end)}</mark>{text.slice(hit.end)}
        </> : text}</div>
      </UserMessageBubble>
      <Button size="sm" className="spark-copy-message" tabIndex={-1} aria-label="复制消息" title="复制消息"
        aria-busy={copying} onClick={({ currentTarget }) => {
          currentTarget.parentElement!.querySelector<HTMLElement>('.spark-bubble')!.focus({ preventScroll: true })
          copyMessage(currentTarget)
        }}>
        {copied ? <IconCheckOutlineRegular size={15} /> : <IconCopyOutlineRegular size={15} />}
      </Button>
    </div>
    {notice?.kind === 'time' && <Toast text={exact} anchor={notice.anchor} onDone={dismiss} />}
    {notice?.kind === 'copy' && (copied || failed) && <Toast anchor={notice.anchor}
      text={copied ? '消息已复制' : '复制失败，请选中消息后手动复制。'} tone={copied ? 'success' : undefined}
      holdMs={copied ? 1000 : 3500} onDone={dismiss} />}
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

export function History(props: Props & {
  obscured: boolean; empty: ReactNode; searching: boolean; closeSearch: () => void
}) {
  const { client, friend, team, obscured, searching, closeSearch } = props
  const { online } = useAccessConnection(client, team)
  const { handle: peer, friendshipId } = friend
  const newest = friend.last?.id
  const unread = friend.unread
  const [page, setPage] = useState<HistoryView>()
  const [error, setError] = useState('')
  const [cycle, setCycle] = useState(0)
  const { busy, run } = useAction(client)
  const messages = page?.messages ?? []
  const index = new Map(messages.map(item => [item.id, item]))
  const me = team.user?.handle
  const answered = new Set<number>()
  const attempt = client.drafts.useUnconfirmed(friendshipId)
  let answeredDraft: typeof attempt
  for (const { kind, from, to, replyTo } of messages) {
    if (kind !== 'reply' || !replyTo) continue
    if (!((from === peer && to === me) || (from === me && to === peer))) continue
    const ask = index.get(replyTo)
    if (ask?.kind !== 'ask' || ask.from !== to || ask.to !== from) continue
    answered.add(replyTo)
    // Only a pair in this displayed block can resolve a missing receipt.
    if (attempt && ask.from === me && ask.clientId === attempt.clientId && ask.text === attempt.text) {
      answeredDraft = attempt
    }
  }
  useLayoutEffect(() => {
    if (answeredDraft) client.drafts.markAnswered(friendshipId, answeredDraft)
  }, [client, friendshipId, answeredDraft])
  const first = messages[0]?.id
  const last = messages.at(-1)?.id
  // Keep one Tab stop for the bubbles, even after loading many earlier pages.
  const [focusId, setFocusId] = useState<number>()
  const tabStop = focusId && index.has(focusId) ? focusId : last
  const pending = page?.pending
  const upToDate = !!page && (pending?.messages.at(-1)?.id ?? last) === newest
  const through = online && !error && upToDate && !pending ? last : undefined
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
  const [hit, setHit] = useState<HistoryHit>()
  const showLatest = away || !!pending

  useEffect(() => {
    // Reconnect can restore a missing page without changing the latest message.
    if (!online || upToDate) return
    setError('')
    const controller = new AbortController()
    void api('history', { peer, friendshipId }, controller.signal).then(data => {
      if (controller.signal.aborted) return
      const reading = !pinned.current
      setPage(p => mergeLatest(p, data, reading))
    }).catch(e => { if (!controller.signal.aborted) setError(describe(e)) })
    return () => controller.abort()
  }, [peer, friendshipId, online, newest, upToDate, cycle])

  function more(showUnread = false) {
    if (!online || !first) return
    void run(async () => {
      const older = await api('history', { peer, friendshipId, before: first })
      if (!scroller.current) return
      // An older page may begin with already-read messages, or contain only our own.
      const reveal = showUnread ? (older.messages.filter(incoming).slice(-missing)[0] ?? older.messages[0])?.id : undefined
      previous.current = { first, savedHeight: scroller.current.scrollHeight, reveal }
      setPage(p => p?.messages[0]?.id === first
        ? { ...p, messages: [...older.messages, ...p.messages], hasMore: older.hasMore } : p)
    })
  }

  function rememberPosition(node: HTMLElement) {
    const reading = awayFromTail(node)
    pinned.current = reading || searching ? null : { top: node.scrollTop, bottom: node.scrollHeight }
    setAway(reading)
  }

  function toLatest(node: HTMLElement) {
    if (!node.clientHeight) return
    node.scrollTop = node.scrollHeight
    rememberPosition(node)
  }

  function jumpToLatest() {
    if (!pending) return toLatest(scroller.current!)
    if (searching) closeSearch()
    pinned.current = { top: 0, bottom: 0 }
    setPage(p => p?.pending ?? p)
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
    } else if (pinned.current) followTail(node)
    else rememberPosition(node)
    previous.current = null
  }, [first, last, obscured, searching])

  useLayoutEffect(() => {
    const node = scroller.current!
    let height = node.clientHeight
    const observer = new ResizeObserver(() => {
      if (!searching) return followTail(node)
      const next = node.clientHeight
      if (next < height) {
        // Only reveal the part lost to this resize. Don't pull a reader back to a hit they left.
        const line = firstHitLine(node)
        if (line && line.height <= next) {
          const bottom = line.bottom - node.getBoundingClientRect().top
          if (next < bottom && bottom <= height) node.scrollTop += Math.ceil(bottom - next)
        }
      }
      height = next
      rememberPosition(node)
    })
    observer.observe(node) // viewport, including composer height changes
    observer.observe(content.current!) // wrapping and inline controls
    return () => observer.disconnect()
  }, [searching])

  useLayoutEffect(() => {
    if (!searching) return setHit(undefined)
    if (!hit) return
    const node = scroller.current!
    // A reply can span many screens. Center the first line of the actual
    // match inside the log, without moving focus or scrolling the workspace.
    const line = firstHitLine(node)
    if (!line) return
    node.scrollTop += line.top - node.getBoundingClientRect().top - (node.clientHeight - line.height) / 2
    rememberPosition(node)
    setFocusId(hit.id)
  }, [hit, searching])

  return <>
    {searching && <HistorySearch messages={messages} hit={hit} onSelect={setHit} busy={busy || !online}
      onMore={page?.hasMore ? () => more() : undefined} onClose={closeSearch} />}
    <div className="spark-log" role="log" aria-label="对话内容" ref={scroller}
      onScroll={({ currentTarget: node }) => {
        if (!pinned.current) rememberPosition(node)
        else if (node.scrollTop !== pinned.current.top) followTail(node)
      }}>
      <div className="spark-log-content" ref={content}>
        {!online && !page && <span className="spark-subtle" role="status">重新连接后将自动加载聊天记录。</span>}
        {online && (error ? <div className="spark-row spark-error" role="alert">{error}
          <Button size="sm" onClick={() => setCycle(n => n + 1)}>重试</Button>
        </div> : !page && <StateDot state="ongoing" />)}
        {page?.hasMore && <Button size="sm" disabled={busy || !online} onClick={() => more()}>加载更早消息</Button>}
        {page && !messages.length && !error && props.empty}
        {messages.map((message, i) => <Entry key={message.id} {...props} message={message} previous={messages[i - 1]}
          hit={searching && hit?.id === message.id ? hit : undefined}
          tabStop={message.id === tabStop} onFocusMessage={setFocusId} answered={answered.has(message.id)} />)}
      </div>
    </div>
    {receipt && <ReadReceipt key={receipt} friend={friend} through={receipt}
      ready={!!through && !obscured && !away && !searching} scroller={scroller} content={content} pinned={pinned} />}
    {through && missing > 0 && <div className="spark-row spark-unread">
      <span className="spark-subtle" role="status">还有 {missing} 条更早的未读消息</span>
      {page?.hasMore && <Button size="sm" variant="outline" disabled={busy}
        onClick={() => more(true)}>加载更早未读</Button>}
      <Button size="sm" disabled={busy}
        onClick={() => void run(() => api('read', { peer, friendshipId, through }))}>全部标为已读</Button>
    </div>}
    {/* Reserve the jump row while a hit is selected so new messages don't shrink its viewport. */}
    {(showLatest || (searching && hit)) && <div className="spark-row spark-unread" aria-hidden={!showLatest}>
      {pending && <span className="spark-subtle" role="status">有新消息尚未显示</span>}
      <Button size="sm" icon={<IconChevronDownOutlineRegular />} onClick={jumpToLatest}>回到最新消息</Button>
    </div>}
  </>
}
