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

type Props = { client: Team; team: TeamState; friend: Friend }

function Answer({ client, team, friend, id }: Props & { id: number }) {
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

function Entry({ message, quote, ...props }: Props & { message: Message; quote?: Message }) {
  const { kind, text, createdAt, from } = message
  const own = from !== props.friend.handle
  return <article className="spark-entry" data-own={own}>
    <small className="spark-row spark-subtle">
      {kind === 'ask' && <Tag tone="info">{own ? '问对方助手' : '问我的助手'}</Tag>}
      {kind === 'reply' && <Tag>{own ? '我的助手' : '对方助手'}</Tag>}
      <time dateTime={new Date(createdAt).toISOString()}>{date.format(createdAt)}</time>
    </small>
    {quote && <QuotePreview text={quote.text} />}
    {/* Team content is plain text: no local file links, tools or embedded remote images. */}
    {own ? <UserMessageBubble>{text}</UserMessageBubble> : <div className="spark-message">{text}</div>}
    {!own && kind === 'ask' && <Answer {...props} id={message.id} />}
  </article>
}

export function History(props: Props) {
  const { client, friend } = props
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
  const scroller = useRef<HTMLDivElement>(null)
  const previous = useRef<{ savedHeight: number; first: number } | null>(null)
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

  function more() {
    if (!first) return
    void run(async () => {
      const older = await api('history', { peer, friendshipId, before: first })
      if (!scroller.current) return
      previous.current = { first, savedHeight: scroller.current.scrollHeight }
      setPage(p => p?.messages[0]?.id === first
        ? { messages: [...older.messages, ...p.messages], hasMore: older.hasMore } : p)
    })
  }

  useLayoutEffect(() => {
    const node = scroller.current!
    if (previous.current && first && first < previous.current.first) {
      node.scrollTop += node.scrollHeight - previous.current.savedHeight
    } else if (!away) {
      node.scrollTop = node.scrollHeight
    }
    previous.current = null
  }, [first, last, away])

  // Only acknowledge a visible, up-to-date tail. Scrolling through older pages
  // or receiving updates in a background tab must not clear the unread count.
  useEffect(() => {
    if (away || !unread || !last || last !== newest) return
    const read = () => {
      if (!document.hidden) void api('read', { peer, friendshipId, through: last })
        .catch(error => client.alert(describe(error)))
    }
    read()
    document.addEventListener('visibilitychange', read)
    return () => document.removeEventListener('visibilitychange', read)
  }, [away, unread, last, newest, peer, friendshipId, client])

  return <>
    <div className="spark-log" role="log" aria-label="对话内容" ref={scroller} onScroll={event => {
      const node = event.currentTarget
      setAway(node.scrollHeight - node.scrollTop - node.clientHeight > 40)
    }}>
      {error ? <div className="spark-row spark-error" role="alert">{error}
        <Button size="sm" onClick={() => setCycle(n => n + 1)}>重试</Button>
      </div> : !page && <StateDot state="ongoing" />}
      {page?.hasMore && <Button size="sm" disabled={busy} onClick={more}>加载更早消息</Button>}
      {page && !messages.length && <span className="spark-subtle">发一条私信，或向对方的助手提问。</span>}
      {messages.map(message => <Entry key={message.id} {...props} message={message}
        quote={message.replyTo ? index.get(message.replyTo) : undefined} />)}
    </div>
    {away && <Button size="sm" icon={<IconChevronDownOutlineRegular />}
      onClick={() => setAway(false)}>回到最新消息</Button>}
  </>
}
