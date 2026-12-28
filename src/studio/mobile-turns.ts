import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import type { Scoped } from '@deepseek-ai/dsh-scope'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions/types'
import type { MobileAnswer, MobileCard } from '../shared/mobile-prompts.ts'
import type { DesktopMobileState } from '../shared/studio.ts'
import { MobileFailure } from './mobile-access.ts'

type Turn = { number: number; carrier: Scoped<Agent>; revision?: string }
type Question = {
  turn: Turn
  matches?: (answer: AskUserQuestionAnswer) => boolean
  call?: string
  signal?: AbortSignal
  revision?: string
}
const prefix = 'spark-mobile:'

/** The durable source is a restriction, not a grant. A restored input with
 * that source but no matching live receipt cannot obtain any tool permit. */
export function mobileTurns(ctx: Context, state: () => DesktopMobileState | undefined) {
  const queued = new WeakMap<Agent, { id: SessionRequestId; revision: string }>()
  const running = new WeakMap<Agent, Turn>()
  const questions = new WeakMap<Agent, Set<Question>>()

  function requestId(agent: Agent) {
    const mobile = state()
    if (mobile?.status !== 'online') throw new MobileFailure('unavailable')
    const id = prefix + randomUUID() as SessionRequestId
    queued.set(agent, { id, revision: mobile.revision })
    return id
  }

  ctx.on('agent/pre-step', function ({ agent, messages, turn }, next) {
    let current = running.get(agent)
    if (!current || current.number !== turn) {
      // Reuse the kernel's own Agent-scoped carrier (not a second SDK realm).
      current = { number: turn, carrier: this }
      running.set(agent, current)
    }
    for (const { source } of messages) {
      if (source.kind !== 'user' || !('rpcId' in source) || !source.rpcId.startsWith(prefix)) continue
      const receipt = queued.get(agent)
      current.revision = receipt?.id === source.rpcId ? receipt.revision : ''
      queued.delete(agent)
    }
    return next()
  }, { global: true, prepend: true })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') running.delete(agent)
  }, { global: true })

  function current(agent: Agent, turn: Turn) {
    const mobile = state()
    const { session } = agent
    const registry = ctx.workspaceRegistry
    return running.get(agent) === turn && agent.status === 'running' && ctx.agents.get(agent.id) === agent &&
      mobile?.status === 'online' && (turn.revision === undefined || turn.revision === mobile.revision) &&
      ctx.agents.turnBoundaryOf(session).lastTurn === turn.number &&
      !ctx.workingDirectory.host(session) && ctx.workingDirectory.get(session) === session.header.cwd &&
      !registry.archivedSessionIds.includes(agent.id) &&
      registry.list().some(w => registry.environments.mainDirectory(w.defaultEnvironmentId) === session.header.cwd &&
        w.getSessionHeaders().some(h => h.id === agent.id && h.createdAt === session.header.createdAt))
  }

  // The native blocking ask does not populate wait.callId. Authenticate
  // its origin on the dispatch chain, never just by matching visible text.
  const asking = new AsyncLocalStorage<{ agent: Agent; call: string }>()
  ctx.on('tools/execute', (exec, next) => {
    if (exec.name !== 'ask_user_question' || !exec.agent || exec.parent || exec.host) return next()
    return asking.run({ agent: exec.agent, call: exec.callId }, next)
  }, { global: true })

  // A desktop-started turn stays unrestricted when the desktop answers.
  // Adopt it only when the original live native question actually returns
  // the mobile submission, before the answer can drive any further tools.
  ctx.on('user-questions/request', async (request, next) => {
    const { agent, signal, wait } = request
    const turn = agent && running.get(agent)
    const origin = asking.getStore()
    if (!turn || !agent || origin?.agent !== agent || (wait && wait.callId !== origin.call) ||
        request.questions.some(q => q.intent)) return next()
    const open = questions.get(agent) ?? new Set<Question>()
    questions.set(agent, open)
    const row: Question = { turn, call: wait?.callId, signal }
    open.add(row)
    try {
      const answer = await next()
      if (row.matches?.(answer) && !signal?.aborted) turn.revision ??= row.revision
      return answer
    } finally { open.delete(row) }
  }, { global: true, prepend: true })

  function question(session: SessionId, call: string | undefined, card: Extract<MobileCard, { kind: 'question' }>) {
    const agent = ctx.agents.get(session)
    if (!agent || card.continued) return
    const rows = Array.from(questions.get(agent) ?? []).filter(q => q.call === call)
    if (rows.length !== 1) return
    const [row] = rows
    if (row.signal?.aborted || !current(agent, row.turn)) return
    return (answer: MobileAnswer, revision: string) => {
      if (answer.kind !== 'question' || row.turn.revision !== undefined) return
      row.revision = revision
      row.matches = result => result.answers.length === answer.answers.length && result.answers.every((actual, i) => {
        const expected = answer.answers[i]
        return actual.custom === expected.custom && actual.selected.length === expected.selected.length &&
          expected.selected.every((index, j) => actual.selected[j] === card.questions[i].options[index].label)
      })
      return () => { row.matches = undefined }
    }
  }

  return { requestId, current, question, turn: (agent: Agent) => running.get(agent) }
}
export type MobileTurns = ReturnType<typeof mobileTurns>
