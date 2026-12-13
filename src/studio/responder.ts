import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UsageLedger } from '../plugins/usage.ts'
import { TeamError, type PendingMessage } from '../shared/team.ts'

/** Deliver authorized messages to this recipient's running Harness, not another SDK/profile. */
export function peerResponder(ctx: Context, usage: UsageLedger) {
  return async ({ from, text }: PendingMessage, signal: AbortSignal) => {
    signal.throwIfAborted()
    // The ordinary native creation path resolves the owner's current default model and preset.
    // A separate conversation avoids implicitly including the owner's unrelated private history.
    const { sessionId } = await ctx.sessionController.create({})
    const agent = ctx.agents.get(sessionId)!
    usage.markPeerSession(sessionId)
    const stop = () => agent.cancel({ kind: 'user' })
    signal.addEventListener('abort', stop, { once: true })
    try {
      signal.throwIfAborted()
      agent.followup(createUserMessage({
        content: [{ type: 'text', text: '来自 @' + from + ' 的好友消息：\n' + text }], source: { kind: 'user' },
      }))
      await agent.whenIdle()
      signal.throwIfAborted()
      const history = await agent.session.readEvents()
      const ending = history.findLast(event => event.type === 'turn/end')
      const message = history.findLast(event => event.type === 'assistant/message')
      const answer = message?.data.message.content.filter(part => part.type === 'text').map(part => part.text).join('')
      if (ending?.data.reason.kind !== 'completed' || !answer?.trim()) {
        throw new TeamError(502, 'no_answer', '助手未能生成完整答复，请检查模型设置')
      }
      return answer
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }
}
