import { useSyncExternalStore } from 'react'
import { personalRevisionInput, type UnregulatedState } from '../../../src/shared/studio.ts'
import { api, ApiError, describe } from '../team.ts'

type Draft = Pick<UnregulatedState, 'enabled' | 'prompt'>
type View = {
  current?: UnregulatedState
  draft?: Draft
  pending?: 'read' | 'save' | 'reset'
  conflict?: boolean
  issue?: string
  notice?: string
}

function matches(value: Draft, current: UnregulatedState) {
  return value.enabled === current.enabled && value.prompt === current.prompt
}

async function revision(state: UnregulatedState) {
  const bytes = new TextEncoder().encode(personalRevisionInput(state))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** The native settings sheet unmounts sections. Keep the draft and its receipt in this Client only. */
export function createPreferences() {
  const listeners = new Set<() => void>()
  let view: View = {}
  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  function publish(next: View) {
    view = next
    for (const listener of listeners) listener()
  }

  async function read(changed = false) {
    publish({ ...view, pending: 'read', issue: undefined, notice: undefined })
    try {
      const current = await api('unregulated', {}, AbortSignal.timeout(10_000))
      const draft = view.draft
      if (draft && !matches(draft, current)) {
        const conflict = view.conflict || !view.current || !matches(view.current, current) || view.current.source !== current.source
        publish({ current, draft, conflict })
      } else {
        publish({ current, notice: changed ? '已载入其他窗口的新偏好' : undefined })
      }
    } catch (error) {
      publish({ ...view, pending: undefined, issue: describe(error) })
    }
  }

  return {
    useView() { return useSyncExternalStore(subscribe, () => view) },
    open() { if (!view.pending) void read() },
    edit(next: Draft) {
      const { current, conflict } = view
      if (!current || view.pending) return
      publish(matches(next, current) ? { current } : { current, draft: next, conflict })
    },
    discard() {
      if (view.pending) return
      publish({ current: view.current })
      void read()
    },
    async submit(reset: boolean) {
      const { current, draft } = view
      if (!current || view.pending || (!reset && !draft)) return
      publish({ ...view, pending: reset ? 'reset' : 'save', issue: undefined, notice: undefined })
      try {
        const ifMatch = await revision(current)
        const signal = AbortSignal.timeout(10_000)
        const saved = reset ? await api('resetUnregulated', { ifMatch }, signal)
          : await api('saveUnregulated', { ...draft!, ifMatch }, signal)
        publish({ current: saved, notice: reset ? '已恢复默认' : '已保存' })
      } catch (error) {
        if (error instanceof ApiError && error.code === 'preferences_changed') return read(true)
        publish({ ...view, pending: undefined, issue: describe(error) })
      }
    },
  }
}
