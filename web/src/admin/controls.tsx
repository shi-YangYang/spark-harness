import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AdminError } from './api.ts'
import { size } from './format.ts'
import { Icon, type SymbolName } from './icons.tsx'
import type { Progress, UploadEvents } from './upload.ts'

export { time, size } from './format.ts'

type Failure = { text: string; stale: boolean }
type Page = { page: number; limit: number; total: number }
type Loader<Q, T> = (query: Q, signal: AbortSignal) => Promise<T>
export type Filters<Q> = RefObject<Q | undefined>

function failure(error: unknown): Failure {
  return {
    text: error instanceof Error ? error.message : '操作失败，请重试',
    stale: error instanceof AdminError && ([0, 404, 412].includes(error.status) || error.status >= 500),
  }
}

// A newer filter, refresh or navigation takes precedence over outstanding reads.
export function useData<Q extends object, T>(load: Loader<Q, T>, initial: Q,
  { seed, filters }: { seed?: T; filters?: Filters<Q> } = {}) {
  // Only the query survives a view change. Never restore rows, revisions or pending edits.
  const [query, setQuery] = useState(() => filters?.current ?? initial)
  const previous = useRef(query)
  const [data, setData] = useState(seed)
  const [error, setError] = useState<Failure>()
  const [loading, setLoading] = useState(!seed)
  const [notice, setNotice] = useState('')
  const skip = useRef(!!seed)
  useLayoutEffect(() => {
    if (skip.current) { skip.current = false; return }
    const typing = 'q' in query && query.q && 'q' in previous.current && query.q !== previous.current.q
    previous.current = query
    if (filters) filters.current = query
    const controller = new AbortController()
    const { signal } = controller
    const timer = window.setTimeout(() => {
      void load(query, signal).then(next => {
        // A read can still settle after cancellation if its body was already consumed.
        if (signal.aborted) return
        setData(next)
        setLoading(false)
      }, reason => {
        if (signal.aborted) return
        setData(undefined)
        setError({ ...failure(reason), stale: true })
        setLoading(false)
      })
    }, typing ? 220 : 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, load, filters])

  function refresh(change?: Partial<Q>, message = '') {
    // Only an unchanged query can retain its disabled rows during refresh (e.g. drawer focus).
    if (change) setData(undefined)
    setLoading(true)
    setError(undefined)
    setNotice(message)
    setQuery(previous => ({ ...previous, ...change }))
  }
  return { data, setData, query, loading, refresh, notice, error }
}

function fileDrag(event: DragEvent) {
  const transfer = event.dataTransfer
  return transfer && (transfer.types.includes('Files') || transfer.files.length) ? transfer : null
}

// Prevent the browser opening a file (including over a modal, sign-in or a disabled view).
export function preventFileNavigation(event: DragEvent) {
  if (fileDrag(event)) event.preventDefault()
}

export function useDropFiles(receive?: (transfer: DataTransfer, zone?: string) => void) {
  const [dragging, setDragging] = useState(false)
  useLayoutEffect(() => {
    function clear() { setDragging(false) }
    function leave(event: DragEvent) { if (!event.relatedTarget) clear() }
    function handle(event: DragEvent) {
      const transfer = fileDrag(event)
      if (!transfer) return
      const zone = event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-drop]')?.dataset.drop : undefined
      if (event.type === 'drop') {
        clear()
        receive?.(transfer, zone)
      } else {
        const active = !!(receive && zone)
        transfer.dropEffect = active ? 'copy' : 'none'
        setDragging(active)
      }
    }
    window.addEventListener('dragover', handle)
    window.addEventListener('drop', handle)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragend', clear)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('dragover', handle)
      window.removeEventListener('drop', handle)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragend', clear)
      window.removeEventListener('blur', clear)
    }
  }, [receive])
  return dragging
}

