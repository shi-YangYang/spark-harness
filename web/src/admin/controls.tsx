import { type ReactNode, useEffect, useRef, useState } from 'react'
import { AdminError } from './api.ts'
import { Icon, type SymbolName } from './icons.tsx'

export const time = (date: number) => new Date(date).toLocaleString('sv-SE', { hour12: false })
export const size = (n: number) => n < 1024 ? n + ' B' : n < 1024 * 1024
  ? (n / 1024).toFixed(1) + ' KB' : (n / 1024 / 1024).toFixed(2) + ' MB'

type Failure = { text: string; stale: boolean }
type Page = { page: number; limit: number; total: number }

function failure(error: unknown): Failure {
  return {
    text: error instanceof Error ? error.message : '操作失败，请重试',
    stale: error instanceof AdminError && [0, 404, 412].includes(error.status),
  }
}

// A newer filter, refresh or navigation takes precedence over outstanding reads.
export function useData<Q extends object, T>(load: (query: Q) => Promise<T>, initial: Q, seed?: T) {
  const [query, setQuery] = useState(initial)
  const [data, setData] = useState(seed)
  const [error, setError] = useState<Failure>()
  const [loading, setLoading] = useState(!seed)
  const [notice, setNotice] = useState('')
  const skip = useRef(!!seed)
  useEffect(() => {
    if (skip.current) { skip.current = false; return }
    let current = true
    const timer = window.setTimeout(() => {
      void load(query).then(next => {
        if (!current) return
        setData(next)
        setLoading(false)
      }, reason => {
        if (!current) return
        setError({ ...failure(reason), stale: true })
        setLoading(false)
      })
    }, 'q' in query && query.q ? 220 : 0)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [query, load])

  function refresh(change?: Partial<Q>, message = '') {
    setLoading(true)
    setError(undefined)
    setNotice(message)
    setQuery(previous => ({ ...previous, ...change }))
  }
  return { data, setData, query, loading, refresh, notice, error }
}

// Lock on the event itself, not on the next render. A stale write must never retry silently.
export function useAction() {
  const lock = useRef(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState<Failure>()
  async function run(label: string, perform: () => Promise<void>) {
    if (lock.current || error?.stale) return
    lock.current = true
    setBusy(label)
    setError(undefined)
    try { await perform() }
    catch (reason) { setError(failure(reason)) }
    finally {
      lock.current = false
      setBusy('')
    }
  }
  const clear = () => setError(undefined)
  return { busy, error, run, clear, blocked: !!busy || !!error?.stale }
}

export function FailureNotice({ error, reload }: { error?: Failure; reload(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { if (error) ref.current?.focus() }, [error])
  if (!error) return null
  return <div ref={ref} tabIndex={-1} className="notice error" role="alert">
    <Icon name="info" /><span>{error.text}</span>
    {error.stale && <button type="button" onClick={reload}>重新加载</button>}
  </div>
}

export function Notice({ children }: { children: ReactNode }) {
  return <div className="notice" role="status"><Icon name="info" />{children}</div>
}

export function Feedback({ error, reload, notice }: { error?: Failure; reload(): void; notice?: string }) {
  const [visible, setVisible] = useState(!!notice)
  useEffect(() => {
    setVisible(!!notice)
    if (!notice) return
    const timer = window.setTimeout(() => setVisible(false), 4500)
    return () => window.clearTimeout(timer)
  }, [notice])
  return <>
    {visible && notice && <div className="toast" role="status"><Icon name="check" />{notice}</div>}
    {error && <FailureNotice error={error} reload={reload} />}
  </>
}

export function PageHeader({ title, loading, reload, children }: {
  title: string; loading: boolean; reload(): void; children?: ReactNode
}) {
  return <header className="page-header">
    <h1 tabIndex={-1}>{title}</h1>
    <button className="refresh" onClick={reload} disabled={loading} aria-label="刷新" title="刷新">
      <Icon name="refresh" /><span>刷新</span>
    </button>
    {children}
  </header>
}

export function Badge({ tone = '', children }: { tone?: string; children: ReactNode }) {
  return <span className={'badge ' + tone}>{children}</span>
}

export function Empty({ name, title, children }: { name: SymbolName; title: string; children?: ReactNode }) {
  return <div className="empty">
    <span className="illustration"><Icon name={name} size={30} /></span>
    <h3>{title}</h3>
    {children}
  </div>
}

export function Search({ value, label, change }: { value: string; label: string; change(text: string): void }) {
  return <label className="search">
    <Icon name="search" />
    <input type="search" aria-label={label} placeholder={label} value={value} maxLength={128}
      autoComplete="off" onChange={event => change(event.target.value)} />
  </label>
}

export function Filter<K extends string>({ value, label, options, change }: {
  value: K; label: string; options: Record<K, string>; change(value: K): void
}) {
  return <label className="filter">
    <select aria-label={label} value={value} onChange={event => change(event.target.value as K)}>
      {Object.keys(options).map(key => <option value={key} key={key}>{options[key as K]}</option>)}
    </select>
    <Icon name="down" size={15} />
  </label>
}

export function Pager({ data, change, loading }: { data: Page; change(page: number): void; loading: boolean }) {
  const { page, limit, total } = data
  const count = Math.max(1, Math.ceil(total / limit))
  if (!total && page === 1) return null
  return <footer className="pager">
    <span>共 {total} 条</span>
    <button className="icon-button" aria-label="上一页" disabled={loading || page <= 1}
      onClick={() => change(Math.min(count, page - 1))}><Icon name="left" size={16} /></button>
    <span>{page} / {count}</span>
    <button className="icon-button" aria-label="下一页" disabled={loading || page >= count}
      onClick={() => change(page + 1)}><Icon name="right" size={16} /></button>
  </footer>
}

export function Copy({ value, label }: { value: string; label: string }) {
  const [tip, setTip] = useState('')
  useEffect(() => {
    if (!tip) return
    const timer = window.setTimeout(() => setTip(''), 2500)
    return () => window.clearTimeout(timer)
  }, [tip])
  return <button className="copy icon-button" type="button" aria-label={'复制' + label} title={'复制' + label}
    onClick={async () => {
      try { await navigator.clipboard.writeText(value); setTip('已复制') }
      catch { setTip('请手动复制') }
    }}>
    <Icon name={tip === '已复制' ? 'check' : 'copy'} size={16} />
    {tip && <span role="status">{tip}</span>}
  </button>
}
