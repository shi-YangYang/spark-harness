import type { KeyboardEvent } from 'react'

export const handleFormat = '账号限 3–32 位英文字母、数字、_ 或 -，开头可加一个 @。'
export const pattern = '\\s*@?[a-zA-Z0-9_\\-]{3,32}\\s*'
const fullHandle = new RegExp('^' + pattern + '$')

export function accountHandle(input: string) {
  return fullHandle.test(input) ? input.trim().replace(/^@/, '').toLowerCase() : ''
}

// Move past a valid account without triggering a native “required” warning.
// Leave malformed accounts and normal submissions to the browser.
export function advanceToPassword(event: KeyboardEvent<HTMLInputElement>, password: HTMLInputElement | null) {
  if (event.key !== 'Enter' || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
    || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
    || !event.currentTarget.validity.valid || !password || password.value) return
  event.preventDefault()
  password.focus()
}
