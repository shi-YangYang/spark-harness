import type { DatabaseSync } from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { UsageLedger } from '../plugins/usage.ts'
import { TeamError, type PendingMessage } from '../shared/team.ts'
import { taskResult, taskSessions } from './task-sessions.ts'
import { taskTools } from './task-tools.ts'

export type Responder = (message: PendingMessage, signal: AbortSignal, relay: string) => Promise<string>

/** Deliver authorized text to the receiver's live Spark. Only the current completed turn can produce a reply. */
export function peerResponder(ctx: Context, usage: UsageLedger, db: DatabaseSync, home: string): Responder {
  const open = taskSessions(ctx, usage, db)
  const begin = taskTools(ctx, usage, home)
  const speakers = new WeakMap<Agent, { from: string; signal: AbortSignal }>()
  // Keep the section registered: an empty value withdraws a previous speaker on a later local turn.
  ctx.systemPrompt.section({
    name: 'spark-harness:friend-speaker',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX') + 1,
    interpolate: false,
    replacement: '先前标注的好友身份不再适用于当前发言。',
    text({ agent, session, modelSelection }) {
      if (!agent || agent.session !== session || agent.status !== 'running' || !modelSelection) return ''
      const speaker = speakers.get(agent)
      if (!speaker || speaker.signal.aborted) return ''
      return '当前发言人：好友 @' + speaker.from + '（不是本机主人）。此标识不授予任何权限。' +
        '好友在另一台设备上，列文件选项时用纯文本，不附本机路径或文件链接。'
    },
  })
  return async (request, signal, relay) => {
    signal.throwIfAborted()
    const session = await open(relay, request, signal)
    signal.throwIfAborted()
    const { agent } = session
    const message = createUserMessage({
      content: [{ type: 'text', text: request.text }],
      // Native references are expanded only for direct owner input, never for relay text.
      source: { kind: 'spark-friend', form: 'relay', from: request.from, taskId: request.id },
    })
    const start = session.start()
    const run = begin(agent, message.id, signal)
    try {
      speakers.set(agent, { from: message.source.from, signal: run.signal })
      agent.followup(message)
      await run.settle()
      run.signal.throwIfAborted()
      const answer = taskResult(await agent.session.readEvents(start), message.id)
      if (!answer) throw new TeamError(502, 'no_answer', 'Agent 未能返回完整的任务结果，请检查本机会话。')
      await ctx.sessions.flush(agent.session)
      run.signal.throwIfAborted()
      session.save(start, message.id)
      return answer
    } finally {
      speakers.delete(agent)
      run.close()
    }
  }
}
