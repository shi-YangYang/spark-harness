import type { ReactNode, RefObject } from 'react'
import { Button, IconCloseOutlineRegular, IconSearchOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'

type Controls = { search: RefObject<HTMLInputElement | null>; rows: RefObject<HTMLDivElement | null> }

export function DirectorySearch({ search, rows, label, placeholder = label, maxLength, query, onQuery, onEnter }: Controls & {
  label: string; placeholder?: string; maxLength?: number; query: string; onQuery: (query: string) => void
  onEnter?: () => void
}) {
  function clear() {
    onQuery('')
    search.current?.focus()
  }
  return <div className="spark-grow spark-contact-search">
    <Input ref={search} icon={<IconSearchOutlineRegular size={16} />} aria-label={label} aria-keyshortcuts="Control+F Meta+F"
      autoCapitalize="none" autoCorrect="off" autoComplete="off" placeholder={placeholder} maxLength={maxLength}
      value={query} onChange={event => onQuery(event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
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
    {query && <Button aria-label="清空搜索" title="清空搜索" onClick={clear}><IconCloseOutlineRegular size={16} /></Button>}
  </div>
}

export function DirectoryRows({ search, rows, children }: Controls & { children: ReactNode }) {
  return <div ref={rows} className="spark-stack spark-scroll spark-contact-list" onKeyDown={event => {
    const button = event.target
    if (!(button instanceof HTMLButtonElement) || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
    const next = buttons[buttons.indexOf(button) + (event.key === 'ArrowDown' ? 1 : -1)]
    if (next) next.focus()
    else if (event.key === 'ArrowUp') search.current?.focus()
  }}>{children}</div>
}
