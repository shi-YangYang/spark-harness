import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Button, IconCheckCircleOutlineRegular, IconCheckOutlineRegular, IconCloseOutlineRegular, IconCopyOutlineRegular,
  IconMailReadOutlineRegular, IconMailUnreadOutlineRegular, IconPlusOutlineRegular, IconQueueOutlineRegular,
  IconSearchOutlineRegular, IconUserOutlineRegular, IconUsersOutlineRegular, Input, isBehindModal, Modal,
  SegmentedControl, StateDot, Tag, writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend, TeamChannel, User } from '../../src/shared/team.ts'
import { accountHandle, HandleInput, RelayAddress } from './AccountFields.tsx'
import { agentLabel, MessageTime } from './MessageParts.tsx'
import { api, describe, useAction, type Team } from './team.ts'

export function Identity({ user, compact }: { user: User; compact?: boolean }) {
  const { displayName, handle } = user
  // Keep the distinguishing suffix of long accounts even when their prefixes match.
  return <span className="spark-grow spark-identity" title={displayName + ' @' + handle}>
    <span dir="auto">{displayName}</span>
    {compact && handle.length > 8
      ? <small className="spark-subtle spark-handle"><span>@{handle.slice(0, -5)}</span>{handle.slice(-5)}</small>
      : <small className="spark-subtle">@{handle}</small>}
  </span>
}

const initials = new Intl.Segmenter()

export function FriendAvatar({ user }: { user: User }) {
  const initial = initials.segment(user.displayName).containing(0)?.segment
  let tint = 0
  for (const char of user.handle) tint = (tint * 31 + char.charCodeAt(0)) % 4
  return <span className="spark-avatar" aria-hidden="true" data-tint={tint}>{initial}</span>
}

function MyHandle({ handle }: { handle: string }) {
  const [result, setResult] = useState<'copying' | 'copied' | 'failed'>()
  const account = '@' + handle
  const copied = result === 'copied'
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setResult(undefined), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  async function copy() {
    if (result === 'copying' || copied) return
    setResult('copying')
    setResult(await writeClipboard(account) ? 'copied' : 'failed')
  }

  return <div className="spark-stack spark-my-handle">
    <div className="spark-row">
      <bdi>{account}</bdi>
      <Button size="sm" aria-busy={result === 'copying'} onClick={() => void copy()}>
        {copied ? <IconCheckOutlineRegular size={16} /> : <IconCopyOutlineRegular size={16} />}
        <span aria-live="polite">{copied ? '已复制' : '复制账号'}</span>
      </Button>
    </div>
    {result === 'failed' && <small role="alert" className="spark-error">复制失败，请选中账号手动复制。</small>}
  </div>
}

const directions = [{ value: 'incoming', label: '收到的' }, { value: 'outgoing', label: '已发送' }] as const
type Direction = typeof directions[number]['value']
type RequestPage = 'add' | Direction
const receipts = { request: '已发送好友申请', accept: '已添加好友', reject: '已拒绝申请', cancel: '已撤回申请' }

