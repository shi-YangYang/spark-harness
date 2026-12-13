import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UsageLedger } from '../plugins/usage.ts'
import { TeamError, type PendingMessage } from '../shared/team.ts'
import { friendPresetId } from './friend-conversations.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'spark-friend': { kind: 'spark-friend'; form: 'relay' }
  }
}

export type Responder = (message: PendingMessage, signal: AbortSignal) => Promise<string>

/** Deliver authorized messages to this recipient's running Harness, not another SDK/profile. */
export function peerResponder(ctx: Context, usage: UsageLedger): Responder {
  return async ({ from, text }, signal) => {
    signal.throwIfAborted()
    // Keep the recipient's native model and preferences, never their private conversation or tools.
    const { sessionId } = await ctx.sessionController.create({ agentPreset: friendPresetId })
    const agent = ctx.agents.get(sessionId)!
    usage.markPeerSession(sessionId)
    agent.ctx.tools.restrict({ allow: [] })
    const stop = () => agent.cancel({ kind: 'user' })
    signal.addEventListener('abort', stop, { once: true })
    try {
      signal.throwIfAborted()
      agent.followup(createUserMessage({
        content: [{ type: 'text', text: '来自好友 @' + from + ' 的任务：\n' + text }],
        // Native session references are resolved only for direct owner input, never for relay text.
        source: { kind: 'spark-friend', form: 'relay' },
      }))
      await agent.whenIdle()
      signal.throwIfAborted()
      const history = await agent.session.readEvents()
      const ending = history.findLast(event => event.type === 'turn/end')
      const message = history.findLast(event => event.type === 'assistant/message')
      const answer = message?.data.message.content.filter(part => part.type === 'text').map(part => part.text).join('')
      if (ending?.data.reason.kind !== 'completed' || !answer?.trim()) {
        throw new TeamError(502, 'no_answer', 'Agent 未能返回完整的任务结果，请检查模型设置')
      }
      return answer
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }
}
