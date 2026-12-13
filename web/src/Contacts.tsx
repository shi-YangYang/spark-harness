import { useId, useLayoutEffect, useRef, useState, type Ref } from 'react'
import {
  Button, IconCloseOutlineRegular, IconMailReadOutlineRegular, IconMailUnreadOutlineRegular,
  IconPlusOutlineRegular, IconSearchOutlineRegular, IconUserOutlineRegular, IconUsersOutlineRegular,
  Input, Modal, SegmentedControl, StateDot, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend, User } from '../../src/shared/team.ts'
import { agentLabel, MessageTime } from './MessageParts.tsx'
import { api, describe, useAction, type Team } from './team.ts'

export function Identity({ user }: { user: User }) {
  return <span className="spark-grow spark-identity">
    <span>{user.displayName}</span>
    <small className="spark-subtle">@{user.handle}</small>
  </span>
}

const initials = new Intl.Segmenter()

export function FriendAvatar({ user }: { user: User }) {
  const initial = initials.segment(user.displayName).containing(0)?.segment
  return <span className="spark-avatar" aria-hidden="true" data-tint={user.handle.charCodeAt(0) % 4}>{initial}</span>
}

const directions = [{ value: 'incoming', label: '收到的' }, { value: 'outgoing', label: '已发送' }] as const
type Direction = typeof directions[number]['value']
type RequestPage = 'add' | Direction
const receipts = { request: '已发送好友申请', accept: '已添加好友', reject: '已拒绝申请', cancel: '已撤回申请' }

function Requests({ initial, team, close }: { initial: RequestPage; team: TeamState; close: () => void }) {
  const [page, setPage] = useState<RequestPage>(initial)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error?: boolean; anchor?: string }>()
  const account = useRef<HTMLInputElement>(null)
  const receipt = useRef<HTMLDivElement>(null)
  const nearby = useRef<HTMLDivElement>(null)
  const id = useId()
  const handle = input.trim().replace(/^@/, '').toLowerCase()
  const adding = page === 'add'
  const incoming = page === 'incoming'
  const users = !adding && team.snapshot?.[page]

  useLayoutEffect(() => {
    if (!notice) return
    // Keep the next Tab near the handled request, without arming a button for Enter.
    const target = adding ? account.current : nearby.current ?? receipt.current
    target?.focus({ preventScroll: true })
    const reveal = adding ? receipt.current : nearby.current
    reveal?.scrollIntoView({ block: 'nearest' })
  }, [notice, adding])

  async function change(action: keyof typeof receipts, peer: string, anchor?: string) {
    if (busy) return
    setBusy(true)
    setNotice(undefined)
    try {
      await api('friend', { action, handle: peer })
      if (action === 'request') {
        setInput('')
        setPage('outgoing')
      }
      setNotice({ text: receipts[action] + ' · @' + peer, anchor })
    } catch (error) {
      setNotice({ text: describe(error), error: true, anchor: peer })
    } finally { setBusy(false) }
  }

  const feedback = notice && <div ref={receipt} tabIndex={0} role={notice.error ? 'alert' : 'status'}
    className={notice.error ? 'spark-error' : 'spark-subtle'}>{notice.text}</div>
  const title = adding ? '添加好友' : '好友申请'
  return <Modal open headless title={title} onClose={() => { if (!busy) close() }}
    className="spark-modal spark-people-dialog spark-requests">
    <header className="spark-row">
      <h2 className="spark-grow">{title}</h2>
      <Button aria-label="关闭" disabled={busy} onClick={close}><IconCloseOutlineRegular size={16} /></Button>
    </header>
    {adding ? <form className="spark-stack spark-scroll" onSubmit={event => {
      event.preventDefault()
      if (handle) void change('request', handle)
    }}>
      <label>好友账号<Input ref={account} data-modal-autofocus value={input} placeholder="输入对方的账号或 @账号"
        disabled={busy} required pattern="\s*@?[a-zA-Z0-9_\-]{3,32}\s*" title="3–32 位字母、数字、_ 或 -"
        autoCapitalize="none" autoCorrect="off" autoComplete="off"
        onChange={event => { setInput(event.target.value); setNotice(undefined) }} /></label>
      {feedback}
      <Button type="submit" variant="primary" disabled={busy || !handle} aria-busy={busy}>
        {busy && <StateDot state="ongoing" />}发送申请
      </Button>
    </form> : <>
      <SegmentedControl id={id} options={directions} label="申请方向" value={page} disabled={busy}
        onChange={next => { setNotice(undefined); setPage(next) }} />
      {feedback}
      <div key={page} className="spark-stack spark-scroll" role="tabpanel" id={id + '-' + page + '-panel'}
        aria-labelledby={id + '-' + page} aria-busy={busy}>
        {!users ? <StateDot state="ongoing" /> : !users.length
          ? <span className="spark-subtle">{incoming ? '暂无收到的申请' : '暂无已发送的申请'}</span>
          : users.map((user, index) => {
            const next = (users[index + 1] ?? users[index - 1])?.handle
            return <div key={user.handle} className="spark-row spark-request" role="group" aria-label={'@' + user.handle}
              ref={user.handle === notice?.anchor ? nearby : undefined} tabIndex={-1}>
              <Identity user={user} />
              <div className="spark-row">
                {incoming && <Button disabled={busy} onClick={() => void change('reject', user.handle, next)}>拒绝</Button>}
                <Button variant={incoming ? 'primary' : 'outline'} disabled={busy}
                  onClick={() => void change(incoming ? 'accept' : 'cancel', user.handle, next)}>
                  {incoming ? '同意' : '撤回'}
                </Button>
              </div>
            </div>
          })}
      </div>
    </>}
  </Modal>
}

