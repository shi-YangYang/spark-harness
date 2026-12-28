import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { IconChevronDownOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'

const manual = { id: '', label: '手动输入模型 ID' }

export function ModelChoices({ ids, value, autoFocus, disabled, onChange }: {
  ids: string[]
  value: string
  autoFocus: boolean
  disabled: boolean
  onChange: (id: string) => void
}) {
  const label = useRef<HTMLLabelElement>(null)
  const valueId = useId()
  const [search, setSearch] = useState<string>()
  const close = useCallback(() => setSearch(undefined), [])
  const open = search !== undefined && !disabled
  const query = search?.trim().toLowerCase()
  const original = value && !ids.includes(value)
  const choices = original ? [value, ...ids] : ids
  const name = (id: string) => original && value === id ? id + '（原选择）' : id

  // Focus on editor entry only. Replacing a fetched list must not steal focus from the key field.
  useLayoutEffect(() => { if (autoFocus) label.current?.control?.focus() }, [autoFocus])
  useEffect(close, [ids, disabled, close])

  return <label ref={label}>模型
    {ids.length <= 10 ? <select value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}>
      {choices.map(id => <option key={id} value={id}>{name(id)}</option>)}
      <option value="">{manual.label}</option>
    </select> : <Menu className="spark-api-choices" listClassName="spark-api-choice-list" portal
      open={open} onClose={close} selectedId={value}
      search={{ label: '搜索模型', clearLabel: '清空搜索', emptyMessage: '未找到匹配的模型',
        value: search ?? '', onChange: setSearch }}
      items={open ? choices.filter(id => !query || id.toLowerCase().includes(query)).map(id => ({
        id, label: <span className="spark-api-model-name">{name(id)}</span>,
      })) : []}
      footer={[manual]} onSelect={id => { close(); if (id !== value) onChange(id) }}
      anchor={<button type="button" value={value} disabled={disabled} aria-label="模型" aria-describedby={valueId}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setSearch(open ? undefined : '')}>
        <span id={valueId} title={value || undefined}>{name(value) || manual.label}</span>
        <IconChevronDownOutlineRegular size={14} aria-hidden="true" />
      </button>} />}
  </label>
}
