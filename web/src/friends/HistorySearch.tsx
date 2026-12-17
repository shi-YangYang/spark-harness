import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconCloseOutlineRegular, Input,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Message } from '../../../src/shared/team.ts'

export type HistoryHit = { id: number; start: number; end: number }

// Keep offsets in the original string, even when case conversion would change
// its length. A long answer with thousands of matches still needs only one mark.
function find(messages: Message[], query: string, repliesOnly: boolean) {
  const rows: { id: number; before: number; offsets: number[] }[] = []
  let count = 0
  if (query.trim() && query.length <= 16384) {
    const literal = new RegExp(query.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'), 'giu')
    for (const { id, text, kind } of messages) {
      if (repliesOnly && kind !== 'reply') continue
      const offsets = Array.from(text.matchAll(literal), match => match.index)
      if (offsets.length) rows.push({ id, before: count, offsets })
      count += offsets.length
    }
  }
  return { rows, count }
}

export function HistorySearch({ messages, hit, onSelect, onMore, busy, onClose }: {
  messages: Message[]; hit?: HistoryHit; onSelect: (hit?: HistoryHit) => void
  onMore?: () => void; busy: boolean; onClose: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const [query, setQuery] = useState('')
  const [repliesOnly, setRepliesOnly] = useState(false)
  const { rows, count } = useMemo(() => find(messages, query, repliesOnly), [messages, query, repliesOnly])
  const row = hit && rows.find(item => item.id === hit.id)
  const offset = row && hit ? row.offsets.indexOf(hit.start) : -1
  const current = row && offset >= 0 ? row.before + offset + 1 : 0
  function select(number: number) {
    const target = rows.findLast(item => item.before < number)
    if (!target) return onSelect(undefined)
    const start = target.offsets[number - target.before - 1]
    onSelect({ id: target.id, start, end: start + query.length })
  }
  function move(back: boolean) {
    if (count) select(back ? current > 1 ? current - 1 : count : current < count ? current + 1 : 1)
  }
  function edit(value: string) {
    if (value === query) return
    onSelect(undefined)
    setQuery(value)
  }

  // Preserve the exact occurrence on a scope change or prepend. Only fall
  // back to the latest match then or on a new query, never on arrival.
  useLayoutEffect(() => {
    if (!current) select(count)
  }, [query, repliesOnly, messages[0]?.id])

  return <div className="spark-row spark-history-search" role="search" aria-label="聊天记录">
    <Input ref={input} autoFocus className="spark-grow" placeholder="搜索聊天记录" aria-label="搜索聊天记录"
      aria-description="只搜索已加载的消息。回车找下一个，Shift + 回车找上一个，Esc 退出。"
      autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
      onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={event => { composing.current = false; edit(event.currentTarget.value) }}
      onChange={event => { if (!composing.current) edit(event.currentTarget.value) }}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.altKey || event.ctrlKey || event.metaKey || composing.current
          || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        event.preventDefault()
        move(event.shiftKey)
      }} />
    <span className="spark-subtle" role="status">
      {query.trim() && (current ? current + ' / ' + count : count ? count + ' 处' : '无匹配')}
    </span>
    <Button size="sm" disabled={!count} aria-label="上一个匹配" title="上一个匹配 (Shift + Enter)" onClick={() => move(true)}>
      <IconChevronUpOutlineRegular size={16} />
    </Button>
    <Button size="sm" disabled={!count} aria-label="下一个匹配" title="下一个匹配 (Enter)" onClick={() => move(false)}>
      <IconChevronDownOutlineRegular size={16} />
    </Button>
    <span className="spark-row spark-subtle spark-search-scope">
      <Button size="sm" aria-pressed={repliesOnly} title="仅查找双方 Agent 的答复" onClick={() => {
        setRepliesOnly(!repliesOnly)
        input.current?.focus({ preventScroll: true })
      }}>仅搜答复</Button>
      已加载 {messages.length} 条
      {onMore && <Button size="sm" disabled={busy} title="再加载一页更早的消息并继续查找" onClick={() => {
        input.current?.focus({ preventScroll: true })
        onMore()
      }}>查找更早</Button>}
    </span>
    <Button size="sm" aria-label="关闭搜索" title="关闭搜索 (Esc)" onClick={onClose}>
      <IconCloseOutlineRegular size={16} />
    </Button>
  </div>
}
