import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Button, IconChevronDownOutlineRegular, QuotePreview, StateDot, Tag, UserMessageBubble,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend, HistoryPage, Message } from '../../src/shared/team.ts'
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

export function Answer({ client, team, friend, id }: Props & { id: number }) {
  const { busy, run } = useAction(client)
  if (team.answering.includes(id)) return <small className="spark-row"><StateDot state="ongoing" />助手正在答复</small>
  if (!team.pending.includes(id)) return null
  const failure = team.failures[id]
  return <>
    {failure && <small role="alert" className="spark-error">{failure}</small>}
    <Button variant="outline" size="sm" disabled={busy || team.answering.length > 0}
      title="只将这条提问交给模型，答复直接发回好友，可能产生费用"
      onClick={() => void run(() => api('answer', { peer: friend.handle, friendshipId: friend.friendshipId, id }))}>
      {failure ? '重试答复' : '让助手答复'}
    </Button>
  </>
}

const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

export function MessageTime({ createdAt }: { createdAt: number }) {
  return <time dateTime={new Date(createdAt).toISOString()}>{date.format(createdAt)}</time>
}

function Entry({ message, quote, ...props }: Props & { message: Message; quote?: Message }) {
  const { kind, text, createdAt, from } = message
  const own = from !== props.friend.handle
  return <article className="spark-entry" data-own={own} data-message-id={message.id}>
    <small className="spark-row spark-subtle">
      {kind === 'ask' && <Tag tone="info">{own ? '问对方助手' : '问我的助手'}</Tag>}
      {kind === 'reply' && <Tag>{own ? '我的助手' : '对方助手'}</Tag>}
      <MessageTime createdAt={createdAt} />
    </small>
    {quote && <QuotePreview text={quote.text} />}
    {/* Team content is plain text: no local file links, tools or embedded remote images. */}
    {own ? <UserMessageBubble>{text}</UserMessageBubble> : <div className="spark-message">{text}</div>}
    {!own && kind === 'ask' && <Answer {...props} id={message.id} />}
  </article>
}

export function History(props: Props & { obscured: boolean }) {
  const { client, friend, team, obscured } = props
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
  // Last pinned offset, or null while reading older messages. Scroll events and
  // ResizeObserver callbacks can both run before React commits the button state.
  const pinnedTop = useRef<number | null>(0)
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
    pinnedTop.current = reading ? null : node.scrollTop
    setAway(reading)
  }

  function toLatest(node: HTMLElement) {
    if (!node.clientHeight) return
    node.scrollTop = node.scrollHeight
    rememberPosition(node)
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
    } else if (pinnedTop.current !== null) {
      // A scroll up can precede its scroll event when a new page is committed.
      if (node.scrollTop < pinnedTop.current && awayFromTail(node)) rememberPosition(node)
      else toLatest(node)
    }
    previous.current = null
  }, [first, last, obscured])

  useLayoutEffect(() => {
    const node = scroller.current!
    const observer = new ResizeObserver(() => {
      // Resizing itself can clamp scrollTop. Honor the last observed scroll intent.
      if (pinnedTop.current !== null) toLatest(node)
    })
    observer.observe(node) // viewport, including composer height changes
    observer.observe(content.current!) // wrapping and inline controls
    return () => observer.disconnect()
  }, [])

  // Only acknowledge a visible, up-to-date tail. Scrolling through older pages
  // or receiving updates in a background tab must not clear the unread count.
  useEffect(() => {
    if (obscured || away || !unread || missing || !through) return
    const read = () => {
      // A prepend can move the viewport before React commits the new scroll state.
      const node = scroller.current
      if (document.hidden || !node?.clientHeight || pinnedTop.current === null || awayFromTail(node)) return
      void api('read', { peer, friendshipId, through }).catch(error => client.alert(describe(error)))
    }
    read()
    document.addEventListener('visibilitychange', read)
    return () => document.removeEventListener('visibilitychange', read)
  }, [obscured, away, unread, missing, through, peer, friendshipId, client])

  return <>
    <div className="spark-log" role="log" aria-label="对话内容" ref={scroller}
      onScroll={({ currentTarget: node }) => {
        if (node.scrollTop !== pinnedTop.current) rememberPosition(node)
      }}>
      <div className="spark-log-content" ref={content}>
        {error ? <div className="spark-row spark-error" role="alert">{error}
          <Button size="sm" onClick={() => setCycle(n => n + 1)}>重试</Button>
        </div> : !page && <StateDot state="ongoing" />}
        {page?.hasMore && <Button size="sm" disabled={busy} onClick={() => more()}>加载更早消息</Button>}
        {page && !messages.length && <span className="spark-subtle">发一条私信，或向对方的助手提问。</span>}
        {messages.map(message => <Entry key={message.id} {...props} message={message}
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
  </>
}
