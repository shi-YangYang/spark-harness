import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-user-questions'

type Approval = { id: string; question: string; detail: string; approve: string; reject: string }

/** Only the named action grants consent. No UI, a skip, or a free-text response does not. */
export async function approve(ctx: Context, agent: Agent, signal: AbortSignal, options: Approval) {
  const { id, question, detail, approve, reject } = options
  const result = await ctx.userQuestions.ask({
    questions: [{
      id, question, detail,
      options: [{ label: approve }, { label: reject }], intent: { kind: 'approval', approve, reject },
    }],
    agent, signal,
  }).catch(() => undefined)
  signal.throwIfAborted()
  const answer = result?.answers[0]
  return result?.answers.length === 1 && answer?.id === id && !answer.custom &&
    answer.selected.length === 1 && answer.selected[0] === approve
}
