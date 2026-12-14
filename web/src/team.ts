import { useState, useSyncExternalStore } from 'react'
import type { StudioApi, StudioState } from '../../src/shared/studio.ts'
import type { Friend, TeamChannel } from '../../src/shared/team.ts'
import { createDrafts } from './drafts.ts'

const reopen = '请从本机登录链接重新打开工作台'
const disconnected = '实时更新中断，正在重连'
class LoginRequired extends Error {}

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
  const response = await fetch('/spark/' + method, {
    method: 'POST', mode: 'same-origin', redirect: 'error', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Spark-Client': '1' },
    body: JSON.stringify(input), signal,
  })
  const json = response.headers.get('content-type')?.startsWith('application/json')
  if (method === 'state' && (response.status === 401 || response.status === 403 || (response.ok && !json))) {
    throw new LoginRequired(reopen)
  }
  if (!json) throw new Error(reopen)
  const data = await response.json()
  if (!response.ok) throw new ApiError(data.message, data.code)
  return data
}

export function describe(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : '无法连接本机工作台'
}

type View = {
  state?: StudioState
  issue?: string
  retry?: () => void
  selected?: string
  channel: TeamChannel
  alert?: string
}

/** One stream for all slots. No account or draft is serialized in the browser. */
export function createTeam() {
  const listeners = new Set<() => void>()
  const drafts = createDrafts(input => api('send', input), error =>
    error instanceof ApiError && ['agent_access_denied', 'agent_access_changed'].includes(error.code)
      ? '对方的授权已变化，任务草稿已保留。' : '发送未确认：' + describe(error))
  let view: View = { channel: 'chat' }

  function publish(change: Partial<View>) {
    view = { ...view, ...change }
    for (const listener of listeners) listener()
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  function update(state: StudioState, issue?: string, retry?: () => void) {
    let selected = view.selected
    if (view.state?.team.user?.handle !== state.team.user?.handle || view.state?.team.relay !== state.team.relay) {
      drafts.prune()
      selected = undefined
    } else if (state.team.snapshot) {
      const valid = new Set(state.team.snapshot.friends.map(friend => friend.friendshipId))
      drafts.prune(valid)
      if (selected && !valid.has(selected)) selected = undefined
    }
    publish({ state, selected, issue, retry })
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
      stop.abort()
      document.removeEventListener('visibilitychange', wake)
    }

    function expired() {
      disconnect()
      publish({ issue: reopen, retry: undefined })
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
          const state = await api('state', {}, AbortSignal.any([stop.signal, timeout]))
          if (stop.signal.aborted) return
          if (!online) {
            update(state, disconnected, schedule(listen))
            break
          }
          delay = 1000
          update(state)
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
      stream.onmessage = () => {
        if (stop.signal.aborted || stream !== events) return
        online = true
        // A late first message supersedes a reconnect, not a failed read's backoff.
        if (pending?.action === listen) cancelRetry()
        void refresh()
      }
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
    return () => {
      disconnect()
      drafts.prune()
    }
  }

  return {
    connect,
    snapshot: () => view,
    useView() { return useSyncExternalStore(subscribe, () => view) },
    alert(message?: string) { publish({ alert: message }) },
    open(friend?: Friend, channel: TeamChannel = 'chat') { publish({ selected: friend?.friendshipId, channel }) },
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
