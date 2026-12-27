import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  Button, IconChevronDownOutlineRegular, isBehindModal, StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../../src/shared/studio.ts'
import type { Friend, HistoryPage, Message } from '../../../src/shared/team.ts'
import { useAccessConnection } from './AgentAccess.tsx'
import { HistorySearch, type HistoryHit } from './HistorySearch.tsx'
import { HistoryEntry } from './HistoryEntry.tsx'
import { TaskProgress } from './MessageParts.tsx'
import { useHistoryWindow } from './useHistoryWindow.tsx'
import { api, describe, useAction, type Team } from '../team.ts'

type HistoryView = HistoryPage & { pending?: HistoryPage }
const emptyMessages: Message[] = []

function mergeLatest(old: HistoryView | undefined, next: HistoryPage, reading: boolean): HistoryView {
  if (!old?.messages.length || !next.hasMore || !next.messages.length) return next
  const start = old.messages.findLastIndex(m => m.id === next.messages[0].id)
  // Don't join disconnected pages or replace the reader's place. Even after
  // closing search, keep only the freshest separate page until an explicit jump.
  if (start < 0) return reading || old.pending ? { ...old, pending: next } : next
  // Relay messages are immutable. Keep already loaded objects (and measured
  // heights) for the overlap instead of invalidating the entire latest page.
  const tail = next.messages.map((message, i) =>
    message.id === old.messages[start + i]?.id ? old.messages[start + i] : message)
  return { messages: [...old.messages.slice(0, start), ...tail], hasMore: old.hasMore }
}

function awayFromTail(node: HTMLElement) {
  // scrollTop can be fractional even though scrollHeight and clientHeight are rounded.
  return node.scrollHeight - node.scrollTop - node.clientHeight > 1
}

// Count back only through incoming rows. A newer question of ours may
// follow all of the unread replies, or appear between them.
function openingUnread(messages: Message[], friend: Friend, me?: string) {
  const tail = messages.at(-1)
  if (tail?.from !== friend.last?.from || tail?.to !== friend.last?.to) return
  let remaining = friend.unread
  for (let i = messages.length - 1; i >= 0; i--) {
    const { id, from, to } = messages[i]
    if (from === me && to === friend.handle) continue
    if (from !== friend.handle || to !== me) return
    if (--remaining === 0) return id
  }
}

function visibleLog(node: HTMLElement) {
  return !document.hidden && node.isConnected &&
    !node.closest('[inert],[hidden],[aria-hidden="true"]') && !isBehindModal(node)
}

function revealStart(node: HTMLElement, id?: number, minHeight = 0) {
  const target = id && node.querySelector(`[data-message-id="${id}"]`)
  if (!target) return false
  const rect = target.getBoundingClientRect()
  if (rect.height <= minHeight) return false
  // The browser clamps this to the tail if the rest already fits.
  node.scrollTop += rect.top - node.getBoundingClientRect().top
  return true
}

function firstHitLine(node: HTMLElement) {
  const mark = node.querySelector('.spark-bubble mark')
  const rect = mark?.getClientRects()[0]
  if (!mark || !rect) return
  // Inline rects omit the line's leading. Keep the lower half in view too,
  // without using the height of a whole paragraph or a multi-line match.
  const leading = parseFloat(getComputedStyle(mark).lineHeight) - rect.height
  return { rect, below: Math.max(0, Math.ceil(leading / 2)) }
}

