import { Component, type ComponentProps } from 'react'
import { isBehindModal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Friend } from '../../../src/shared/team.ts'
import { DirectoryRows } from './DirectoryControls.tsx'

type Props = ComponentProps<typeof DirectoryRows> & {
  matches: Friend[]; term: string; mode?: string; selected?: string
}
type Anchor = { row: Element; offset: number; focused: boolean; choice?: { id: string; offset: number } }
type Snapshot = 'reset' | { anchor?: Anchor; focusedChoice?: Element }

// Keyed rows can be detached and reinserted during a reorder. Measure before
// React moves them, not in an effect after the browser has clamped scrollTop.
export class ContactRows extends Component<Props, unknown, Snapshot> {
  getSnapshotBeforeUpdate(previous: Props): Snapshot | null {
    const { rows, matches, term, mode, selected, picker } = this.props
    if (term !== previous.term || mode !== previous.mode) return 'reset'
    const list = rows.current
    if (!list || selected !== previous.selected) return null
    const latest = previous.matches[0]?.last?.id ?? 0
    const activity = (matches[0]?.last?.id ?? 0) > latest
    if (!activity && !picker) return null

    // A locked choice can hold both an open-chat and a request button.
    const attribute = picker ? 'data-choice' : 'data-contact'
    const active = list.ownerDocument.activeElement
    const activeRow = active?.closest<HTMLElement>('[' + attribute + ']')
    const focused = active && activeRow?.parentElement === list ? active : undefined
    const focusedChoice = picker ? focused : undefined
    if (!activity) return focusedChoice ? { focusedChoice } : null
    const atTop = !list.scrollTop
    if (atTop && !focusedChoice) return null
    const box = list.getBoundingClientRect()
    if (focused) {
      const rect = focused.getBoundingClientRect()
      if (rect.bottom > box.top && rect.top < box.bottom) {
        // At the top, show new activity unless it would hide the keyboard target.
        const offset = atTop ? list.clientHeight : rect.top - box.top
        const choice = picker && activeRow?.dataset.choice ? {
          id: activeRow.dataset.choice,
          offset: atTop || activeRow === focused ? offset : activeRow.getBoundingClientRect().top - box.top,
        } : undefined
        return { focusedChoice, anchor: { row: focused, offset, focused: true, choice } }
      }
    }
    if (atTop) return { focusedChoice }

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
      const id = row.getAttribute(attribute)
      if (id && !promoted.has(id)) return { focusedChoice, anchor: { row, offset: rect.top - box.top, focused: false } }
    }
    return { focusedChoice }
  }

  componentDidUpdate(_previous: Props, _state: unknown, snapshot?: Snapshot) {
    const list = this.props.rows.current
    if (!list || !snapshot) return
    if (snapshot === 'reset') {
      list.scrollTop = 0
      return
    }
    const { focusedChoice, anchor } = snapshot
    // Never transfer Enter to another action when a grant replaces the button.
    const search = this.props.search.current
    if (focusedChoice && !list.contains(focusedChoice) && list.ownerDocument.activeElement === list.ownerDocument.body &&
        search && !isBehindModal(search)) search.focus({ preventScroll: true })
    if (!anchor) return
    let { row, offset } = anchor
    if (!list.contains(row)) {
      // A grant can remount the choice in the same update that reorders it.
      // Recover only the row's position, never the old action or its focus.
      if (!anchor.choice) return
      const replacement = list.querySelector(':scope > [data-choice="' + CSS.escape(anchor.choice.id) + '"]')
      if (!replacement) return
      row = replacement
      offset = anchor.choice.offset
    }
    const rect = row.getBoundingClientRect()
    const box = list.getBoundingClientRect()
    const top = list.scrollTop + rect.top - box.top
    let target = top - offset
    if (anchor.focused) {
      // Round both scroll limits inward so a fractional edge cannot clip the button.
      const min = Math.ceil(list.scrollTop + rect.bottom - box.bottom)
      target = Math.min(Math.floor(top), Math.max(min, target))
    }
    list.scrollTop = target
  }

  render() {
    const { search, rows, children, picker } = this.props
    return <DirectoryRows search={search} rows={rows} picker={picker}>{children}</DirectoryRows>
  }
}
