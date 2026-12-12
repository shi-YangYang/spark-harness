import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, CircleAlert, CodeXml, Forward, Lightbulb, ListChecks } from 'lucide-react'
import type { Entry, Progress, StudioState } from '../../../src/shared/studio.ts'
import type { Friend } from '../../../src/shared/team.ts'
import { api, describe } from '../api.ts'
import type { Navigate } from '../navigation.tsx'
import { Avatar, Button, CopyButton, Modal, Spinner, stamp } from '../ui.tsx'
import { Article } from './Article.tsx'
import { Composer, type DraftProps } from './Composer.tsx'
import { Feed } from './Feed.tsx'
import { InteractionCard } from './Interactions.tsx'

const ideas = [
  { icon: CodeXml, title: '读懂项目', text: '请阅读当前项目，简要介绍它的用途、目录结构和启动方式。' },
  { icon: ListChecks, title: '制定计划', text: '请帮我把下面的需求拆分成可执行的步骤：' },
  { icon: Lightbulb, title: '整理思路', text: '请帮我整理这些想法，提炼重点和待解决的问题：' },
]

function Welcome({ children, suggest }: { children: ReactNode; suggest: (text: string) => void }) {
  return <section className="welcome">
    <div className="intro column">
      <figure aria-hidden="true" className="constellation">
        <svg viewBox="0 0 240 112" fill="none">
          <g stroke="#c9c3fc" strokeWidth="1">
            <ellipse cx="120" cy="57" rx="100" ry="25" transform="rotate(-14 120 57)" />
            <ellipse cx="120" cy="57" rx="94" ry="26" transform="rotate(15 120 57)" strokeDasharray="2 4" />
          </g>
          <g fill="#9283f6"><circle cx="29" cy="86" r="3.6" /><circle cx="198" cy="27" r="4.5" />
            <circle cx="54" cy="52" r="2" /><circle cx="209" cy="84" r="1.8" /></g>
          <path fill="#e6a44b" d="M70 12q1 7 8 8-7 1-8 8-1-7-8-8 7-1 8-8Z" />
          <path fill="#7965eb" d="M170 78q1 9 10 10-9 1-10 10-1-9-10-10 9-1 10-10Z" />
        </svg>
        <img src="/spark.svg" width={60} height={60} alt="" />
      </figure>
      <h2>今天想做点什么？</h2>
      {children}
      <div className="ideas">
        {ideas.map(({ icon: Icon, title, text }) => <Button variant="outline" size="sm" key={title}
          onClick={() => suggest(text)}><Icon />{title}</Button>)}
      </div>
    </div>
  </section>
}

function Share({ friends, choose, contacts, close }: {
  friends: Friend[]; choose: (friend: Friend) => void; contacts: () => void; close: () => void
}) {
  return <Modal title="发给好友助手" onClose={close}>
    <p className="muted">只把这条回复填入草稿。发送前请检查内容，移除不想分享的信息。</p>
    <div className="share-list">
      {friends.map(friend => <button key={friend.friendshipId} className="contact-row"
        aria-label={'选择 @' + friend.handle} onClick={() => choose(friend)}>
        <Avatar user={friend} />
        <div className="grow identity">
          <div className="truncate">{friend.displayName}</div><small className="truncate">@{friend.handle}</small>
        </div>
        <ArrowRight />
      </button>)}
    </div>
    {!friends.length && <Button variant="soft" onClick={contacts}>前往通讯录添加好友</Button>}
  </Modal>
}

function PersonalEntry({ item, select }: { item: Entry; select: () => void }) {
  if (item.role === 'error') return <div className="error error-entry flex"><CircleAlert />{item.text}</div>
  if (item.role === 'user') return <article className="own">
    <div className="bubble">
      {item.image && <img alt={item.image.name || '图片'} src={'data:' + item.image.mimeType + ';base64,' + item.image.data} />}
      {item.text}
    </div>
    <div className="flex entry-tools"><time>{stamp(item.time, true)}</time>{item.text && <CopyButton text={item.text} />}</div>
  </article>
  return <article className="assistant">
    <div className="author flex"><img src="/spark.svg" width={25} height={25} alt="" />个人助手<time>{stamp(item.time, true)}</time></div>
    <Article text={item.text} />
    <div className="flex entry-tools">
      <CopyButton text={item.text} />
      <Button variant="ghost" size="sm" onClick={select}><Forward />发给好友助手</Button>
    </div>
  </article>
}

function ProgressCard({ progress }: { progress: Progress }) {
  return <div className="progress stack">
    <div className="flex progress-status" role="status"><Spinner />{progress.status}</div>
    {progress.events.length > 1 && <details>
      <summary>查看步骤 · {progress.events.length}</summary>
      <ol>{progress.events.map((event, i) => <li key={i}>{event}</li>)}</ol>
    </details>}
    {progress.partial && <Article text={progress.partial} />}
    {progress.interactions.map(item => <InteractionCard key={item.id} item={item} />)}
  </div>
}

export function Personal({ state, id, go, share, draft, update }: DraftProps & {
  state: StudioState; id?: string; go: Navigate; share: (friend: Friend, text: string) => void
}) {
  const [entries, setEntries] = useState<Entry[]>()
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [sharing, setSharing] = useState('')
  const progress = state.active?.sessionId === id ? state.active : null
  const updatedAt = state.sessions.find(s => s.id === id)?.updatedAt
  const running = Boolean(progress)
  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    void api('personal', { sessionId: id }, controller.signal).then(data => {
      if (controller.signal.aborted) return
      setEntries(data)
      setError('')
    }).catch(e => { if (!controller.signal.aborted) setError(describe(e)) })
    return () => controller.abort()
  }, [id, updatedAt, running, reload])

  const composer = <>
    {state.active && !progress && <Button variant="soft" size="sm" className="other-turn"
      onClick={() => go({ page: 'personal', id: state.active!.sessionId })}>
      <Spinner />另一个对话正在运行，前往查看<ArrowRight />
    </Button>}
    <Composer draft={draft} update={update} mode="personal" preferences={state.preferences}
      configure={() => go({ page: 'settings' })} running={Boolean(state.active)}
      stop={progress ? () => api('stop', { sessionId: progress.sessionId }) : undefined}
      onSend={async ({ text, image }) => {
        const result = await api('run', { sessionId: id, text, image })
        if (!id) go({ page: 'personal', id: result.sessionId })
      }} />
  </>
  if (!id) return <Welcome suggest={text => {
    update({ ...draft, text: draft.text ? draft.text + '\n' + text : text })
    document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
  }}>{composer}</Welcome>

  return <>
    <Feed first={entries?.[0]?.id} last={entries?.at(-1)?.id}>
      {error ? <div className="flex error">{error}
        <Button size="sm" variant="outline" onClick={() => setReload(n => n + 1)}>重试</Button>
      </div> : !entries && <div className="empty-block"><Spinner /></div>}
      {entries?.map(item => <PersonalEntry key={item.id} item={item} select={() => setSharing(item.text)} />)}
      {progress && <ProgressCard progress={progress} />}
    </Feed>
    <div className="compose-bottom column">{composer}</div>
    {sharing && <Share friends={state.team.snapshot?.friends ?? []} close={() => setSharing('')}
      choose={friend => share(friend, sharing)} contacts={() => go({ page: 'contacts' })} />}
  </>
}