type Props = { client: Team; team: TeamState; friend: Friend }
const initialPin = { top: 0, bottom: 0, width: 0, height: 0 }
type Pin = typeof initialPin | null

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
    const readable = () => {
      if (sent.current || !pinned.current || awayFromTail(node) || !visibleLog(node)) return false
      // At the bottom, a task control or our own messages may be the only
      // visible content. Wait for at least one line of the incoming text.
      const body = node.querySelector(`[data-message-id="${through}"] .spark-message`)
      if (!body) {
        setClipped(true)
        return false
      }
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
    blocker.observe(content.current!, { childList: true })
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
  const messages = page?.messages ?? emptyMessages
  const me = team.user?.handle
  const attempt = client.drafts.useUnconfirmed(friendshipId)
  // Replies and the read cursor concern the entire contiguous history, not
  // the small subset of rows that happens to be mounted.
  const { index, answered, received, latestIncoming, answeredDraft } = useMemo(() => {
    const index = new Map<number, number>()
    const answered = new Set<number>()
    let received = 0
    let latestIncoming: number | undefined
    let answeredDraft: typeof attempt
    for (const [i, { id, kind, from, to, replyTo }] of messages.entries()) {
      index.set(id, i)
      if (from === peer) {
        received++
        latestIncoming = id
      }
      if (kind !== 'reply' || !replyTo) continue
      if (!((from === peer && to === me) || (from === me && to === peer))) continue
      const question = index.get(replyTo)
      const ask = question === undefined ? undefined : messages[question]
      if (ask?.kind !== 'ask' || ask.from !== to || ask.to !== from) continue
      answered.add(replyTo)
      if (attempt && ask.from === me && ask.clientId === attempt.clientId && ask.text === attempt.text) {
        answeredDraft = attempt
      }
    }
    return { index, answered, received, latestIncoming, answeredDraft }
  }, [messages, peer, me, attempt])
  useLayoutEffect(() => {
    if (answeredDraft) client.drafts.markAnswered(friendshipId, answeredDraft)
  }, [client, friendshipId, answeredDraft])
  const first = messages[0]?.id
  const tail = messages.at(-1)
  const last = tail?.id
  // Keep one Tab stop for the bubbles, even after loading many earlier pages.
  const [focusId, setFocusId] = useState<number>()
  const tabStop = focusId && index.has(focusId) ? focusId : last
  const pending = page?.pending
  const upToDate = !!page && (pending?.messages.at(-1)?.id ?? last) === newest
  const through = online && !error && upToDate && !pending ? last : undefined
  // The relay counts incoming messages only. Its read cursor covers the entire prefix.
  const missing = Math.max(0, unread - received)
  const receipt = unread && !missing ? latestIncoming : undefined
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const previous = useRef<{ savedHeight: number; first: number; reveal?: number } | null>(null)
  // Track the last pinned viewport, or null while reading history.
  const pinned = useRef<Pin>(initialPin)
  const opening = useRef(unread > 0)
  const displayedTail = useRef<number | undefined>(undefined)
  const [away, setAway] = useState(false)
  const [hit, setHit] = useState<HistoryHit>()
  const rows = useHistoryWindow(messages, index, scroller, tabStop, hit?.id)
  const loadingOlder = useRef<AbortController | undefined>(undefined)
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

  useLayoutEffect(() => () => loadingOlder.current?.abort(), [peer, friendshipId, online])

  function more(showUnread = false) {
    if (!online || !first || loadingOlder.current) return
    void run(async () => {
      const controller = new AbortController()
      loadingOlder.current = controller
      try {
        const older = await api('history', { peer, friendshipId, before: first }, controller.signal)
        if (controller.signal.aborted || !scroller.current) return
        // A page can start with read messages or contain only our own.
        const reveal = showUnread
          ? (older.messages.filter(m => m.from === peer).slice(-missing)[0] ?? older.messages[0])?.id : undefined
        if (reveal) rows.reveal(reveal)
        previous.current = { first, savedHeight: scroller.current.scrollHeight, reveal }
        setPage(p => p?.messages[0]?.id === first
          ? { ...p, messages: [...older.messages, ...p.messages], hasMore: older.hasMore } : p)
      } catch (e) {
        if (!controller.signal.aborted) throw e
      } finally {
        loadingOlder.current = undefined
      }
    })
  }

  function rememberPosition(node: HTMLElement) {
    const reading = awayFromTail(node)
    pinned.current = reading || searching ? null : {
      top: node.scrollTop, bottom: node.scrollHeight, width: node.clientWidth, height: node.clientHeight,
    }
    if (!pinned.current) opening.current = false
    rows.remember(node, !!pinned.current)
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
    pinned.current = initialPin
    setPage(p => p?.pending ?? p)
  }

  function followTail(node: HTMLElement, prior?: number) {
    const pin = pinned.current
    if (!pin || !node.clientHeight) return
    // A growing viewport clamps scrollTop to keep the old end visible. New rows
    // can arrive before the browser reports that resize or the resulting scroll.
    const clamped = Math.abs(node.scrollTop + node.clientHeight - pin.bottom) <= 1
    // A second resize can shrink the log or rewrap its rows before the first
    // scroll event. Only treat a lower offset in a stable viewport as scrolling up.
    const resized = node.clientWidth !== pin.width || node.clientHeight !== pin.height
    if (node.scrollTop < pin.top && !clamped && !resized) return rememberPosition(node)
    // Decide once on the first loaded page, before paint or any read timer.
    if (opening.current && page) {
      opening.current = false
      if (!searching && through && receipt && revealStart(node, openingUnread(messages, friend, me))) {
        return rememberPosition(node)
      }
    } else if (prior && through && !searching && !obscured && tail?.kind === 'reply' && tail.from === peer &&
      tail.replyTo === prior && messages.at(-2)?.id === prior && answered.has(prior) && visibleLog(node)) {
      // The verified question was already on screen. Only a single new
      // answer taller than the viewport needs a different reading position.
      if (revealStart(node, tail.id, node.clientHeight)) return rememberPosition(node)
    }
    toLatest(node)
  }

  useLayoutEffect(() => {
    const node = scroller.current!
    // Consume the transition even when reading or covered. A resize, refresh
    // or explicit jump must never replay the arrival of this answer.
    const prior = displayedTail.current
    displayedTail.current = last
    rows.measure(node)
    const saved = previous.current
    if (saved && first && first < saved.first) {
      if (!revealStart(node, saved.reveal) && !rows.restore(node)) node.scrollTop += node.scrollHeight - saved.savedHeight
      rememberPosition(node)
    } else if (pinned.current) followTail(node, prior)
    else {
      rows.restore(node)
      rememberPosition(node)
    }
    previous.current = null
  }, [first, last, obscured, searching, rows.spans])

  useLayoutEffect(() => {
    const node = scroller.current!
    let height = node.clientHeight
    const observer = new ResizeObserver(() => {
      rows.measure(node)
      if (pinned.current) return followTail(node)
      rows.restore(node)
      const next = node.clientHeight
      if (searching && next < height) {
        // Only reveal the part lost to this resize. Don't pull a reader back to a hit they left.
        const line = firstHitLine(node)
        if (line && line.rect.height <= next) {
          const bottom = line.rect.bottom - node.getBoundingClientRect().top
          const edge = bottom + Math.min(line.below, next - line.rect.height)
          if (next < edge && bottom <= height) node.scrollTop += Math.ceil(Math.min(height, edge) - next)
        }
      }
      height = next
      rememberPosition(node)
    })
    observer.observe(node) // viewport, including composer height changes
    observer.observe(content.current!) // wrapping and inline controls
    return () => observer.disconnect()
  }, [searching, rows.spans])

  useLayoutEffect(() => {
    if (!searching) return setHit(undefined)
    if (!hit) return
    const node = scroller.current!
    // A reply can span many screens. Center the first line of the actual
    // match inside the log, without moving focus or scrolling the workspace.
    const line = firstHitLine(node)?.rect
    if (!line) return
    node.scrollTop += line.top - node.getBoundingClientRect().top - (node.clientHeight - line.height) / 2
    rememberPosition(node)
    setFocusId(hit.id)
  }, [hit, searching])

  return <>
    {searching && <HistorySearch messages={messages} hit={hit} onSelect={setHit} busy={busy || !online}
      onMore={page?.hasMore ? () => more() : undefined} onClose={closeSearch} />}
    <div className="spark-log" role="log" aria-label="对话内容" ref={scroller}
      onFocusCapture={event => {
        const id = event.target.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
        if (id) setFocusId(Number(id))
      }}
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
        {rows.render(i => {
          const message = messages[i]
          const done = answered.has(message.id)
          const progress = message.from === peer && message.kind === 'ask' && !done
            ? <TaskProgress client={client} team={team} friend={friend} id={message.id} /> : undefined
          return <HistoryEntry key={message.id} peer={peer} message={message} previous={messages[i - 1]}
            hit={searching && hit?.id === message.id ? hit : undefined}
            tabStop={message.id === tabStop} answered={done} progress={progress} />
        })}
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