function Requests({ initial, team, close, onOpen }: {
  initial: RequestPage; team: TeamState; close: () => void; onOpen: Navigation['onOpen']
}) {
  const [page, setPage] = useState<RequestPage>(initial)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error?: boolean; anchor?: string }>()
  const [accepted, setAccepted] = useState<{ handle: string; friendshipId?: string | null }>()
  const account = useRef<HTMLInputElement>(null)
  const receipt = useRef<HTMLDivElement>(null)
  const nearby = useRef<HTMLDivElement>(null)
  const id = useId()
  const handle = accountHandle(input)
  const adding = page === 'add'
  const incoming = page === 'incoming'
  const users = !adding && team.snapshot?.[page]
  const match = accepted && team.snapshot?.friends.find(f => f.handle === accepted.handle)
  const added = match && match.friendshipId === accepted?.friendshipId ? match : undefined

  // The receipt and the directory update can arrive in either order. Bind only
  // the first resolved relationship, never a later re-add of the same account.
  useLayoutEffect(() => {
    if (!team.snapshot || !accepted || accepted.friendshipId !== undefined) return
    if (!team.snapshot.incoming.some(user => user.handle === accepted.handle)) {
      setAccepted({ ...accepted, friendshipId: match?.friendshipId ?? null })
    }
  }, [accepted, match, team.snapshot])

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
    setAccepted(action === 'accept' ? { handle: peer } : undefined)
    try {
      await api('friend', { action, handle: peer })
      if (action === 'request') {
        setInput('')
        setPage('outgoing')
      }
      setNotice({ text: receipts[action] + ' · @' + peer, anchor })
    } catch (error) {
      setAccepted(undefined)
      setNotice({ text: describe(error), error: true, anchor: peer })
    } finally { setBusy(false) }
  }

  const changed = accepted?.friendshipId !== undefined && !added
  const feedback = notice && <div className="spark-row spark-request-result">
    <div ref={receipt} tabIndex={0} role={notice.error ? 'alert' : 'status'}
      className={notice.error ? 'spark-error' : added ? undefined : 'spark-subtle'}>
      {!changed && !notice.error && <IconCheckCircleOutlineRegular size={18} aria-hidden="true" />}
      {changed ? '好友关系已变化' : notice.text}
    </div>
    {added && <Button variant="outline" aria-description={'与 @' + added.handle + ' 聊天'}
      onClick={() => { close(); onOpen(added, 'chat') }}>发消息</Button>}
  </div>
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
      <label>好友账号<HandleInput ref={account} value={input} placeholder="输入对方的账号或 @账号"
        disabled={busy} autoComplete="off"
        onChange={event => { setInput(event.target.value); setNotice(undefined) }} /></label>
      {feedback}
      <Button type="submit" variant="primary" disabled={busy || !handle} aria-busy={busy}>
        {busy && <StateDot state="ongoing" />}发送申请
      </Button>
    </form> : <>
      <SegmentedControl id={id} options={directions} label="申请方向" value={page} disabled={busy}
        onChange={next => { setNotice(undefined); setAccepted(undefined); setPage(next) }} />
      {feedback}
      <div key={page} className="spark-stack spark-scroll" role="tabpanel" id={id + '-' + page + '-panel'}
        aria-labelledby={id + '-' + page} aria-busy={busy}>
        {!users ? <StateDot state="ongoing" /> : !users.length
          ? <span className="spark-subtle spark-requests-empty">{incoming ? '暂无收到的申请' : '暂无已发送的申请'}</span>
          : users.map((user, index) => {
            const next = (users[index + 1] ?? users[index - 1])?.handle
            return <div key={user.handle} className="spark-row spark-request" role="group" aria-label={'@' + user.handle}
              ref={user.handle === notice?.anchor ? nearby : undefined} tabIndex={-1}>
              <FriendAvatar user={user} />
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
  const [error, setError] = useState<string>()
  const { busy, run } = useAction(client, setError)
  const previous = useRef(confirm)
  const action = useRef<HTMLButtonElement>(null)
  const feedback = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // Both steps replace the focused button. Never put Enter on the destructive choice.
    const target = error ? feedback.current : previous.current !== confirm ? action.current : null
    previous.current = confirm
    if (target && !isBehindModal(target)) target.focus()
  }, [confirm, error])
  const online = team.status === 'online'
  return <Modal open title={confirm ? '退出团队账号？' : '我的账号'} closeLabel="关闭"
    onClose={() => { if (!busy) close() }} className="spark-modal spark-people-dialog spark-account" contentClassName="spark-scroll">
    <div className="spark-stack spark-account-body">
      <div className="spark-stack spark-account-profile">
        <div className="spark-row">
          <FriendAvatar user={user} />
          <span dir="auto" className="spark-grow">{user.displayName}</span>
          <Tag tone={online ? 'success' : 'warning'}>{online ? '在线' : '离线'}</Tag>
        </div>
        {confirm ? <small className="spark-subtle">@{user.handle}</small> : <MyHandle handle={user.handle} />}
      </div>
      {confirm ? <>
        <span>将停止本机的好友任务，并撤销绑定到本次登录的授权。已发生的操作不会撤销。</span>
        {error && <div ref={feedback} tabIndex={-1} role="alert" className="spark-error">{error}</div>}
        <div className="spark-row spark-logout">
          <Button ref={action} disabled={busy} onClick={() => { setError(undefined); setConfirm(false) }}>取消</Button>
          <Button variant="primary" className="spark-danger" disabled={busy} aria-busy={busy}
            onClick={() => void run(() => api('logout', {}))}>确认退出</Button>
        </div>
      </> : <>
        <RelayAddress relay={team.relay} />
        <Button ref={action} variant="outline" onClick={() => setConfirm(true)}>退出登录</Button>
      </>}
    </div>
  </Modal>
}

