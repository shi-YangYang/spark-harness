import { Component, type ComponentProps } from 'react'
import type { Friend } from '../../../src/shared/team.ts'
import { DirectoryRows } from './DirectoryControls.tsx'

type Props = ComponentProps<typeof DirectoryRows> & {
  matches: Friend[]; query: string; mode?: string; selected?: string
}
type Anchor = { row: Element; offset: number; focused: boolean }

// Keyed rows can be detached and reinserted during a reorder. Measure before
// React moves them, not in an effect after the browser has clamped scrollTop.
export class ContactRows extends Component<Props, unknown, Anchor> {
  getSnapshotBeforeUpdate(previous: Props) {
    const { rows, matches, query, mode, selected } = this.props
    const list = rows.current
    const latest = previous.matches[0]?.last?.id ?? 0
    if (query !== previous.query || mode !== previous.mode || selected !== previous.selected ||
        (matches[0]?.last?.id ?? 0) <= latest || !list?.scrollTop) return null

    const box = list.getBoundingClientRect()
    const active = list.ownerDocument.activeElement
    if (active?.parentElement === list && active.hasAttribute('data-contact')) {
      const rect = active.getBoundingClientRect()
      if (rect.bottom > box.top && rect.top < box.bottom) {
        return { row: active, offset: rect.top - box.top, focused: true }
      }
    }

    // Skip newly active contacts, including a batch received on reconnect.
    const promoted = new Set<string>()
    for (const friend of matches) {
      if (!friend.last || friend.last.id <= latest) break
      promoted.add(friend.friendshipId)
    }
    // Find the first visible row without walking the entire directory.
    const children = list.children
    let start = 0, end = children.length
    while (start < end) {
      const mid = Math.floor((start + end) / 2)
      if (children[mid].getBoundingClientRect().bottom <= box.top) start = mid + 1
      else end = mid
    }
    for (let i = start; i < children.length; i++) {
      const row = children[i]
      const rect = row.getBoundingClientRect()
      if (rect.top >= box.bottom) break
      const id = row.getAttribute('data-contact')
      if (id && !promoted.has(id)) return { row, offset: rect.top - box.top, focused: false }
    }
    return null
  }

  componentDidUpdate(_previous: Props, _state: unknown, anchor?: Anchor) {
    const list = this.props.rows.current
    if (!list || !anchor || anchor.row.parentElement !== list) return
    const rect = anchor.row.getBoundingClientRect()
    const offset = anchor.focused ? Math.max(0, Math.min(anchor.offset, list.clientHeight - rect.height)) : anchor.offset
    list.scrollTop += rect.top - list.getBoundingClientRect().top - offset
  }

  render() {
    const { search, rows, children } = this.props
    return <DirectoryRows search={search} rows={rows}>{children}</DirectoryRows>
  }
}
