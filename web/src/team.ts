import { useState, useSyncExternalStore } from 'react'
import type { StudioApi, StudioState } from '../../src/shared/studio.ts'
import type { Friend } from '../../src/shared/team.ts'

export async function api<K extends keyof StudioApi>(
  method: K, input: StudioApi[K][0], signal?: AbortSignal,
): Promise<StudioApi[K][1]> {
  const response = await fetch('/spark/' + method, {
    method: 'POST', mode: 'same-origin', redirect: 'error', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Spark-Client': '1' },
    body: JSON.stringify(input), signal,
  })
  if (!response.headers.get('content-type')?.startsWith('application/json')) {
    throw new Error('请从本机登录链接重新打开工作台')
  }
  const data = await response.json()
  if (!response.ok) throw new Error(data.message)
  return data
}

export function describe(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : '无法连接本机工作台'
}

export type Draft = Pick<StudioApi['send'][0], 'text' | 'kind' | 'clientId'> & { shared?: boolean }

type View = {
  state?: StudioState
  issue?: string
  selected?: string
  alert?: string
}

/** One stream for all slots. No account or draft is serialized in the browser. */
export function createTeam() {
  const listeners = new Set<() => void>()
  const drafts = new Map<string, Draft>()
  let view: View = {}

  function publish(change: Partial<View>) {
    view = { ...view, ...change }
    for (const listener of listeners) listener()
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  function connect() {
    const events = new EventSource('/spark/events')
    const stop = new AbortController()
    let reading = false
    let dirty = false
    // The first refresh also follows every SSE reconnect. Never let two
    // state reads publish out of order across a login or a friendship change.
    async function refresh() {
      dirty = true
      if (reading) return
      reading = true
      do {
        dirty = false
        try {
          const state = await api('state', {}, stop.signal)
          if (stop.signal.aborted) return
          const valid = new Set(state.team.snapshot?.friends.map(friend => friend.friendshipId))
          if (view.state?.team.user?.handle !== state.team.user?.handle) {
            drafts.clear()
            publish({ selected: undefined, state, issue: undefined })
          } else {
            for (const id of drafts.keys()) if (!valid.has(id)) drafts.delete(id)
            const selected = view.selected && valid.has(view.selected) ? view.selected : undefined
            publish({ state, selected, issue: undefined })
          }
        } catch (error) {
          if (!stop.signal.aborted) publish({ issue: describe(error) })
        }
      } while (dirty)
      reading = false
    }
    events.onmessage = refresh
    events.onerror = () => publish({
      issue: events.readyState === EventSource.CLOSED ? '请从本机登录链接重新打开工作台' : '连接中断，正在重连',
    })
    const wake = () => { if (!document.hidden) void refresh() }
    document.addEventListener('visibilitychange', wake)
    return () => {
      events.close()
      stop.abort()
      document.removeEventListener('visibilitychange', wake)
      drafts.clear()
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
