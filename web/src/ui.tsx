import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, CircleAlert, Copy, LoaderCircle, X } from 'lucide-react'
import { clsx } from 'clsx'
import { Button } from './beui/controls.tsx'
import { describe } from './api.ts'
import type { User } from '../../src/shared/team.ts'

export { Button, Input } from './beui/controls.tsx'

type Notice = { text: string; error: boolean }
type Feedback = { message: (text: string, error?: boolean) => void; refresh: () => Promise<void> }
const FeedbackContext = createContext<Feedback | null>(null)
export const useFeedback = () => useContext(FeedbackContext)!

function Message({ text, error }: Notice) {
  const host = Array.from(document.querySelectorAll('dialog[open]')).at(-1) ?? document.body
  return createPortal(<div className={clsx('notice', error && 'notice-error')} role={error ? 'alert' : 'status'}>
    {error ? <CircleAlert /> : <Check />}{text}
  </div>, host)
}

export function FeedbackProvider({ children, refresh }: { children: ReactNode; refresh: Feedback['refresh'] }) {
  const [notice, setNotice] = useState<Notice>()
  const message = useCallback((text: string, error = false) => setNotice({ text, error }), [])
  useEffect(() => {
    if (!notice) return
    const handle = setTimeout(() => setNotice(undefined), notice.error ? 4800 : 2800)
    return () => clearTimeout(handle)
  }, [notice])
  return <FeedbackContext.Provider value={{ message, refresh }}>
    {children}{notice && <Message {...notice} />}
  </FeedbackContext.Provider>
}

/** Keep repeat taps from duplicating mutations. Do not retry ambiguous sends automatically. */
export function useAction() {
  const { message, refresh } = useFeedback()
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  async function perform(job: () => Promise<unknown>, success?: string) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      await job()
      if (success) message(success)
    } catch (error) {
      message(describe(error), true)
    } finally {
      await refresh()
      lock.current = false
      setBusy(false)
    }
  }
  return { busy, perform }
}

export function Spinner() {
  return <LoaderCircle className="spin" aria-label="加载中" />
}

export function Avatar({ user, large = false }: { user: User; large?: boolean }) {
  const tint = [...user.handle].reduce((sum, c) => sum * 31 + c.charCodeAt(0), 0) >>> 0
  return <span className={clsx('avatar', large && 'avatar-lg', 'tint-' + (tint % 5))}
    aria-hidden="true">{[...user.displayName][0].toUpperCase()}</span>
}

export function CopyButton({ text }: { text: string }) {
  const { message } = useFeedback()
  return <Button size="icon" title="复制" aria-label="复制" variant="ghost" onClick={async () => {
    try { await navigator.clipboard.writeText(text); message('已复制') }
    catch { message('无法复制，请手动选择文字', true) }
  }}><Copy /></Button>
}

export function Modal({ title, children, onClose, drawer = false }: {
  title: string; children: ReactNode; onClose: () => void; drawer?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} className={drawer ? 'drawer' : 'modal'} aria-labelledby={id}
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="modal-inner">
      <div className={drawer ? 'visually-hidden' : 'modal-heading'}>
        <h2 id={id}>{title}</h2>
        {!drawer && <Button size="icon" variant="ghost" aria-label="关闭" onClick={onClose}><X /></Button>}
      </div>
      {children}
    </div>
  </dialog>
}

export function Switch({ label, description, checked, onChange, disabled }: {
  label: string; description?: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean
}) {
  return <button type="button" className="toggle-row" role="switch" aria-checked={checked} aria-label={label}
    disabled={disabled} onClick={() => onChange(!checked)}>
    <span>{label}{description && <small>{description}</small>}</span>
    <span className="toggle" />
  </button>
}

const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const day = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })
export function stamp(ms: number, full = false) {
  const sameDay = new Date(ms).toDateString() === new Date().toDateString()
  return sameDay ? time.format(ms) : day.format(ms) + (full ? ' ' + time.format(ms) : '')
}
