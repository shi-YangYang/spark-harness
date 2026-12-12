import { useCallback, useEffect, useRef, useState } from 'react'
import type { StudioApi, StudioState } from '../../src/shared/studio.ts'

const nonce = document.querySelector<HTMLMetaElement>('meta[name=spark-nonce]')!.content

export async function api<K extends keyof StudioApi>(
  method: K, input: StudioApi[K][0], signal?: AbortSignal,
): Promise<StudioApi[K][1]> {
  const response = await fetch('/api/' + method, {
    method: 'POST', credentials: 'same-origin', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', 'X-Spark-Nonce': nonce },
    body: JSON.stringify(input),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.message || '操作未完成')
  return data
}

export function describe(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : '无法连接工作台，请检查本机服务'
}

/** Events are invalidations, not deltas. Serialize reads to prevent stale account snapshots. */
export function useStudio() {
  const [state, setState] = useState<StudioState>()
  const [error, setError] = useState('')
  const current = useRef<Promise<void> | null>(null)
  const dirty = useRef(false)
  const refresh = useCallback(() => {
    dirty.current = true
    if (!current.current) {
      current.current = (async () => {
        do {
          dirty.current = false
          try {
            setState(await api('state', {}))
            setError('')
          } catch (e) { setError(describe(e)) }
        } while (dirty.current)
      })().finally(() => { current.current = null })
    }
    return current.current
  }, [])

  useEffect(() => {
    void refresh()
    const events = new EventSource('/api/events')
    events.onmessage = refresh
    events.onerror = () => setError('工作台连接中断，正在重连')
    const wake = () => { if (!document.hidden) void refresh() }
    document.addEventListener('visibilitychange', wake)
    return () => {
      events.close()
      document.removeEventListener('visibilitychange', wake)
    }
  }, [refresh])
  return { state, error, refresh }
}
