import { useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { notificationCursor } from '../../src/shared/notifications.ts'
import type { StudioApi, StudioState, TeamState } from '../../src/shared/studio.ts'
import type { Friend, Message } from '../../src/shared/team.ts'
import { requestRevision, trackRequestedGrants, type RequestedGrants } from './friends/access.ts'
import { createDrafts } from './friends/drafts.ts'
import { serviceMessage } from './service-message.ts'

const reopen = '请重新启动 Spark Harness 桌面'
const disconnected = '实时更新中断，正在重连'
const upgrade = '请升级 Spark Harness 后再使用 Agent 聊天'
export class LoginRequired extends Error {}

function agentMessage(message: Message) {
  return message.kind === 'ask' || message.kind === 'reply'
}

// Older hosts either have no channel summaries or mix both channels into last/unread.
function incompatible({ channels, last, unread }: Friend) {
  return !channels?.agent || 'chat' in channels || channels.agent.unread !== unread ||
    channels.agent.last?.id !== last?.id || (!!last && !agentMessage(last))
}

export class ApiError extends Error {
  readonly code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

export async function api<K extends keyof StudioApi>(
  method: K, input: StudioApi[K][0], signal?: AbortSignal,
): Promise<StudioApi[K][1]> {
  // A host can change before the next snapshot. Never use its mixed default, even on a retry.
  const body = method === 'history' || method === 'read' ? { ...input, channel: 'agent' } : input
  const response = await fetch('/spark/' + method, {
    method: 'POST', mode: 'same-origin', redirect: 'error', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Spark-Client': '1' },
    body: JSON.stringify(body), signal,
  })
  const json = response.headers.get('content-type')?.startsWith('application/json')
  if ((method === 'state' || method === 'usageSummary') &&
      (response.status === 401 || response.status === 403 || (response.ok && !json))) {
    throw new LoginRequired(reopen)
  }
  if (!json) throw new Error(reopen)
  const data = await response.json()
  if (!response.ok) throw new ApiError(serviceMessage(data.message, '操作未完成，请稍后重试。'), data.code)
  if (method === 'state' && data.access) throw new LoginRequired(reopen)
  if (method === 'history' && !data.messages.every(agentMessage)) throw new Error(upgrade)
  return data
}

export function describe(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError || error instanceof SyntaxError)
    ? serviceMessage(error.message, '操作未完成，请稍后重试。') : '无法连接本机工作台'
}

type Application = { revision: number; acknowledged?: boolean }
type View = {
  state?: Omit<StudioState, 'team'> & { team?: TeamState }
  issue?: string
  // Unlike a transient interruption, the previous identity is no longer usable.
  sessionBlocked?: true
  retry?: () => void
  applying?: ReadonlyMap<string, Application>
  requestedGrants?: RequestedGrants
  selected?: string
  alert?: string
}

// Only walk freshly decoded JSON. Keep references to unchanged branches without
// retaining a second, serialized copy of the directory and its message previews.
function reuse<T>(previous: T | undefined, next: T, resolvedFriends?: Friend[]): T {
  if (!previous || !next || next === resolvedFriends || typeof next !== 'object' || typeof previous !== 'object'
    || Array.isArray(previous) !== Array.isArray(next)) return next
  const keys = Object.keys(next) as (keyof T)[]
  let same = keys.length === Object.keys(previous).length
  for (const key of keys) {
    next[key] = reuse(previous[key], next[key], resolvedFriends)
    if (previous[key] !== next[key]) same = false
  }
  return same ? previous : next
}

// Activity can move the last contact to the top. Match the relation before
// comparing its full contents, but compare positions to retain the new order.
function reuseFriends(previous: Friend[], next: Friend[]) {
  let byId: Map<string, Friend> | undefined
  let same = previous.length === next.length
  for (const [i, friend] of next.entries()) {
    let prior: Friend | undefined = previous[i]
    if (prior?.friendshipId !== friend.friendshipId) {
      byId ??= new Map(previous.map(row => [row.friendshipId, row]))
      prior = byId.get(friend.friendshipId)
    }
    next[i] = reuse(prior, friend)
    if (next[i] !== previous[i]) same = false
  }
  return same ? previous : next
}

/** One stream for all slots. No account or draft is serialized in the browser. */
export function createTeam() {
  const listeners = new Set<() => void>()
  const confirmations = new Map<() => void, RefObject<boolean>>()
  const drafts = createDrafts(input => api('send', input), error =>
    error instanceof ApiError && ['agent_access_denied', 'agent_access_changed'].includes(error.code)
      ? { kind: 'access', message: '对方的授权已变化，草稿已保留。' }
      : { kind: 'unconfirmed', message: '发送未确认：' + describe(error) })
  let view: View = {}

  function publish(change: Partial<View>) {
    if ((Object.keys(change) as (keyof View)[]).every(key => change[key] === view[key])) return
    view = { ...view, ...change }
    for (const listener of listeners) listener()
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  // The same action can move between chat and two pickers before its receipt.
  // Keep it locked through remounts until the stream confirms the new state.
  async function requestAccess(friend: Friend) {
    const team = view.state?.team
    const { handle: peer, friendshipId } = friend
    const revision = requestRevision(friend)
    if (view.issue || !team?.user || team.error || team.status !== 'online' || !team.taskAccessSupported ||
        !team.snapshot?.friends.includes(friend) || revision === undefined || view.applying?.has(friendshipId)) return
    const ticket = { revision }
    publish({ applying: new Map(view.applying).set(friendshipId, ticket) })
    try {
      await api('accessRequest', { action: 'request', peer, friendshipId, revision }, AbortSignal.timeout(10000))
    } catch (error) {
      if (view.applying?.get(friendshipId) !== ticket) return
      const applying = new Map(view.applying)
      applying.delete(friendshipId)
      publish({ applying })
      throw error
    }
    if (view.applying?.get(friendshipId) !== ticket) return
    // A reset can erase the request before we ever see it pending. Only a read
    // started with this receipt can confirm the same revision is available again.
    publish({ applying: new Map(view.applying).set(friendshipId, { revision, acknowledged: true }) })
    window.dispatchEvent(new Event('spark:update'))
  }

  function update(state: StudioState, atStart: View['applying'], issue?: string, retry?: () => void) {
    const { team, ...local } = state
    if (team.error) {
      const error = serviceMessage(team.error, '连接中断，请检查网络。')
      state = { ...local, team: { ...team, error } }
    }
    if (team.snapshot?.friends.some(incompatible)) {
      confirmations.clear()
      drafts.prune()
      publish({ state: local, applying: undefined, requestedGrants: undefined, selected: undefined,
        alert: undefined, issue: upgrade, sessionBlocked: true, retry: undefined })
      return
    }
    let { selected, applying, requestedGrants } = view
    if (view.state?.team?.user?.handle !== team.user?.handle || view.state?.team?.relay !== team.relay) {
      confirmations.clear()
      drafts.prune()
      selected = undefined
      applying = undefined
      requestedGrants = undefined
    } else if (team.snapshot) {
      const previous = view.state?.team?.snapshot
      if (team.user && previous) team.snapshot.friends = reuseFriends(previous.friends, team.snapshot.friends)
      if (applying?.size && team.status === 'online' && !team.error && !issue) {
        const pending = new Map<string, Application>()
        for (const friend of team.snapshot.friends) {
          const ticket = applying.get(friend.friendshipId)
          if (!ticket || requestRevision(friend) !== ticket.revision) continue
          if (ticket.acknowledged && atStart?.get(friend.friendshipId) === ticket) continue
          pending.set(friend.friendshipId, ticket)
        }
        if (pending.size !== applying.size) applying = pending
      }
      const valid = new Set(team.snapshot.friends.map(friend => friend.friendshipId))
      drafts.prune(valid)
      if (selected && !valid.has(selected)) selected = undefined
    }
    // Never walk shared rows a second time or match a different account's directory by position.
    const current = reuse(view.state, state, team.snapshot?.friends)
    if (!team.user || !team.snapshot || !team.taskAccessSupported) requestedGrants = undefined
    // Offline snapshots mask canAsk. Hide returns until a live read confirms them.
    else if (!issue && !team.error && team.status === 'online' && (view.issue || current.team !== view.state?.team)) {
      requestedGrants = trackRequestedGrants(team.snapshot.friends, requestedGrants, selected)
    }
    publish({ state: current, selected, applying, requestedGrants, issue, sessionBlocked: undefined, retry })
  }

  function connect() {
    let events: EventSource
    const stop = new AbortController()
    let online = false
    let firstMessage: number | undefined
    let reading = false
    let dirty = false
    let pending: { id: number; action: () => void } | undefined
    let delay = 1000

    function disconnect() {
      window.clearTimeout(firstMessage)
      window.clearTimeout(pending?.id)
      events.close()
      confirmations.clear()
      stop.abort()
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('spark:update', refresh)
    }

    function expired() {
      disconnect()
      publish({ issue: reopen, sessionBlocked: true, retry: undefined, requestedGrants: undefined })
    }

    function cancelRetry() {
      window.clearTimeout(pending?.id)
      pending = undefined
      publish({ retry: undefined })
    }

    // A manual retry replaces the scheduled attempt; a stale button can't run it twice.
    function schedule(action: () => void) {
      function retry() {
        if (stop.signal.aborted || pending?.id !== id) return
        cancelRetry()
        action()
      }
      const id = window.setTimeout(retry, delay)
      pending = { id, action }
      delay = Math.min(30000, delay * 2)
      return retry
    }

    // The first refresh also follows every SSE reconnect. Never let two
    // state reads publish out of order across a login or a friendship change.
    async function refresh() {
      // During backoff the scheduled read already covers further invalidations.
      if (stop.signal.aborted || pending) return
      window.clearTimeout(firstMessage)
      dirty = true
      if (reading) return
      reading = true
      do {
        dirty = false
        const timeout = AbortSignal.timeout(8000)
        try {
          const applying = view.applying
          // Only receipts already received at the start of this read can be confirmed.
          const waiting = confirmations.size && [...confirmations.keys()]
          const state = await api('state', {}, AbortSignal.any([stop.signal, timeout]))
          if (stop.signal.aborted) return
          if (!online) {
            update(state, applying, disconnected, schedule(listen))
            break
          }
          delay = 1000
          update(state, applying)
          const team = view.state?.team
          if (waiting && !view.issue && team?.user && team.snapshot && team.status === 'online' && !team.error) {
            for (const confirm of waiting) if (confirmations.delete(confirm)) confirm()
          }
        } catch (error) {
          if (stop.signal.aborted) return
          if (error instanceof LoginRequired) return expired()
          const problem = timeout.aborted ? '读取好友状态超时' : '暂时无法读取好友状态'
          publish({ issue: problem + '，正在自动重试', retry: schedule(refresh) })
          break
        }
      } while (dirty)
      reading = false
    }
    function listen() {
      events?.close()
      online = false
      const stream = new EventSource('/spark/events')
      events = stream
      // The studio sends a refresh immediately. If the handshake stalls,
      // load a snapshot anyway and give this stream until the next retry.
      firstMessage = window.setTimeout(refresh, 350)
      // EventSource may reconnect the same object before the scheduled replacement.
      let changed = notificationCursor()
      stream.onopen = () => { changed = notificationCursor() }
      const receive = (event: MessageEvent<string>) => {
        if (stop.signal.aborted || stream !== events) return
        if (!changed(event.type, event.data, event.lastEventId)) return
        online = true
        // A late first message supersedes a reconnect, not a failed read's backoff.
        if (pending?.action === listen) cancelRetry()
        void refresh()
      }
      stream.onmessage = receive
      stream.addEventListener('checkpoint', receive)
      stream.onerror = () => {
        if (stop.signal.aborted || stream !== events) return
        online = false
        if (pending) return
        publish({ issue: disconnected })
        // Check authorization before replacing a closed or reconnecting stream.
        void refresh()
      }
    }
    const wake = () => { if (!document.hidden) void refresh() }
    listen()
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('spark:update', refresh)
    return () => {
      disconnect()
      drafts.prune()
    }
  }

  return {
    connect, subscribe, requestAccess,
    snapshot: () => view,
    useView() { return useSyncExternalStore(subscribe, () => view) },
    useValue<T>(select: (view: View) => T) { return useSyncExternalStore(subscribe, () => select(view)) },
    // A fresh read may reuse the entire View. Notify only the panel awaiting it.
    useAfterSync() {
      const mounted = useRef(false)
      useLayoutEffect(() => {
        mounted.current = true
        return () => {
          mounted.current = false
          for (const [confirm, owner] of confirmations) if (owner === mounted) confirmations.delete(confirm)
        }
      }, [])
      return (confirm: () => void) => {
        if (mounted.current) confirmations.set(confirm, mounted)
      }
    },
    alert(message?: string) { publish({ alert: message }) },
    open(friend?: Friend) {
      let { requestedGrants } = view
      if (friend && !friend.accessRequest?.outgoing && requestedGrants?.has(friend.friendshipId)) {
        const remaining = new Map(requestedGrants)
        remaining.delete(friend.friendshipId)
        requestedGrants = remaining.size ? remaining : undefined
      }
      publish({ selected: friend?.friendshipId, requestedGrants })
    },
    drafts,
  }
}

export type Team = ReturnType<typeof createTeam>

export function useAction(team: Team, feedback = team.alert) {
  const [busy, setBusy] = useState(false)
  async function run(task: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    feedback()
    try { await task() }
    catch (error) { feedback(describe(error)) }
    finally { setBusy(false) }
  }
  return { busy, run }
}
