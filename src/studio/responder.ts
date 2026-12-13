import type { DatabaseSync } from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UsageLedger } from '../plugins/usage.ts'
import { TeamError, type PendingMessage } from '../shared/team.ts'
import { taskResult, taskSessions } from './task-sessions.ts'
import { taskTools } from './task-tools.ts'

export type Responder = (message: PendingMessage, signal: AbortSignal, relay: string) => Promise<string>

/** Deliver authorized text to the receiver's live Spark. Only the current completed turn can produce a reply. */
export function peerResponder(ctx: Context, usage: UsageLedger, db: DatabaseSync, home: string): Responder {
  const open = taskSessions(ctx, usage, db)
  const begin = taskTools(ctx, usage, home)
  return async (request, signal, relay) => {
    signal.throwIfAborted()
    const session = await open(relay, request, signal)
    signal.throwIfAborted()
    const { agent } = session
    const message = createUserMessage({
      content: [{ type: 'text', text: '来自好友 @' + request.from + ' 的任务：\n' + request.text }],
      // Native references are expanded only for direct owner input, never for relay text.
      source: { kind: 'spark-friend', form: 'relay', from: request.from, taskId: request.id },
    })
    const start = session.start()
    const run = begin(agent, message.id, signal)
    try {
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
      run.close()
    }
  }
}
