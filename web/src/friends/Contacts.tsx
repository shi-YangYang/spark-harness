import { memo, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Button, IconCheckCircleOutlineRegular, IconCheckOutlineRegular, IconCloseOutlineRegular, IconCopyOutlineRegular,
  IconMailReadOutlineRegular, IconMailUnreadOutlineRegular, IconPlusOutlineRegular, IconQueueOutlineRegular,
  IconUserOutlineRegular, IconUsersOutlineRegular, isBehindModal, Modal,
  SegmentedControl, StateDot, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { friendQuery } from '../../../src/shared/friend-query.ts'
import type { TeamState } from '../../../src/shared/studio.ts'
import type { Friend, User } from '../../../src/shared/team.ts'
import { accountHandle, handleFormat, HandleInput } from './AccountFields.tsx'
import { AccountAccess, DraftLossWarning, FriendSummaries, reasons, useAccessConnection } from './AgentAccess.tsx'
import { answerPreview } from './AgentAnswer.tsx'
import { AccessDecision } from './AccessDecision.tsx'
import { incomingCount, incomingId, reviewOf, type RequestedGrants, type Review } from './access.ts'
import { taskRevision, type DraftStatus } from './drafts.ts'
import { CompanyDirectory } from './CompanyDirectory.tsx'
import { ContactRows } from './ContactRows.tsx'
import { DirectorySearch } from './DirectoryControls.tsx'
import { isPanelFind } from './panelFind.ts'
import { FriendAvatar, Identity } from './FriendIdentity.tsx'
import { useCopy } from './useCopy.ts'
import { messageAuthor, MessageTime } from './MessageParts.tsx'
import { api, describe, useAction, type Team } from '../team.ts'

function MyHandle({ handle }: { handle: string }) {
  const account = '@' + handle
  const { copy, copied, copying, failed } = useCopy(account)
  return <div className="spark-stack spark-my-handle">
    <div className="spark-row">
      <bdi>{account}</bdi>
      <Button size="sm" aria-busy={copying} onClick={() => void copy()}>
        {copied ? <IconCheckOutlineRegular size={16} /> : <IconCopyOutlineRegular size={16} />}
        <span aria-live="polite">{copied ? '已复制' : '复制账号'}</span>
      </Button>
    </div>
    {failed && <small role="alert" className="spark-error">复制失败，请选中账号手动复制。</small>}
  </div>
}

const directions = [{ value: 'incoming', label: '收到的' }, { value: 'outgoing', label: '已发送' }] as const
type Direction = typeof directions[number]['value']
type Decision = { direction: Direction }
type RequestPage = 'add' | Direction
type RequestView = { page: RequestPage; handle?: string; requestId?: string }
type TrackedRequest = { handle: string; stage: 'unobserved' | Direction | 'resolved'; friendshipId?: string }
const actions = { add: '添加为好友', incoming: '查看收到的申请', outgoing: '查看已发送的申请' }
const receipts = { request: '已发送好友申请', accept: '已添加好友', reject: '已拒绝申请', cancel: '已撤回申请' }

function requestHint({ snapshot, status, user }: TeamState, handle: string): { text: string; page?: Direction; friend?: Friend } | undefined {
  if (user?.handle === handle) return { text: '这是你的账号' }
  if (!snapshot) return { text: '正在同步通讯录' }
  const matches = (peer: User) => peer.handle === handle
  const friend = snapshot.friends.find(matches)
  if (friend) return { text: '你们已经是好友', friend }
  if (snapshot.incoming.some(matches)) return { page: 'incoming', text: '对方已发来好友申请' }
  if (snapshot.outgoing.some(matches)) return { page: 'outgoing', text: '已发送好友申请，等待对方同意' }
  if (status !== 'online') return { text: '重新连接后可添加好友' }
}

function incomingAccessRequests({ snapshot, taskAccessSupported }: TeamState, handled: ReadonlySet<string>) {
  if (!snapshot || !taskAccessSupported) return []
  return snapshot.friends.filter(friend => {
    const id = incomingId(friend)
    return id && !handled.has(id)
  })
}

function outgoingAccessRequests({ snapshot, taskAccessSupported }: TeamState, online: boolean, grants?: RequestedGrants) {
  if (!snapshot || !taskAccessSupported) return []
  return snapshot.friends.filter(friend => friend.accessRequest?.outgoing || (online && grants?.has(friend.friendshipId)))
}

function Requests({ client, initial, team, close, onOpen }: {
  client: Team; initial: RequestView; team: TeamState; close: () => void; onOpen: Navigation['onOpen']
}) {
  const prefilled = initial.page === 'add' && !!initial.handle
  const [view, setView] = useState(initial)
  const { page } = view
  const [input, setInput] = useState(prefilled ? '@' + initial.handle : '')
  const [submitting, setSubmitting] = useState<string>()
  const busy = !!submitting
  const [decisions, setDecisions] = useState(() => new Map<string, Decision>())
  const afterSync = client.useAfterSync()
  const [notice, setNotice] = useState<{ text: string; error?: boolean; order?: string[]; rejectedHandle?: string }>()
  const [review, setReview] = useState<{ item: Review; returnOrder: string[] }>()
  const [handledIds, setHandledIds] = useState(() => new Set<string>())
  const [tracked, setTracked] = useState<TrackedRequest>()
  const account = useRef<HTMLInputElement>(null)
  const receipt = useRef<HTMLDivElement>(null)
  const nearby = useRef<HTMLDivElement>(null)
  const id = useId()
  const handle = accountHandle(input)
  const hint = handle ? requestHint(team, handle) : undefined
  const hintText = handle ? hint?.text : input.trim() && handleFormat
  const existing = !busy && hint?.friend
  const direction = hint?.page
  const canSend = !!handle && !hint && !busy
  const adding = page === 'add'
  const incoming = page === 'incoming'
  const { snapshot } = team
  function invitations(state: TeamState, direction: Direction) {
    return state.snapshot?.[direction].filter(({ handle }) => handle === submitting || decisions.get(handle)?.direction !== direction)
  }
  const users = adding ? undefined : invitations(team, page)
  const { online } = useAccessConnection(client, team)
  const requestedGrants = client.useValue(view => view.requestedGrants)
  const requests = adding ? [] : incoming ? incomingAccessRequests(team, handledIds)
    : outgoingAccessRequests(team, online, requestedGrants)
  let anchor = notice ? undefined : view.handle
  if (notice?.order && users) {
    const visible = new Set(users.map(user => user.handle))
    anchor = notice.order.find(handle => visible.has(handle)) ?? (notice.error ? undefined : users[0]?.handle)
  }
  const added = tracked?.friendshipId
    ? snapshot?.friends.find(f => f.friendshipId === tracked.friendshipId && f.handle === tracked.handle) : undefined

  // A read started before submission can arrive after the RPC succeeds.
  // Only an observed pending row can disappear; bind the first friendship once.
  useLayoutEffect(() => {
    if (!snapshot) return
    // Ordinary invitations have no request ID. Forget a decision as soon as that
    // direction disappears, even if the same account reapplies before the RPC returns.
    setDecisions(current => {
      if (!online || !current.size) return current
      const remaining = new Map<string, Decision>()
      for (const { value } of directions) {
        for (const { handle } of snapshot[value]) {
          const decision = current.get(handle)
          if (decision?.direction === value) remaining.set(handle, decision)
        }
      }
      return remaining.size === current.size ? current : remaining
    })
    setTracked(current => {
      if (!current || current.stage === 'resolved') return current
      const matches = (peer: User) => peer.handle === current.handle
      if (current.stage !== 'unobserved' && snapshot[current.stage].some(matches)) return current
      const friendshipId = snapshot.friends.find(matches)?.friendshipId
      if (current.stage === 'unobserved' && !friendshipId) {
        if (snapshot.outgoing.some(matches)) return { ...current, stage: 'outgoing' }
        if (!snapshot.incoming.some(matches)) return current
      }
      return { ...current, stage: 'resolved', friendshipId }
    })
  }, [snapshot, online])

  useLayoutEffect(() => {
    if (busy || (!notice && (adding || !view.handle))) return
    // Focus once per receipt, not again when a later snapshot changes the nearest row.
    const target = adding ? account.current : nearby.current ?? receipt.current
    target?.focus({ preventScroll: true })
    const reveal = adding ? receipt.current : nearby.current
    reveal?.scrollIntoView({ block: 'nearest' })
  }, [notice, adding, view.handle, busy])

  async function change(action: keyof typeof receipts, peer: string) {
    if (busy) return
    // While submitting, keep the row visible but disabled. Success retires it; failure unlocks it.
    setSubmitting(peer)
    const decision: Decision | undefined = action === 'request' ? undefined
      : { direction: action === 'cancel' ? 'outgoing' : 'incoming' }
    if (decision) setDecisions(current => new Map(current).set(peer, decision))
    const release = () => setDecisions(current => {
      if (current.get(peer) !== decision) return current
      const next = new Map(current)
      next.delete(peer)
      return next
    })
    setNotice(undefined)
    setTracked(action === 'accept' ? { handle: peer, stage: 'incoming' }
      : action === 'request' ? { handle: peer, stage: 'unobserved' } : undefined)
    try {
      await api('friend', { action, handle: peer })
      // The host refreshed before replying. A later live read may already
      // contain a new, identical invitation without an intervening empty list.
      if (decision) afterSync(release)
      if (action === 'request') {
        setInput('')
        setView({ page: 'outgoing' })
      }
      const index = users?.findIndex(user => user.handle === peer) ?? -1
      const order = users && [...users.slice(index + 1), ...users.slice(0, index).reverse()].map(user => user.handle)
      setNotice({ text: receipts[action] + ' · @' + peer, order, rejectedHandle: action === 'reject' ? peer : undefined })
    } catch (error) {
      if (decision) release()
      setTracked(undefined)
      setNotice({ text: describe(error), error: true, order: [peer] })
    } finally { setSubmitting(undefined) }
  }

  function send() {
    if (canSend) void change('request', handle)
  }

  function openChat(friend: Friend) {
    return <Button type="button" variant={adding ? 'primary' : 'outline'} disabled={busy}
      aria-description={'打开 @' + friend.handle + ' 的 Agent 聊天'}
      onClick={() => { close(); onOpen(friend) }}>打开 Agent 聊天</Button>
  }

  const changed = tracked?.stage === 'resolved' && !added
  const renewed = incoming && notice?.rejectedHandle && users?.some(user => user.handle === notice.rejectedHandle)
  const result = changed ? (tracked.friendshipId ? '好友关系已变化' : '申请状态已变化')
    : renewed ? '@' + notice.rejectedHandle + ' 再次发来好友申请'
      : added ? receipts.accept + ' · @' + added.handle : notice?.text
  const feedback = notice && <div className="spark-row spark-request-result">
    <div ref={receipt} tabIndex={0} role={notice.error ? 'alert' : 'status'}
      className={notice.error ? 'spark-error' : added ? undefined : 'spark-subtle'}>
      {!changed && !renewed && !notice.error && <IconCheckCircleOutlineRegular size={18} aria-hidden="true" />}
      {result}
    </div>
    {added && openChat(added)}
  </div>
  if (review) return <AccessDecision client={client} team={team} review={review.item} onClose={handled => {
    // Several decisions can finish before the next snapshot. Exclude only those IDs in this dialog.
    const latest = client.snapshot().state?.team ?? team
    const resolved = handled ? new Set(handledIds).add(review.item.requestId) : handledIds
    const pending = new Set(incomingAccessRequests(latest, resolved).map(incomingId))
    const requestId = review.returnOrder.find(id => pending.has(id)) ?? pending.values().next().value
    const handle = requestId ? undefined : invitations(latest, 'incoming')?.[0]?.handle
    if (handled && !requestId && !handle) return close()
    if (handled) setHandledIds(resolved)
    setView({ page, requestId, handle })
    setReview(undefined)
  }} />
  const title = adding ? '添加好友' : '好友申请'
  return <Modal open headless title={title} onClose={() => { if (!busy) close() }}
    className="spark-modal spark-people-dialog spark-requests">
    <header className="spark-row">
      <h2 className="spark-grow">{title}</h2>
      <Button aria-label="关闭" disabled={busy} onClick={close}><IconCloseOutlineRegular size={16} /></Button>
    </header>
    {adding ? <form className="spark-stack spark-scroll" onSubmit={event => {
      event.preventDefault()
      // Enter can confirm an IME candidate or repeat the search action. Only "+" allows implicit submit.
      if (!prefilled) send()
    }}>
      <label>好友账号<HandleInput ref={account} value={input} placeholder="输入对方的账号或 @账号"
        disabled={busy} autoComplete="off"
        onChange={event => { setInput(event.target.value); setNotice(undefined) }} /></label>
      {!direction && feedback}
      {!busy && hintText && (!notice || direction) && <div className="spark-row spark-request-hint">
        <span role="status" className="spark-subtle">{hintText}</span>
        {direction && <Button type="button" variant="outline" aria-description={'@' + handle} onClick={() => {
          setNotice(undefined)
          setView({ page: direction, handle })
        }}>{actions[direction]}</Button>}
      </div>}
      {existing ? <div className="spark-row spark-request" role="group" aria-label={'@' + existing.handle}>
        <FriendAvatar user={existing} />
        <Identity user={existing} />
        {openChat(existing)}
      </div> : <Button type={prefilled ? 'button' : 'submit'} onClick={prefilled ? send : undefined}
        variant="primary" disabled={!canSend} aria-busy={busy}>
        {busy && <StateDot state="ongoing" />}发送申请
      </Button>}
    </form> : <>
      <SegmentedControl id={id} options={directions} label="申请方向" value={page} disabled={busy}
        onChange={next => { setNotice(undefined); setTracked(undefined); setView({ page: next }) }} />
      {feedback}
      <div key={page} className="spark-stack spark-scroll" role="tabpanel" id={id + '-' + page + '-panel'}
        aria-labelledby={id + '-' + page} aria-busy={busy}>
        {requests.length > 0 && <h3>{incoming ? '申请访问我的 Agent' : '访问好友的 Agent'}</h3>}
        {requests.map((friend, index) => {
          const decision = incoming && reviewOf(friend)
          const target = view.requestId ? decision && decision.requestId === view.requestId : friend.handle === view.handle
          return <div key={friend.friendshipId} className="spark-row spark-request" role="group" aria-label={'@' + friend.handle}
            data-modal-autofocus={target || undefined} tabIndex={-1}>
            <FriendAvatar user={friend} />
            <Identity user={friend} />
            {decision ? <Button variant="outline" disabled={busy} onClick={() => {
              // Return to the same request on cancel, otherwise look forward, then back.
              const ids = requests.map(item => incomingId(item)!)
              setNotice(undefined)
              setTracked(undefined)
              setReview({ item: decision, returnOrder: [...ids.slice(index), ...ids.slice(0, index).reverse()] })
            }}>查看申请</Button> : friend.accessRequest?.outgoing ? <span className="spark-subtle">
              {friend.accessRequest.outgoing === 'declined' ? '对方已拒绝' : '等待对方同意'}
            </span> : openChat(friend)}
          </div>
        })}
        {requests.length > 0 && users && users.length > 0 && <h3>添加好友</h3>}
        {!users ? <StateDot state="ongoing" /> : !users.length
          ? !requests.length && !(notice && added) && <span className="spark-subtle spark-requests-empty">{incoming ? '暂无收到的申请' : '暂无已发送的申请'}</span>
          : users.map(user => <div key={user.handle} className="spark-row spark-request" role="group" aria-label={'@' + user.handle}
            data-modal-autofocus={user.handle === view.handle || undefined}
            ref={user.handle === anchor ? nearby : undefined} tabIndex={-1}>
            <FriendAvatar user={user} />
            <Identity user={user} />
            <div className="spark-row">
              {incoming && <Button disabled={busy} onClick={() => void change('reject', user.handle)}>拒绝</Button>}
              <Button variant={incoming ? 'primary' : 'outline'} disabled={busy}
                onClick={() => void change(incoming ? 'accept' : 'cancel', user.handle)}>
                {incoming ? '同意' : '撤回'}
              </Button>
            </div>
          </div>)}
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
  const { online } = useAccessConnection(client, team)
  return <Modal open title={confirm ? '退出登录？' : '我的账号'} closeLabel="关闭"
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
        <span>将停止好友任务并撤销本次登录的授权。使用桌面应用时，工作区将关闭并返回登录页。已执行的操作不会撤销。</span>
        <DraftLossWarning client={client} />
        {error && <div ref={feedback} tabIndex={-1} role="alert" className="spark-error">{error}</div>}
        <div className="spark-row spark-logout">
          <Button ref={action} disabled={busy} onClick={() => { setError(undefined); setConfirm(false) }}>取消</Button>
          <Button variant="primary" className="spark-danger" disabled={busy} aria-busy={busy}
            onClick={() => void run(() => api('logout', {}))}>确认退出</Button>
        </div>
      </> : <>
        <AccountAccess client={client} team={team} online={online} />
        <FriendSummaries client={client} team={team} online={online} />
        <Button ref={action} variant="outline" onClick={() => setConfirm(true)}>退出登录</Button>
      </>}
    </div>
  </Modal>
}

const shortCount = (count: number) => count > 99 ? '99+' : count
const draftLabels = { draft: '草稿', sending: '发送中', unconfirmed: '发送未确认' }

type Navigation = {
  selected?: string
  onOpen: (friend: Friend) => void
}

const Contact = memo(function Contact({ friend, pending, status, current, onOpen }: {
  friend: Friend; pending: number; status?: DraftStatus; current: boolean; onOpen: Navigation['onOpen']
}) {
  const { handle, displayName, friendshipId, last, unread } = friend
  const taskLabel = pending ? '任务队列 ' + pending : ''
  const unreadLabel = unread ? unread + ' 条未读' : ''
  const draftLabel = status && draftLabels[status]
  const marker = status && <span className="spark-draft-status" data-draft={status}>{draftLabel}</span>
  return <Button className="spark-contact" data-contact={friendshipId} aria-current={current || undefined}
    title={displayName + ' @' + handle} aria-label={'打开 @' + handle + ' 的 Agent 聊天'}
    aria-description={[displayName, unreadLabel, taskLabel, draftLabel].filter(Boolean).join('，')} onClick={() => onOpen(friend)}>
    <span className="spark-contact-avatar">
      <FriendAvatar user={friend} />
      {unread > 0 && <span className="spark-count" title={unreadLabel}>{shortCount(unread)}</span>}
    </span>
    <span className="spark-grow spark-contact-copy">
      <span className="spark-row">
        <Identity user={friend} compact />
        {last ? <MessageTime createdAt={last.createdAt} compact /> : marker}
      </span>
      {last && <span className="spark-row">
        {marker}
        <span className="spark-grow spark-preview">
          <span>{messageAuthor(last, handle, 'preview')}：</span><bdi>{last.kind === 'reply' ? answerPreview(last.text) : last.text}</bdi>
        </span>
        {pending > 0 && <span className="spark-queued" title={taskLabel}>
          <IconQueueOutlineRegular size={14} />{shortCount(pending)}
        </span>}
      </span>}
    </span>
  </Button>
})

type Filter = 'unread' | 'drafts' | 'available'
const availableHint = '只看允许我向其 Agent 发消息的好友，不代表对方在线'

function useDirectoryFilter(client: Team, team: TeamState) {
  const [mode, setMode] = useState<Filter>()
  const activeFilter = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const { online } = useAccessConnection(client, team)
  const friends = team.snapshot?.friends
  const available = friends && online && team.taskAccessSupported
    ? friends.filter(friend => taskRevision(friend) !== undefined) : []
  const unavailable = !online ? '授权状态待同步' : !team.taskAccessSupported ? reasons.upgrade : undefined
  const mixed = available.length > 0 && available.length < (friends?.length ?? 0)
  const showAvailable = mode === 'available' || mixed
  useLayoutEffect(() => {
    if (!friends?.length) setMode(undefined)
  }, [friends?.length])

  function toggle(value: Filter) {
    const pressed = mode === value
    function onClick() {
      // After a disconnect or a grant change, leaving this filter can remove the button itself.
      if (pressed && ((value === 'available' && !mixed) ||
          (value === 'unread' && !friends?.some(friend => friend.unread)))) search.current?.focus()
      setMode(pressed ? undefined : value)
    }
    return { ref: pressed ? activeFilter : undefined, 'aria-pressed': pressed, onClick }
  }
  return { mode, setMode, activeFilter, search, toggle, available, unavailable, showAvailable, online }
}

function Directory({ client, team, selected, onOpen, friends, filter, onRequest }: Navigation & {
  client: Team; team: TeamState; friends: Friend[]; filter: ReturnType<typeof useDirectoryFilter>
  onRequest: (view: RequestView) => void
}) {
  const [query, setQuery] = useState('')
  const { mode, setMode, activeFilter, search, toggle, available, unavailable } = filter
  const unreadOnly = mode === 'unread'
  const draftsOnly = mode === 'drafts'
  const availableOnly = mode === 'available'
  const statuses = client.drafts.useStatuses()
  const rows = useRef<HTMLDivElement>(null)
  const previous = useRef(selected)
  const unread = friends.reduce((total, friend) => total + friend.unread, 0)
  const { term, exact, matches: matchesQuery } = friendQuery(friends, query)
  // Filtering preserves the relay's latest-activity order and never selects a conversation.
  const matches = (availableOnly ? available : friends).filter(friend =>
    (!unreadOnly || friend.unread > 0) && (!draftsOnly || statuses.has(friend.friendshipId)) && matchesQuery(friend))
  const proposed = !mode && (!matches.length || term.startsWith('@')) ? accountHandle(query) : ''
  const candidate = proposed && !matches.some(friend => friend.handle === proposed) ? proposed : ''
  const filtered = mode && !matches.length && !(availableOnly && unavailable) ? exact : undefined
  const result = filtered?.handle ?? candidate
  // An account action alongside a similar friend is still an ambiguous result.
  const onlyFriend = term && term !== '@' && !result && matches.length === 1 ? matches[0] : undefined
  const hint = candidate ? requestHint(team, candidate) : undefined
  const page = hint ? hint.page : 'add'
  const empty = availableOnly ? unavailable ?? (term ? '没有匹配的可委托好友' : '暂无可委托的好友')
    : draftsOnly ? '没有匹配的草稿会话'
      : unreadOnly ? term ? '没有匹配的未读会话' : '暂无未读消息' : '没有找到好友'

  useLayoutEffect(() => {
    if (draftsOnly && !statuses.size) setMode(undefined)
    const id = previous.current
    previous.current = selected
    if (!id || selected) return
    const friend = friends.find(f => f.friendshipId === id)
    if (!friend) {
      // The chat disappeared, but the user may already be working in the directory.
      if (search.current?.closest('.spark-contacts:focus-within')) return
      setQuery('')
      setMode(undefined)
    }
    // Reading, finishing a draft or losing access can remove the selected row.
    const filteredOut = friend && ((unreadOnly && !friend.unread) || (draftsOnly && !statuses.has(id)) ||
      (availableOnly && !available.includes(friend)))
    const target = rows.current?.querySelector<HTMLButtonElement>(`[data-contact="${id}"]`)
      ?? (filteredOut ? activeFilter.current : null) ?? search.current
    if (target && !isBehindModal(target)) {
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'nearest' })
    }
  }, [friends, selected, unreadOnly, draftsOnly, availableOnly, available, statuses, activeFilter, search, setMode])

  return <section aria-label="通讯录" className="spark-stack spark-directory">
    <div className="spark-row spark-contact-controls">
      <DirectorySearch search={search} rows={rows} label="搜索好友" placeholder="昵称或账号" query={query} onQuery={setQuery}
        onEnter={onlyFriend ? () => onOpen(onlyFriend) : undefined} />
      {statuses.size > 0 && <Button {...toggle('drafts')} aria-description={statuses.size + ' 个会话，含发送中和发送未确认'}
        title={draftsOnly ? '显示全部好友' : '只看草稿、发送中和发送未确认的会话'}
        className="spark-contact-filter spark-draft-filter">
        草稿
      </Button>}
      {(unread > 0 || unreadOnly) && <Button {...toggle('unread')} aria-label="未读"
        aria-description={unread + ' 条未读'} title={unreadOnly ? '显示全部好友' : '只看未读'}
        className="spark-contact-filter spark-unread-filter">
        未读{unread > 0 && <span>{shortCount(unread)}</span>}
      </Button>}
    </div>
    <ContactRows rows={rows} search={search} matches={matches} term={term} mode={mode} selected={selected}>
      {result ? <div className="spark-stack spark-search-result">
        <div role="status">
          <bdi>@{result}</bdi>
          <span className="spark-subtle">{filtered ? '这位好友不在当前筛选结果中' : hint?.text ?? '不在好友列表中'}</span>
        </div>
        {filtered ? <Button variant="outline" onClick={() => {
          setMode(undefined)
          search.current?.focus()
        }}>取消筛选</Button> : page && <Button variant="outline" aria-haspopup="dialog" aria-description={'@' + candidate} onClick={() => {
          // The result may turn into a contact while the dialog is open.
          search.current?.focus()
          onRequest({ page, handle: candidate })
        }}>
          {page === 'add' && <IconPlusOutlineRegular size={16} />}{actions[page]}
        </Button>}
      </div> : !matches.length && <span className="spark-subtle" role="status">{empty}</span>}
      {matches.map(friend => <Contact key={friend.friendshipId} friend={friend}
        current={selected === friend.friendshipId} status={statuses.get(friend.friendshipId)}
        pending={team.pendingByFriend[friend.friendshipId]?.length ?? 0} onOpen={onOpen} />)}
    </ContactRows>
  </section>
}

