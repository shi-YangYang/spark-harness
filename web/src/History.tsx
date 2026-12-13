import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Button, IconChevronDownOutlineRegular, isBehindModal, Modal, QuotePreview, StateDot, Tag, UserMessageBubble,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend, HistoryPage, Message } from '../../src/shared/team.ts'
import { Answer, matchesQuestion, MessageTime, QuestionContent, type QuestionLookup } from './MessageParts.tsx'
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

function Entry({ message, quote, onLookup, ...props }: Props & {
  message: Message; quote?: Message; onLookup: (lookup: QuestionLookup) => void
}) {
  const { kind, text, createdAt, from, to, replyTo } = message
  const own = from !== props.friend.handle
  const target = kind === 'reply' && replyTo ? { id: replyTo, from: to, to: from } : undefined
  const cached = target && quote && matchesQuestion(quote, target) ? quote : undefined
  return <article className="spark-entry" data-own={own} data-message-id={message.id}>
    <small className="spark-row spark-subtle spark-entry-meta">
      {kind === 'ask' && <Tag tone="info">{own ? '问对方助手' : '问我的助手'}</Tag>}
      {kind === 'reply' && <Tag>{own ? '我的助手' : '对方助手'}</Tag>}
      <MessageTime createdAt={createdAt} />
      {target && <Button size="sm" variant="outline" aria-haspopup="dialog" onClick={() => onLookup({ target, cached })}>
        查看原提问
      </Button>}
    </small>
    {cached && <QuotePreview text={cached.text} />}
    {/* Team content is plain text: no local file links, tools or embedded remote images. */}
    {own ? <UserMessageBubble>{text}</UserMessageBubble> : <div className="spark-message">{text}</div>}
    {!own && kind === 'ask' && <Answer {...props} id={message.id} />}
  </article>
}

export function History(props: Props & { obscured: boolean }) {
  const { client, friend, team } = props
  const [lookup, setLookup] = useState<QuestionLookup>()
  const obscured = props.obscured || !!lookup
  const { issue } = client.useView()
  const { handle: peer, friendshipId, unread } = friend
  const newest = friend.last?.id
  const [page, setPage] = useState<HistoryPage>()
  const [error, setError] = useState('')
  const [cycle, setCycle] = useState(0)
  const { busy, run } = useAction(client)
  const messages = page?.messages ?? []
  const index = new Map(messages.map(item => [item.id, item]))
  const first = messages[0]?.id
  const last = messages.at(-1)?.id
  const through = !error && !issue && !team.error && team.status === 'online' && last === newest ? last : undefined
  // The relay counts incoming messages only. Its read cursor covers the entire prefix.
  const incoming = (message: Message) => message.from === peer
  const missing = Math.max(0, unread - messages.filter(incoming).length)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const previous = useRef<{ savedHeight: number; first: number; reveal?: number } | null>(null)
  // Track both edges of the last pinned viewport, or null while reading history.
  const pinned = useRef<{ top: number; bottom: number } | null>({ top: 0, bottom: 0 })
  const readThrough = useRef<number | undefined>(undefined)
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

  // Only acknowledge a visible, up-to-date tail. Scrolling through older pages
  // or receiving updates in a background tab must not clear the unread count.
  useEffect(() => {
    if (obscured || away || !unread || missing || !through) return
    const read = () => {
      observer.disconnect()
      const node = scroller.current
      if (document.hidden || !node || through === readThrough.current) return
      // The drawer toggles inert on the main column. Other host dialogs are
      // body portals. Watch only the active blocker, then recheck the whole stack.
      const inert = node.closest('[inert]')
      if (inert) {
        observer.observe(inert, { attributeFilter: ['inert'] })
        return
      }
      if (isBehindModal(node)) {
        observer.observe(document.body, { childList: true })
        return
      }
      // A prepend can move the viewport before React commits the new scroll state.
      if (!node.clientHeight || !pinned.current || awayFromTail(node)) return
      readThrough.current = through
      void api('read', { peer, friendshipId, through }).catch(error => {
        if (readThrough.current === through) readThrough.current = undefined
        client.alert(describe(error))
      })
    }
    const observer = new MutationObserver(read)
    read()
    document.addEventListener('visibilitychange', read)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', read)
    }
  }, [obscured, away, unread, missing, through, peer, friendshipId, client])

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
        {page && !messages.length && <span className="spark-subtle">发一条私信，或向对方的助手提问。</span>}
        {messages.map(message => <Entry key={message.id} {...props} message={message} onLookup={setLookup}
          quote={message.replyTo ? index.get(message.replyTo) : undefined} />)}
      </div>
    </div>
    {through && missing > 0 && <div className="spark-row spark-unread">
      <span className="spark-subtle" role="status">还有 {missing} 条更早的未读消息</span>
      {page?.hasMore && <Button size="sm" variant="outline" disabled={busy}
        onClick={() => more(true)}>加载更早未读</Button>}
      <Button size="sm" disabled={busy}
        onClick={() => void run(() => api('read', { peer, friendshipId, through }))}>全部标为已读</Button>
    </div>}
    {away && <Button size="sm" icon={<IconChevronDownOutlineRegular />}
      onClick={() => toLatest(scroller.current!)}>回到最新消息</Button>}
    {lookup && <Modal open title="原提问" closeLabel="关闭" onClose={() => setLookup(undefined)}
      className="spark-modal" contentClassName="spark-scroll">
      <QuestionContent key={lookup.target.id} source="original" friend={friend} {...lookup} />
    </Modal>}
  </>
}
