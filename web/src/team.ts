import { useState, useSyncExternalStore } from 'react'
import type { StudioApi, StudioState } from '../../src/shared/studio.ts'
import type { Friend } from '../../src/shared/team.ts'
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
  alert?: string
}

/** One stream for all slots. No account or draft is serialized in the browser. */
export function createTeam() {
  const listeners = new Set<() => void>()
  const drafts = createDrafts(input => api('send', input), describe)
  let view: View = {}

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
    if (view.state?.team.user?.handle !== state.team.user?.handle) {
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
    let reading = false
    let dirty = false
    let timer: number | undefined
    let delay = 1000

    function disconnect() {
      window.clearTimeout(timer)
      events.close()
      stop.abort()
      document.removeEventListener('visibilitychange', wake)
    }

    function expired() {
      disconnect()
      publish({ issue: reopen, retry: undefined })
    }

    // A manual retry replaces the scheduled attempt; a stale button can't run it twice.
    function schedule(action: () => void) {
      function retry() {
        if (stop.signal.aborted || timer !== scheduled) return
        window.clearTimeout(scheduled)
        timer = undefined
        publish({ retry: undefined })
        action()
      }
      const scheduled = window.setTimeout(retry, delay)
      timer = scheduled
      delay = Math.min(30000, delay * 2)
      return retry
    }

    // The first refresh also follows every SSE reconnect. Never let two
    // state reads publish out of order across a login or a friendship change.
    async function refresh() {
      // During backoff the scheduled read already covers further invalidations.
      if (stop.signal.aborted || timer !== undefined) return
      dirty = true
      if (reading) return
      reading = true
      do {
        dirty = false
        const timeout = AbortSignal.timeout(8000)
        try {
          const state = await api('state', {}, AbortSignal.any([stop.signal, timeout]))
          if (stop.signal.aborted) return
          if (events.readyState === EventSource.CLOSED) {
            update(state, disconnected, schedule(listen))
            break
          }
          const online = events.readyState === EventSource.OPEN
          if (online) delay = 1000
          update(state, online ? undefined : disconnected)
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
      const stream = new EventSource('/spark/events')
      events = stream
      stream.onmessage = refresh
      stream.onerror = () => {
        if (stop.signal.aborted || stream !== events || timer !== undefined) return
        publish({ issue: disconnected })
        // CONNECTING streams recover natively. CLOSED can also mean HTTP 503;
        // check the snapshot for authorization before opening a replacement.
        if (stream.readyState === EventSource.CLOSED) void refresh()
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
    useView() { return useSyncExternalStore(subscribe, () => view) },
    alert(message?: string) { publish({ alert: message }) },
    open(friend?: Friend) { publish({ selected: friend?.friendshipId }) },
    drafts,
  }
}

export type Team = ReturnType<typeof createTeam>

export function useAction(team: Team) {
  const [busy, setBusy] = useState(false)
  async function run(task: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    team.alert()
    try { await task() }
    catch (error) { team.alert(describe(error)) }
    finally { setBusy(false) }
  }
  return { busy, run }
}
