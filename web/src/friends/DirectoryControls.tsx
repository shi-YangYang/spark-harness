import { useRef, useState, type ChangeEvent, type CompositionEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Button, IconCloseOutlineRegular, IconSearchOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'

type Controls = { search: RefObject<HTMLInputElement | null>; rows: RefObject<HTMLDivElement | null> }
type Search = Controls & { query: string; onQuery: (query: string) => void }

// Keep pre-edit text inside the input, not in the list's filter or the team query.
function useSearchInput(query: string, onQuery: Search['onQuery']) {
  const composing = useRef(false)
  const [draft, setDraft] = useState<string>()
  function commit(text: string) {
    composing.current = false
    setDraft(undefined)
    if (text !== query) onQuery(text)
  }
  function isComposing(event: KeyboardEvent<HTMLInputElement>) {
    return composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
  }
  const input = {
    icon: <IconSearchOutlineRegular size={16} />, autoCapitalize: 'none', autoCorrect: 'off', autoComplete: 'off',
    value: draft ?? query,
    onCompositionStart() { composing.current = true },
    onCompositionEnd(event: CompositionEvent<HTMLInputElement>) { commit(event.currentTarget.value) },
    onChange(event: ChangeEvent<HTMLInputElement>) {
      if (composing.current) setDraft(event.currentTarget.value)
      else onQuery(event.currentTarget.value)
    },
  }
  return { input, commit, isComposing }
}

export function PickerSearch({ search, rows, query, onQuery }: Search) {
  const { input, isComposing } = useSearchInput(query, onQuery)
  return <Input {...input} ref={search} data-modal-autofocus aria-label="搜索好友" placeholder="昵称或账号"
    onKeyDown={event => {
      if (isComposing(event) || event.key !== 'ArrowDown') return
      event.preventDefault()
      rows.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus()
    }} />
}

export function DirectorySearch({ search, rows, label, placeholder = label, maxLength, query, onQuery, onEnter }: Search & {
  label: string; placeholder?: string; maxLength?: number; onEnter?: () => void
}) {
  const { input, commit, isComposing } = useSearchInput(query, onQuery)
  function clear() {
    commit('')
    search.current?.focus()
  }
  return <div className="spark-grow spark-contact-search">
    <Input {...input} ref={search} aria-label={label} aria-keyshortcuts="Control+F Meta+F"
      placeholder={placeholder} maxLength={maxLength} onKeyDown={event => {
        if (isComposing(event)) return
        if (event.key === 'Escape' && query) {
          event.preventDefault()
          clear()
        } else if (event.key === 'Enter' && onEnter && !event.repeat
          && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          event.preventDefault()
          event.stopPropagation()
          onEnter()
        } else if (event.key === 'ArrowDown') {
          event.preventDefault()
          rows.current?.querySelector('button')?.focus()
        }
      }} />
    {input.value && <Button aria-label="清空搜索" title="清空搜索" onClick={clear}><IconCloseOutlineRegular size={16} /></Button>}
  </div>
}

export function DirectoryRows({ search, rows, children, picker }: Controls & {
  children: ReactNode; picker?: 'short' | 'long'
}) {
  const className = picker ? 'spark-stack spark-directory spark-scroll' : 'spark-stack spark-scroll spark-contact-list'
  return <div ref={rows} className={className} data-long={picker === 'long' || undefined} onKeyDown={event => {
    const button = event.target
    if (!(button instanceof HTMLButtonElement) || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(picker ? 'button:enabled' : 'button'))
    const next = buttons[buttons.indexOf(button) + (event.key === 'ArrowDown' ? 1 : -1)]
    if (next) next.focus()
    else if (event.key === 'ArrowUp') search.current?.focus()
  }}>{children}</div>
}
