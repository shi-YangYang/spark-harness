import type { ComponentProps } from 'react'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { handleFormat, pattern } from './account-handle.ts'

export { handleFormat, accountHandle } from './account-handle.ts'

export function HandleInput(props: ComponentProps<typeof Input>) {
  // Validate the whole paste. A length cap could silently select a different account.
  return <Input {...props} data-modal-autofocus required pattern={pattern}
    autoCapitalize="none" autoCorrect="off" spellCheck={false} title={handleFormat}
    onInput={({ currentTarget }) => currentTarget.setCustomValidity(currentTarget.validity.patternMismatch ? handleFormat : '')} />
}

export function RelayAddress({ relay }: { relay: string }) {
  return <small className="spark-subtle spark-relay">团队中转 · <bdi dir="ltr">{relay}</bdi></small>
}
