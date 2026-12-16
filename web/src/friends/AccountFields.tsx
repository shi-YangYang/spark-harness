import type { ComponentProps } from 'react'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/client'

export const handleFormat = '账号限 3–32 位英文字母、数字、_ 或 -，开头可加一个 @。'
const pattern = '\\s*@?[a-zA-Z0-9_\\-]{3,32}\\s*'
const fullHandle = new RegExp('^' + pattern + '$')

export function HandleInput(props: ComponentProps<typeof Input>) {
  // Validate the whole paste. A length cap could silently select a different account.
  return <Input {...props} data-modal-autofocus required pattern={pattern}
    autoCapitalize="none" autoCorrect="off" spellCheck={false} title={handleFormat}
    onInput={({ currentTarget }) => currentTarget.setCustomValidity(currentTarget.validity.patternMismatch ? handleFormat : '')} />
}

export function accountHandle(input: string) {
  return fullHandle.test(input) ? input.trim().replace(/^@/, '').toLowerCase() : ''
}

export function RelayAddress({ relay }: { relay: string }) {
  return <small className="spark-subtle spark-relay">团队中转 · <bdi dir="ltr">{relay}</bdi></small>
}