const shortCount = (count: number) => count > 99 ? '99+' : count

type Navigation = {
  selected?: string
  channel: TeamChannel
  onOpen: (friend: Friend, channel: TeamChannel) => void
}

function Contact({ friend, pending, current, onOpen }: {
  friend: Friend; pending: number; current?: TeamChannel; onOpen: Navigation['onOpen']
}) {
  const { handle, displayName, friendshipId, last, channels } = friend
  const unread = channels?.chat.unread ?? friend.unread
  const agentUnread = channels?.agent.unread ?? 0
  const taskLabel = pending ? '任务队列 ' + pending : ''
  const unreadLabel = unread ? (channels ? '' : '共 ') + unread + ' 条未读' : ''
  const agentUnreadLabel = agentUnread ? agentUnread + ' 条未读' : ''
  const agentLabelText = '打开 @' + handle + ' 的 Agent 聊天'
  return <div className="spark-row spark-contact-row" data-contact={friendshipId}>
    <Button className="spark-contact" data-channel="chat" aria-current={current === 'chat' || undefined}
      title={displayName + ' @' + handle} aria-label={'与 @' + handle + ' 聊天'}
      aria-description={[displayName, unreadLabel].filter(Boolean).join('，')} onClick={() => onOpen(friend, 'chat')}>
      <span className="spark-contact-avatar">
        <FriendAvatar user={friend} />
        {unread > 0 && <span className="spark-count" title={unreadLabel}>{shortCount(unread)}</span>}
      </span>
      <span className="spark-grow spark-contact-copy">
        <span className="spark-row">
          <Identity user={friend} compact />
          {last && <MessageTime createdAt={last.createdAt} compact />}
        </span>
        {last && <span className="spark-preview" dir="auto">
          {last.kind !== 'text' && <span>{agentLabel(last, friend)}：</span>}{last.text}
        </span>}
      </span>
    </Button>
    <Button size="sm" className="spark-agent-entry" data-channel="agent"
      variant={current === 'agent' ? 'primary' : 'ghost'} aria-current={current === 'agent' || undefined}
      title={agentLabelText} aria-label={agentLabelText}
      aria-description={[displayName, agentUnreadLabel, taskLabel].filter(Boolean).join('，')} onClick={() => onOpen(friend, 'agent')}>
      Agent
      {agentUnread > 0 && <span className="spark-count" title={agentUnreadLabel}>{shortCount(agentUnread)}</span>}
      {pending > 0 && <span className="spark-queued" title={taskLabel}>
        <IconQueueOutlineRegular size={14} />{shortCount(pending)}
      </span>}
    </Button>
  </div>
}

