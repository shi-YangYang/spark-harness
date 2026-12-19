import type { KeyboardEvent } from 'react'
import { isBehindModal } from '@deepseek-ai/dsh-client-ui-primitives/client'

// Only the focused panel can own Find. React also propagates key events
// from dialogs rendered through a portal, outside the actual panel.
export function isPanelFind(event: KeyboardEvent<HTMLElement>) {
  return !event.defaultPrevented && event.ctrlKey !== event.metaKey && !event.altKey && !event.shiftKey
    && event.key.toLowerCase() === 'f' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229
    && event.target instanceof Node && event.currentTarget.contains(event.target) && !isBehindModal(event.currentTarget)
}
