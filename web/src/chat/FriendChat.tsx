import { useEffect, useRef, useState } from 'react'
import { Bot, ChevronUp, RefreshCw, Sparkles } from 'lucide-react'
import { clsx } from 'clsx'
import type { Friend, HistoryPage, Message } from '../../../src/shared/team.ts'
import type { TeamState } from '../../../src/shared/studio.ts'
import { api, describe } from '../api.ts'
import { Avatar, Button, CopyButton, Spinner, stamp, useAction, useFeedback } from '../ui.tsx'
import { Article } from './Article.tsx'
import { Composer, type DraftProps } from './Composer.tsx'
import { Feed } from './Feed.tsx'

/** After a long disconnect the newest page may no longer overlap. Never imply it is continuous. */
function mergeLatest(old: HistoryPage | undefined, next: HistoryPage): HistoryPage {
  if (!old?.messages.length || !next.hasMore || !next.messages.length) return next
  const start = old.messages.findIndex(m => m.id === next.messages[0].id)
  if (start < 0) return next
  return { messages: [...old.messages.slice(0, start), ...next.messages], hasMore: old.hasMore }
}

function useThread(friend: Friend) {
  const { handle: peer, friendshipId } = friend
  const newest = friend.last?.id
  const [page, setPage] = useState<HistoryPage>()
  const [error, setError] = useState('')
  const [cycle, setCycle] = useState(0)
  const seen = useRef(0)
  const { busy, perform } = useAction()
  const { message } = useFeedback()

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
    const before = page?.messages[0]?.id
    if (!before) return
    void perform(async () => {
      const older = await api('history', { peer, friendshipId, before })
      setPage(p => p?.messages[0]?.id === before ? {
        messages: [...older.messages, ...p.messages], hasMore: older.hasMore,
      } : p)
    })
  }

  function read() {
    const through = page?.messages.at(-1)?.id
    if (!friend.unread || !through || seen.current >= through) return
    seen.current = through
    void api('read', { peer, friendshipId, through }).catch(e => {
      if (seen.current === through) seen.current = 0
      message(describe(e), true)
    })
  }

  return { page, error, retry: () => setCycle(n => n + 1), more, busy, read }
}

function AnswerAction({ team, id, friend }: { team: TeamState; id: number; friend: Friend }) {
  const { busy, perform } = useAction()
  const failure = team.failures[id]
  if (team.answering.includes(id)) return <small className="flex"><Spinner />助手正在答复</small>
  if (!team.pending.includes(id)) return null
  return <div className="answer-action">
    {failure && <p className="error">{failure}</p>}
    <Button variant="soft" size="sm" disabled={busy || !!team.answering.length}
      title="只将这一条问题发给模型，生成后直接发回好友；可能产生费用"
      onClick={() => void perform(() => api('answer', { peer: friend.handle, friendshipId: friend.friendshipId, id }))}>
      {failure ? <><RefreshCw />重试答复</> : <><Sparkles />让助手答复</>}
    </Button>
  </div>
}

function FriendMessage({ item, quote, friend, team }: {
  item: Message; quote?: Message; friend: Friend; team: TeamState
}) {
  const own = item.from !== friend.handle
  const answer = item.kind === 'reply'
  const ask = item.kind === 'ask'
  return <article className={clsx('friend-message', own && 'own', answer && 'bot-reply')}>
    <div className="message-meta flex">
      {(ask || answer) && <small className="flex">
        <Bot />{ask ? (own ? '问对方助手' : '问我的助手') : (own ? '我的助手' : '对方助手')}
      </small>}
      <time>{stamp(item.createdAt, true)}</time>
    </div>
    <div className="bubble">
      {quote && <div className="quote truncate" title={quote.text}>{quote.text}</div>}
      {answer ? <Article text={item.text} /> : item.text}
    </div>
    <div className="entry-tools flex">
      {!own && ask && <AnswerAction id={item.id} friend={friend} team={team} />}
      <CopyButton text={item.text} />
    </div>
  </article>
}

export function FriendChat({ friend, team, draft, update }: DraftProps & { friend: Friend; team: TeamState }) {
  const { page, error, retry, more, busy, read } = useThread(friend)
  const messages = page?.messages ?? []
  const index = new Map(messages.map(m => [m.id, m]))
  return <>
    <Feed first={messages[0]?.id} last={messages.at(-1)?.id} onSeen={read}>
      {error ? <div className="flex error">{error}
        <Button variant="outline" size="sm" onClick={retry}>重试</Button>
      </div> : !page && <div className="empty-block"><Spinner /></div>}
      {page?.hasMore && <Button className="load-more" variant="ghost" size="sm" disabled={busy} onClick={more}>
        {busy ? <Spinner /> : <ChevronUp />}加载更早消息
      </Button>}
      {page && !messages.length && <div className="friend-empty">
        <Avatar user={friend} large />
        <h2>{friend.displayName}</h2>
        <p>发一条私信，或向对方的助手提问。</p>
      </div>}
      {messages.map(m => <FriendMessage key={m.id} item={m} friend={friend} team={team}
        quote={m.replyTo ? index.get(m.replyTo) : undefined} />)}
    </Feed>
    <div className="compose-bottom column">
      {draft.kind === 'ask' && <small className="ask-note flex"><Bot />对方和助手都能看到这条提问，请勿发送敏感内容。</small>}
      <Composer draft={draft} update={update} mode="friend" name={friend.displayName}
        onSend={async ({ text, kind, clientId }) => {
          await api('send', { peer: friend.handle, friendshipId: friend.friendshipId, text, kind, clientId })
        }} />
    </div>
  </>
}