function Directory({ team, selected, channel, onOpen, friends }: Navigation & { team: TeamState; friends: Friend[] }) {
  const [query, setQuery] = useState('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const filter = useRef<HTMLButtonElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  const previous = useRef({ selected, channel })
  const unread = friends.reduce((total, friend) => total + friend.unread, 0)
  const term = query.trim().toLowerCase()
  // Filtering preserves the relay's latest-activity order and never selects a conversation.
  const matches = friends.filter(({ handle, displayName, unread }) => (!unreadOnly || unread > 0) &&
    (term.startsWith('@') ? handle.includes(term.slice(1)) : handle.includes(term) || displayName.toLowerCase().includes(term)))

  useLayoutEffect(() => {
    const { selected: id, channel: lastChannel } = previous.current
    previous.current = { selected, channel }
    if (!id || selected) return
    const friend = friends.find(f => f.friendshipId === id)
    if (!friend) {
      setQuery('')
      setUnreadOnly(false)
    }
    // The previous row can disappear after reading its last unread message, or after a search.
    const target = rows.current?.querySelector<HTMLButtonElement>(`[data-contact="${id}"] [data-channel="${lastChannel}"]`)
      ?? (friend && unreadOnly && !friend.unread ? filter.current : search.current)
    if (target && !isBehindModal(target)) {
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'nearest' })
    }
  }, [friends, selected, channel, unreadOnly])

  const clear = () => {
    setQuery('')
    search.current?.focus()
  }
  return <section aria-label="通讯录" className="spark-stack spark-directory">
    <div className="spark-row spark-contact-controls">
      <div className="spark-grow spark-contact-search">
        <Input ref={search} icon={<IconSearchOutlineRegular size={16} />} aria-label="搜索好友"
          autoCapitalize="none" autoCorrect="off" autoComplete="off" placeholder="搜索好友"
          value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape' && query) {
              event.preventDefault()
              clear()
            } else if (event.key === 'ArrowDown') {
              event.preventDefault()
              rows.current?.querySelector('button')?.focus()
            }
          }} />
        {query && <Button aria-label="清空搜索" title="清空搜索" onClick={clear}><IconCloseOutlineRegular size={16} /></Button>}
      </div>
      <Button ref={filter} aria-pressed={unreadOnly} aria-label="未读" aria-description={unread + ' 条未读'}
        title={unreadOnly ? '显示全部好友' : '只看未读'} className="spark-unread-filter"
        onClick={() => setUnreadOnly(!unreadOnly)}>
        未读{unread > 0 && <span>{shortCount(unread)}</span>}
      </Button>
    </div>
    <div ref={rows} className="spark-stack spark-scroll spark-contact-list" onKeyDown={event => {
      const button = event.target
      if (!(button instanceof HTMLButtonElement) || !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
      const row = button.closest('[data-contact]')
      if (!row) return
      event.preventDefault()
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const next = event.key === 'ArrowRight' ? 'agent' : 'chat'
        row.querySelector<HTMLButtonElement>(`[data-channel="${next}"]`)?.focus()
      } else {
        const next = event.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling
        if (!next && event.key === 'ArrowUp') search.current?.focus()
        next?.querySelector<HTMLButtonElement>(`[data-channel="${button.dataset.channel}"]`)?.focus()
      }
    }}>
      {!matches.length && <span className="spark-subtle" role="status">
        {unreadOnly ? term ? '没有匹配的未读会话' : '暂无未读消息' : '没有找到好友'}
      </span>}
      {matches.map(friend => <Contact key={friend.friendshipId} friend={friend}
        current={selected === friend.friendshipId ? channel : undefined}
        pending={team.pendingByFriend[friend.friendshipId]?.length ?? 0} onOpen={onOpen} />)}
    </div>
  </section>
}

export function Contacts({ client, team, user, ...navigation }: Props & Navigation) {
  const [view, setView] = useState<'add' | 'incoming' | 'account'>()
  const { snapshot } = team
  const count = snapshot?.incoming.length ?? 0
  const Mail = count ? IconMailUnreadOutlineRegular : IconMailReadOutlineRegular
  const close = () => setView(undefined)
  const empty = snapshot?.friends.length === 0
  const add = <Button aria-label="添加好友" title="添加好友" aria-haspopup="dialog" className="spark-add"
    variant={empty ? 'primary' : 'ghost'} onClick={() => setView('add')}>
    <IconPlusOutlineRegular size={20} />{empty && '添加好友'}
  </Button>
  return <div className="spark-contacts">
    <header className="spark-row spark-contacts-header">
      <h1 className="spark-grow">好友{snapshot && !empty && <small className="spark-subtle">{snapshot.friends.length}</small>}</h1>
      <Button aria-label="我的账号" title="我的账号" aria-haspopup="dialog" onClick={() => setView('account')}>
        <IconUserOutlineRegular size={20} />
      </Button>
      <Button aria-label="好友申请" title="好友申请" aria-description={count ? count + ' 条收到的申请' : undefined}
        aria-haspopup="dialog" className={empty && count ? 'spark-incoming' : undefined} onClick={() => setView('incoming')}>
        <Mail size={20} />{empty && count > 0 && '好友申请'}
        {count > 0 && <span className="spark-count">{shortCount(count)}</span>}
      </Button>
      {!empty && add}
    </header>
    {!snapshot ? <div className="spark-row spark-contacts-empty"><StateDot state="ongoing" />正在同步通讯录</div>
      : empty ? <div className="spark-stack spark-scroll spark-contacts-empty">
        <IconUsersOutlineRegular size={36} />
        <h2>暂无好友</h2>
        <span>把你的账号发给朋友，或输入对方的账号。</span>
        <MyHandle handle={user.handle} />
        {add}
      </div> : <Directory {...navigation} team={team} friends={snapshot.friends} />}
    {view === 'account' ? <Account client={client} team={team} user={user} close={close} />
      : view && <Requests team={team} initial={view} close={close} onOpen={navigation.onOpen} />}
  </div>
}