// Local file reads can overlap. A new choice, even an invalid one, supersedes the previous preview.
export function useFilePreview<T>() {
  const generation = useRef(0)
  const [state, setState] = useState<{ id: number; selection?: T; reading?: boolean; error?: Failure }>({ id: 0 })
  useLayoutEffect(() => () => { generation.current++ }, [])
  function clear(message?: string) {
    setState({ id: ++generation.current, error: message ? { text: message, stale: false } : undefined })
  }
  async function read(source: FileList | DataTransfer | null, inspect: (file: File) => T | Promise<T>) {
    const id = ++generation.current
    setState({ id, reading: true })
    try {
      const files = source && 'files' in source ? source.files : source
      const entries = source && 'items' in source ? Array.from(source.items).filter(item => item.kind === 'file') : []
      if (files?.length !== 1 || entries.length > 1 || entries[0]?.webkitGetAsEntry?.()?.isDirectory) {
        throw new Error('请只选择一个文件，不支持文件夹')
      }
      const selection = await inspect(files[0])
      if (id === generation.current) setState({ id, selection })
    } catch (reason) {
      if (id !== generation.current) return
      const text = reason instanceof Error && !(reason instanceof DOMException)
        ? reason.message : '无法读取文件，请重新选择'
      setState({ id, error: { text, stale: false } })
    }
  }
  const current = () => generation.current === state.id && !state.reading && !state.error
  return { ...state, read, clear, current }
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

// useAction serializes writes; each transfer owns its progress until the response settles.
export function useUpload() {
  const active = useRef<AbortController | null>(null)
  const [progress, setProgress] = useState<Progress>()
  const cancel = () => active.current?.abort('stop')
  useLayoutEffect(() => () => active.current?.abort(), [])

  async function send<T>(request: (events: UploadEvents) => Promise<T>) {
    const controller = new AbortController()
    active.current = controller
    setProgress({ phase: 'preparing', percent: 0 })
    try {
      return await request({
        cancel: controller.signal,
        progress(value) {
          if (active.current === controller) setProgress(value)
        },
      })
    } finally {
      active.current = null
      setProgress(undefined)
    }
  }
  return { send, cancel, progress, submitted: progress?.phase === 'processing' || progress?.phase === 'checking' }
}

function remaining(seconds: number) {
  if (seconds < 60) return seconds + ' 秒'
  if (seconds < 3600) return Math.ceil(seconds / 60) + ' 分钟'
  const minutes = Math.ceil(seconds / 60)
  return Math.floor(minutes / 60) + ' 小时' + (minutes % 60 ? ' ' + minutes % 60 + ' 分钟' : '')
}

const transferLabels = {
  preparing: '正在检查文件…', sending: '正在上传', reconnecting: '正在重新连接…',
  processing: '上传完成，服务器正在处理…', checking: '正在核对结果…',
}

export function UploadProgress({ percent, phase, speed, seconds }: Progress) {
  return <div className="transfer">
    <div>
      <span role="status">{transferLabels[phase]}</span>
      <strong>{percent}%</strong>
    </div>
    <progress aria-label="上传进度" value={percent} max={100} />
    {speed && seconds && <div className="transfer-rate">
      <span>{size(Math.max(1, Math.round(speed)))}/s</span><span>预计剩余 {remaining(seconds)}</span>
    </div>}
  </div>
}

export function FailureNotice({ error, reload, autoFocus = true }: {
  error?: Failure; reload(): void; autoFocus?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { if (error && autoFocus) ref.current?.focus() }, [error, autoFocus])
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

export function ListPanel<T extends Page>({ title, list, filters, reset, blocked, children }: {
  title: string; list: { data?: T; loading: boolean; error?: Failure; refresh(change?: { page: number }): void }
  filters: ReactNode; reset?: () => void; blocked?: boolean; children(data: T): ReactNode
}) {
  const { data, loading, error, refresh } = list
  const toolbar = useRef<HTMLDivElement>(null)
  function focusFilters() {
    toolbar.current?.querySelector<HTMLElement>('input, select')?.focus({ preventScroll: true })
  }
  return <section className="panel" aria-label={title}>
    <div className="toolbar" ref={toolbar}>
      <div className="list-title">
        <h2 tabIndex={-1}>{title}</h2>
        <small aria-live="polite">{loading ? '读取中…' : data && '共 ' + data.total + ' 条'}</small>
        {reset && <button className="plain reset-filter" onClick={() => {
          focusFilters()
          reset()
        }}>清除筛选</button>}
      </div>
      {filters}
    </div>
    <div className="results" aria-busy={loading}>
      <FailureNotice error={error} autoFocus={false} reload={() => { focusFilters(); refresh() }} />
      {data && <>
        {children(data)}
        <Pager data={data} loading={loading || !!blocked} change={page => refresh({ page })} />
      </>}
    </div>
  </section>
}

export function useSearchList<Q extends { q: string; page: number }, T>(
  load: Loader<Q, T>, initial: Q, filters: Filters<Q>, keyword = (text: string) => text.trim(),
) {
  // Remember the exact committed spelling across views, but only reload for a new keyword.
  const saved = filters.current ?? initial
  const [value, setValue] = useState(saved.q)
  const list = useData(load, { ...saved, q: keyword(saved.q) })
  const { query, refresh } = list
  useLayoutEffect(() => { filters.current = { ...query, q: value } }, [filters, query, value])

  function change(text: string) {
    setValue(text)
    const q = keyword(text)
    if (q !== query.q) refresh({ ...query, q, page: 1 })
  }
  function reset(message?: string) {
    setValue(initial.q)
    refresh(initial, message)
  }
  return { ...list, search: { value, change }, reset }
}

export function Search({ value, label, change }: { value: string; label: string; change(text: string): void }) {
  const composing = useRef(false)
  const [draft, setDraft] = useState<string>()
  return <label className="search">
    <Icon name="search" />
    <input type="search" aria-label={label} placeholder={label} value={draft ?? value} maxLength={128}
      autoComplete="off" onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={event => {
        composing.current = false
        setDraft(undefined)
        change(event.currentTarget.value)
      }}
      onChange={event => {
        if (composing.current) setDraft(event.currentTarget.value)
        else change(event.currentTarget.value)
      }} />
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

function Pager({ data, change, loading }: { data: Page; change(page: number): void; loading: boolean }) {
  const { page, limit, total } = data
  const count = Math.max(1, Math.ceil(total / limit))
  useEffect(() => {
    if (!loading && page > count) change(count)
  }, [loading, page, count, change])
  if (count === 1) return null
  function turn(button: HTMLButtonElement, next: number) {
    const toolbar = button.closest('section')?.querySelector('.toolbar')
    toolbar?.querySelector('h2')?.focus({ preventScroll: true })
    toolbar?.scrollIntoView({ block: 'start' })
    change(next)
  }
  return <footer className="pager">
    <span>第 {Math.min(page, count)} / {count} 页</span>
    <button aria-label="上一页" disabled={loading || page <= 1}
      onClick={event => turn(event.currentTarget, page - 1)}><Icon name="left" size={16} />上一页</button>
    <button aria-label="下一页" disabled={loading || page >= count}
      onClick={event => turn(event.currentTarget, page + 1)}>下一页<Icon name="right" size={16} /></button>
  </footer>
}

export function Copy({ value, label, showLabel }: { value: string; label: string; showLabel?: boolean }) {
  const [tip, setTip] = useState('')
  useEffect(() => {
    if (!tip) return
    const timer = window.setTimeout(() => setTip(''), 2500)
    return () => window.clearTimeout(timer)
  }, [tip])
  return <button className={showLabel ? 'copy' : 'copy icon-button'} type="button"
    aria-label={'复制' + label} title={'复制' + label}
    onClick={async () => {
      setTip('')
      try { await navigator.clipboard.writeText(value); setTip('已复制') }
      catch { setTip('请允许访问剪贴板后重试') }
    }}>
    <Icon name={tip === '已复制' ? 'check' : 'copy'} size={16} />
    {showLabel && '复制' + label}
    {tip && <span role="status">{tip}</span>}
  </button>
}
