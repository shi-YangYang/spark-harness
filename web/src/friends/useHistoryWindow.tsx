import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { Message } from '../../../src/shared/team.ts'

// Short conversations retain the browser's native full-document selection.
// For long logs leave room to scroll in either direction between commits.
const nativeLimit = 128
const overscan = 12
const estimatedHeight = 96
type Anchor = { id: number; top: number; height: number; scroll: number }
type Window = { id?: number; capacity: number }
type Span = { start: number; end: number }

export function useHistoryWindow(messages: Message[], index: Map<number, number>,
  scroller: RefObject<HTMLDivElement | null>, tabStop?: number, hit?: number) {
  const count = messages.length
  const virtual = count > nativeLimit
  const heights = useMemo(() => new WeakMap<Message, number>(), [])
  const [view, setView] = useState<Window>({ capacity: overscan })
  const [selected, setSelected] = useState<{ first: number; last: number }>()
  const anchor = useRef<Anchor | undefined>(undefined)
  const head = view.id && index.get(view.id)
  const start = head ?? Math.max(0, count - view.capacity)

  // Keep actual DOM selection endpoints and the text between them. A selection
  // may span more than a viewport when dragging or scrolling while copying.
  useLayoutEffect(() => {
    if (!virtual) return
    const node = scroller.current!
    function selection() {
      const value = window.getSelection()
      const range = value?.rangeCount && !value.isCollapsed && value.getRangeAt(0)
      const rows = range && range.intersectsNode(node)
        ? Array.from(node.querySelectorAll<HTMLElement>('[data-message-id]')).filter(row => range.intersectsNode(row)) : []
      if (!rows.length) return setSelected(undefined)
      const first = Number(rows[0].dataset.messageId)
      const last = Number(rows.at(-1)!.dataset.messageId)
      setSelected(old => old?.first === first && old.last === last ? old : { first, last })
    }
    document.addEventListener('selectionchange', selection)
    return () => document.removeEventListener('selectionchange', selection)
  }, [virtual, scroller])

  // Spacers have no effects or hidden message trees. Preserve the roving Tab
  // stop and both keyboard neighbours, even if the mouse scrolls far away.
  const spans = useMemo(() => {
    if (!virtual) return [{ start: 0, end: count }]
    const visible = [{ start: start - overscan, end: start + view.capacity + overscan }]
    const focus = tabStop && index.get(tabStop)
    const match = hit && index.get(hit)
    if (focus !== undefined) visible.push({ start: focus - 1, end: focus + 2 })
    // Measure the neighbourhood before centering a match. Otherwise a long
    // reply directly above it can push the mark offscreen on the next commit.
    if (match !== undefined) visible.push({ start: match - view.capacity, end: match + view.capacity + 1 })
    if (selected) {
      const first = index.get(selected.first)
      const last = index.get(selected.last)
      if (first !== undefined && last !== undefined) visible.push({ start: first, end: last + 1 })
    }
    const merged: Span[] = []
    for (const span of visible.sort((a, b) => a.start - b.start)) {
      const last = merged.at(-1)
      if (last && span.start <= last.end) last.end = Math.max(last.end, Math.min(count, span.end))
      else merged.push({ start: Math.max(0, span.start), end: Math.min(count, span.end) })
    }
    return merged
  }, [virtual, count, start, view.capacity, index, tabStop, hit, selected])

  function height(i: number) {
    return heights.get(messages[i]) ?? estimatedHeight
  }

  const gaps = useMemo(() => {
    let cursor = 0
    function skip(end: number) {
      const from = cursor
      let size = 0
      while (cursor < end) size += heights.get(messages[cursor++]) ?? estimatedHeight
      if (size) return <div key={'gap-' + from} aria-hidden="true" className="spark-history-gap"
        data-gap={from} data-end={end} style={{ height: size }} />
    }
    const gaps = spans.map(span => {
      const before = skip(span.start)
      cursor = span.end
      return before
    })
    gaps.push(skip(messages.length))
    return gaps
  }, [spans, messages, heights])

  function render(entry: (index: number) => ReactNode) {
    const children: ReactNode[] = []
    for (const [i, span] of spans.entries()) {
      children.push(gaps[i])
      for (let cursor = span.start; cursor < span.end; cursor++) children.push(entry(cursor))
    }
    children.push(gaps.at(-1))
    return children
  }

  function measure(node: HTMLElement) {
    if (!virtual && count < nativeLimit / 2) return
    for (const row of node.querySelectorAll<HTMLElement>('[data-message-id]')) {
      const i = index.get(Number(row.dataset.messageId))!
      const size = row.getBoundingClientRect().height
      if (size) heights.set(messages[i], size + parseFloat(getComputedStyle(row).marginTop))
    }
  }

  // A scrollbar drag can land inside an entirely unmounted range. Locate the
  // corresponding estimated row, then correct against that same id after mount.
  function locate(node: HTMLElement) {
    const top = node.getBoundingClientRect().top
    for (const row of node.querySelectorAll<HTMLElement>('[data-message-id],[data-gap]')) {
      const rect = row.getBoundingClientRect()
      if (rect.bottom <= top) continue
      let offset = rect.top - top
      if (row.dataset.gap === undefined) {
        return { id: Number(row.dataset.messageId), top: offset, height: rect.height, scroll: node.scrollTop }
      }
      const end = Number(row.dataset.end)
      for (let i = Number(row.dataset.gap); i < end; i++) {
        const size = height(i)
        if (offset + size > 0) return { id: messages[i].id, top: offset, height: size, scroll: node.scrollTop }
        offset += size
      }
    }
  }

  function remember(node: HTMLElement, pinned: boolean) {
    if (!node.clientHeight) return
    const point = !pinned && count >= nativeLimit / 2 ? locate(node) : undefined
    anchor.current = point
    const capacity = Math.max(overscan, Math.ceil(node.clientHeight / 32))
    const target = point && index.get(point.id)
    if (capacity !== view.capacity || (target === undefined ? view.id !== undefined :
      head === undefined || Math.abs(target - head) > overscan / 2)) {
      setView({ id: point?.id, capacity })
    }
  }

  function restore(node: HTMLElement) {
    const point = anchor.current
    if (!virtual || !point || Math.abs(node.scrollTop - point.scroll) > 1) return false
    const row = node.querySelector<HTMLElement>(`[data-message-id="${point.id}"]`)
    if (!row || !point.height) return false
    const rect = row.getBoundingClientRect()
    const offset = point.top < 0 ? point.top * rect.height / point.height : point.top
    node.scrollTop += rect.top - node.getBoundingClientRect().top - offset
    return true
  }

  return { render, measure, remember, restore, spans, reveal: (id: number) => setView({ ...view, id }) }
}