type Props = { client: Team; team: TeamState; user: User }

function Account({ client, user, team, close }: Props & { close: () => void }) {
  const [confirm, setConfirm] = useState(false)
  const { busy, run } = useAction(client)
  const online = team.status === 'online'
  return <Modal open title={confirm ? '退出团队账号？' : '我的账号'} closeLabel="关闭"
    onClose={() => { if (!busy) close() }} className="spark-modal spark-people-dialog" contentClassName="spark-scroll">
    <div className="spark-stack">
      <div className="spark-row">
        <Identity user={user} />
        <Tag tone={online ? 'success' : 'warning'}>{online ? '在线' : '离线'}</Tag>
      </div>
      {confirm ? <>
        <span>将停止本机的好友任务，并撤销绑定到本次登录的授权。已发生的操作不会撤销。</span>
        <div className="spark-row spark-logout">
          <Button disabled={busy} onClick={() => setConfirm(false)}>取消</Button>
          <Button variant="primary" className="spark-danger" disabled={busy} aria-busy={busy}
            onClick={() => void run(() => api('logout', {}))}>确认退出</Button>
        </div>
      </> : <>
        <small className="spark-subtle">团队中转 · {team.relay}</small>
        <Button variant="outline" onClick={() => setConfirm(true)}>退出登录</Button>
      </>}
    </div>
  </Modal>
}

function Contact({ friend, pending, open, restore }: {
  friend: Friend; pending: number; open: () => void; restore?: Ref<HTMLButtonElement>
}) {
  const { handle, friendshipId, last, unread } = friend
  const status = 'spark-contact-' + friendshipId
  return <Button ref={restore} className="spark-contact" aria-label={'与 @' + handle + ' 聊天'}
    aria-describedby={status} onClick={open}>
    <FriendAvatar user={friend} />
    <span className="spark-grow spark-contact-copy">
      <Identity user={friend} />
      {last && <span className="spark-subtle spark-preview" dir="auto">
        {last.kind !== 'text' && <span>{agentLabel(last, friend)}：</span>}{last.text}
      </span>}
    </span>
    <span className="spark-contact-status spark-subtle" id={status}>
      {last && <MessageTime createdAt={last.createdAt} />}
      {(unread > 0 || pending > 0) && <span className="spark-row">
        {unread > 0 && <Tag tone="info">{unread} 条未读</Tag>}
        {pending > 0 && <Tag tone="warning">任务队列 {pending}</Tag>}
      </span>}
    </span>
  </Button>
}