const sections = [{ value: 'members', label: '团队' }, { value: 'friends', label: '好友' }] as const
type Section = typeof sections[number]['value']

export function Contacts({ client, team, user, ...navigation }: Props & Navigation) {
  const [view, setView] = useState<RequestView | 'account'>()
  const { snapshot } = team
  const id = useId()
  const revision = snapshot?.teamRevision
  const [section, setSection] = useState<Section>(navigation.selected || snapshot?.friends.length ? 'friends' : 'members')
  const members = revision && section === 'members'
  const count = incomingCount(team)
  const filter = useDirectoryFilter(client, team)
  const total = snapshot?.friends.length ?? 0
  const Mail = count ? IconMailUnreadOutlineRegular : IconMailReadOutlineRegular
  const close = () => setView(undefined)
  const empty = !members && snapshot?.friends.length === 0
  const inviteFirst = empty && count > 0
  const addFirst = empty && !inviteFirst
  const EmptyIcon = inviteFirst ? IconMailUnreadOutlineRegular : IconUsersOutlineRegular
  const addButton = useRef<HTMLButtonElement>(null)
  const requestsButton = useRef<HTMLButtonElement>(null)
  const previousView = useRef(view)

  useLayoutEffect(() => {
    // Modal restores its trigger unless it moved between the header and the empty state.
    const from = previousView.current
    previousView.current = view
    if (view || !from || from === 'account' || from.handle) return
    const trigger = from.page === 'add' ? addButton.current : requestsButton.current
    if (trigger && trigger.ownerDocument.activeElement === trigger.ownerDocument.body && !isBehindModal(trigger)) trigger.focus()
  }, [view])

  // Never reuse a focused button for the other action when an invitation arrives or disappears.
  const add = <Button key="add" ref={addButton} aria-label="添加好友" title="添加好友" aria-haspopup="dialog"
    className="spark-add" variant={addFirst ? 'primary' : 'ghost'} onClick={() => setView({ page: 'add' })}>
    <IconPlusOutlineRegular size={20} />{addFirst && '添加好友'}
  </Button>
  const requests = <Button key="requests" ref={requestsButton} aria-label="好友申请" title="好友申请"
    aria-description={count ? count + ' 条收到的申请' : undefined} aria-haspopup="dialog"
    variant={inviteFirst ? 'primary' : 'ghost'} onClick={openRequests}>
    {inviteFirst ? '查看申请' : <>
      <Mail size={20} />
      {count > 0 && <span className="spark-count">{shortCount(count)}</span>}
    </>}
  </Button>

  function open(friend: Friend) {
    setSection('friends')
    navigation.onOpen(friend)
  }

  function openRequests() {
    const showSent = count === 0 && (snapshot?.outgoing.length ||
      outgoingAccessRequests(team, filter.online, client.snapshot().requestedGrants).length)
    setView({ page: showSent ? 'outgoing' : 'incoming' })
  }

  function memberAction({ handle }: User) {
    const friend = snapshot?.friends.find(item => item.handle === handle)
    if (friend) return <Button size="sm" variant="outline" onClick={() => open(friend)}>打开会话</Button>
    const page = requestHint(team, handle)?.page ?? 'add'
    return <Button size="sm" variant={page === 'outgoing' ? 'ghost' : 'outline'} aria-haspopup="dialog"
      onClick={() => setView({ page, handle })}>
      {page === 'incoming' ? '查看申请' : page === 'outgoing' ? '已发送' : '添加好友'}
    </Button>
  }

  const content = !snapshot ? <div className="spark-row spark-contacts-empty"><StateDot state="ongoing" />正在同步通讯录</div>
    : members ? <CompanyDirectory revision={revision} online={filter.online} action={memberAction} />
      : empty ? <div className="spark-stack spark-scroll spark-contacts-empty">
        <EmptyIcon size={36} />
        <h2>{inviteFirst ? '收到 ' + count + ' 条好友申请' : '暂无好友'}</h2>
        {inviteFirst ? requests : add}
        <MyHandle handle={user.handle} />
      </div> : <Directory {...navigation} client={client} team={team} friends={snapshot.friends} filter={filter} onRequest={setView} />
  return <div className="spark-contacts" onKeyDownCapture={event => {
    if (!isPanelFind(event)) return
    const input = event.currentTarget.querySelector<HTMLInputElement>('.spark-contact-search input')
    if (!input) return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) {
      input.focus()
      input.select()
    }
  }}>
    <header className="spark-row spark-contacts-header">
      <h1 className="spark-grow" aria-label={!members && total > 99 && filter.showAvailable ? '好友 ' + total : undefined}>
        {revision ? '通讯录' : '好友'}{!members && total > 0 && <small className="spark-subtle" title={total + ' 位好友'}>
          {filter.showAvailable ? shortCount(total) : total}
        </small>}
      </h1>
      {!members && filter.showAvailable && <Button {...filter.toggle('available')} className="spark-contact-filter spark-available-filter"
        aria-description={availableHint} title={filter.mode === 'available' ? '显示全部好友' : availableHint}>
        可委托
      </Button>}
      <Button aria-label="我的账号" title="我的账号" aria-haspopup="dialog" onClick={() => setView('account')}>
        <IconUserOutlineRegular size={20} />
      </Button>
      {!inviteFirst && requests}
      {!addFirst && add}
    </header>
    {revision ? <>
      <SegmentedControl id={id} options={sections} label="通讯录" value={section} onChange={setSection} />
      <div className="spark-stack spark-contact-panel" role="tabpanel" id={id + '-' + section + '-panel'}
        aria-labelledby={id + '-' + section}>{content}</div>
    </> : content}
    {view === 'account' ? <Account client={client} team={team} user={user} close={close} />
      : view && <Requests client={client} team={team} initial={view} close={close} onOpen={open} />}
  </div>
}
