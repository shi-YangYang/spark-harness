import type { ComponentType } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client'

const explainedErrors = new Set([
  'SPARK_OFFICIAL_LOGIN_REQUIRED', 'SPARK_OFFICIAL_MISSING', 'SPARK_OFFICIAL_BALANCE',
  'SPARK_OFFICIAL_LIMITED', 'SPARK_OFFICIAL_UNAVAILABLE', 'SPARK_GO_MISSING',
])

export function registerModelErrors(ctx: Pick<Context, 'slots'>) {
  const name = 'conversation.chat.node'
  const key = 'turn-error'
  ctx.slots.inject(name, function* () {
    const native = ctx.slots.entriesOfSlot(name).find(entry => entry.options.key === key)
    if (native?.module !== '@deepseek-ai/dsh-client-ui-chat' || native.locale !== 'chat') return
    const TurnError = native.component as ComponentType<ChatNodeViewProps<'turn-error'>>
    yield ctx.slots.register({ name, key, locale: native.locale, priority: -1 }, props => {
      // Only the rendered row omits the internal code. Keep the conversation node intact.
      const { node } = props
      const { code, ...data } = node.data
      if (!code || !explainedErrors.has(code)) return <TurnError {...props} />
      return <TurnError {...props} node={{ ...node, data }} />
    })
  })
}