export type ContactPosition = { friendshipId: string; query: string }

export function Contacts({ client, team, user, position, onOpen }: Props & {
  position?: ContactPosition; onOpen: (friend: Friend, query: string) => void
}) {
  const [view, setView] = useState<'add' | 'incoming' | 'account'>()
  const { snapshot } = team
  const restore = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState(() => position && snapshot?.friends.some(f => f.friendshipId === position.friendshipId)
    ? position.query : '')
  const term = query.trim().toLowerCase()
  const matches = snapshot?.friends.filter(({ handle, displayName }) => term.startsWith('@')
    ? handle.includes(term.slice(1)) : handle.includes(term) || displayName.toLowerCase().includes(term))
  useLayoutEffect(() => { restore.current?.focus() }, [])
  const clear = () => {
    setQuery('')
    search.current?.focus()
  }
  const count = snapshot?.incoming.length ?? 0
  const Mail = count ? IconMailUnreadOutlineRegular : IconMailReadOutlineRegular
  const close = () => setView(undefined)
  return <div className="spark-page">
    <div className="spark-contacts">
      <header className="spark-row spark-contacts-header">
        <h1 className="spark-grow">好友{snapshot && <small className="spark-subtle">{snapshot.friends.length}</small>}</h1>
        <Button aria-label="好友申请" aria-description={count ? count + ' 条收到的申请' : undefined}
          aria-haspopup="dialog" onClick={() => setView('incoming')}>
          <Mail size={16} />好友申请{count > 0 && <span>{count > 99 ? '99+' : count}</span>}
        </Button>
        <Button variant="primary" aria-haspopup="dialog" onClick={() => setView('add')}>
          <IconPlusOutlineRegular size={16} />添加好友
        </Button>
        <Button className="spark-account" aria-label="我的账号" title="我的账号" aria-haspopup="dialog"
          onClick={() => setView('account')}><IconUserOutlineRegular size={20} /></Button>
      </header>
      {!snapshot ? <div className="spark-row"><StateDot state="ongoing" />正在同步通讯录</div>
        : !snapshot.friends.length ? <div className="spark-stack spark-contacts-empty">
          <IconUsersOutlineRegular size={32} />
          <h2>暂无好友</h2>
          <span className="spark-subtle">{count ? '打开好友申请，查看谁想添加你。' : '添加好友后，就可以发送消息了。'}</span>
        </div> : <section aria-label="通讯录" className="spark-stack spark-directory">
          <div className="spark-contact-search">
            <Input ref={search} icon={<IconSearchOutlineRegular size={16} />} aria-label="搜索好友"
              autoCapitalize="none" autoCorrect="off" autoComplete="off" placeholder="搜索昵称或 @账号"
              value={query} onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape' && !event.nativeEvent.isComposing && query) {
                  event.preventDefault()
                  clear()
                }
              }} />
            {query && <Button aria-label="清空搜索" onClick={clear}><IconCloseOutlineRegular size={16} /></Button>}
          </div>
          {!matches?.length && <span className="spark-subtle" role="status">没有找到好友</span>}
          {matches?.map(friend => <Contact key={friend.friendshipId} friend={friend}
            restore={position?.friendshipId === friend.friendshipId ? restore : undefined}
            open={() => onOpen(friend, query)} pending={team.pendingByFriend[friend.friendshipId]?.length ?? 0} />)}
        </section>}
    </div>
    {view === 'account' ? <Account client={client} team={team} user={user} close={close} />
      : view && <Requests team={team} initial={view} close={close} />}
  </div>
}
