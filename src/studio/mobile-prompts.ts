import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { MobileAnswer, MobileCard, MobileTicket } from '../shared/mobile-prompts.ts'
import type { MobileAction, MobilePrompt } from '../shared/mobile.ts'
import type { DesktopMobileState, StudioApi } from '../shared/studio.ts'
import { MobileFailure, reference } from './mobile-access.ts'
import { approvalDetails, safeQuestion } from './mobile-approval.ts'
import type { mobileFiles } from './mobile-files.ts'
import { mobileTurns } from './mobile-turns.ts'

type Action = Extract<MobileAction, { action: 'pending' | 'respond' }>
type Job = {
  ticket: MobileTicket
  input: Action
  channel: string
  check: () => void
  resolve: (result?: MobilePrompt) => void
  reject: (error: unknown) => void
  claimed: boolean
  offered?: number
  withdraw?: () => void
}

function accepts(card: MobileCard, answer: MobileAnswer) {
  if (card.kind === 'approval') return answer.kind === 'approval'
  if (card.kind !== 'question') return false
  if (answer.kind === 'cancel') return card.cancellable
  if (answer.kind !== 'question' || answer.answers.length !== card.questions.length) return false
  return answer.answers.every(({ selected, custom }, index) => {
    const { multi, options } = card.questions[index]
    const count = selected.length + Number(!!custom)
    return count > 0 && (multi || count === 1) &&
      new Set(selected).size === selected.length && selected.every(i => i < options.length)
  })
}

/** A one-use local request to inspect the desktop's current composer. The
 * ticket carries no answer, question, tool data or phone credentials. A new
 * inspection at submit time is required before releasing any response. */
export function mobilePrompts(ctx: Context, files: ReturnType<typeof mobileFiles>,
  state: () => DesktopMobileState | undefined, notify: () => void) {
  const turns = mobileTurns(ctx, state)
  const details = approvalDetails(ctx, files, turns)
  const jobs = new Map<string, Job>()

  function tickets() {
    const active = Array.from(jobs.values()).filter(job => !job.claimed).map(job => job.ticket)
    return active.length ? active : undefined
  }

  async function request(sessionId: SessionId, input: Action, channel: string, signal: AbortSignal, valid: () => void) {
    const mobile = state()
    if (!mobile || mobile.status !== 'online' || !mobile.connections) throw new MobileFailure('unavailable')
    if (Array.from(jobs.values()).some(job => job.ticket.sessionId === sessionId)) throw new MobileFailure('busy')
    const { revision } = mobile
    const ticket = randomUUID()
    const { promise, resolve, reject } = Promise.withResolvers<MobilePrompt | undefined>()
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)])
    const check = () => {
      valid()
      const current = state()
      if (current?.revision !== revision || !current.connections || current.status !== 'online' ||
          deadline.aborted || !jobs.has(ticket)) throw new MobileFailure('unavailable')
    }
    const stop = () => reject(new MobileFailure('unavailable'))
    jobs.set(ticket, { ticket: { ticket, revision, sessionId }, channel, input, check, resolve, reject, claimed: false })
    deadline.addEventListener('abort', stop, { once: true })
    try {
      check()
      notify()
      return await promise
    } finally {
      deadline.removeEventListener('abort', stop)
      jobs.delete(ticket)
      notify()
    }
  }

  async function present({ ticket, seat, card }: StudioApi['presentMobileCard'][0]): Promise<StudioApi['presentMobileCard'][1]> {
    const job = jobs.get(ticket)
    if (!job || job.claimed) return {}
    job.claimed = true
    try {
      job.check()
      let prompt: MobilePrompt | undefined
      let answerQuestion: ReturnType<typeof turns.question>
      if (card) {
        const sessionId = job.ticket.sessionId as SessionId
        let value: MobileCard = { kind: 'desktop' }
        if (card.kind === 'approval') value = details(sessionId, card.callId, card.tool)
        if (card.kind === 'question' && safeQuestion(card)) {
          const { callId, ...question } = card
          answerQuestion = turns.question(sessionId, callId, question)
          if (answerQuestion) value = question
        }
        job.check()
        const content = JSON.stringify(value)
        prompt = { id: reference('prompt', job.channel, sessionId, seat, content), card: value }
        if (job.input.action === 'pending' && job.input.draftKeys && value.kind === 'question' && !value.continued) {
          // The native seat changes even for an identical follow-up. Only the channel-bound id can submit.
          prompt.draftKey = reference('question-draft', job.input.workspaceId, sessionId, seat, content)
        }
      }
      if (job.input.action === 'pending') {
        job.resolve(prompt)
        return {}
      }
      if (!prompt || prompt.id !== job.input.promptId) throw new MobileFailure('not_found')
      if (prompt.card.kind === 'desktop') throw new MobileFailure('denied')
      if (!accepts(prompt.card, job.input.answer)) throw new MobileFailure('invalid_input')
      // An immediate, local handoff only; a suspended renderer must not
      // submit a stale answer after resuming or retry an ambiguous write.
      job.withdraw = answerQuestion?.(job.input.answer, job.ticket.revision)
      job.offered = Date.now() + 1000
      return { answer: job.input.answer, expiresAt: job.offered }
    } catch (error) {
      job.reject(error)
      return {}
    }
  }

  function finish({ ticket, accepted }: StudioApi['finishMobileCard'][0]) {
    const job = jobs.get(ticket)
    if (job?.offered) {
      try {
        job.check()
        if (!accepted) {
          job.withdraw?.()
          throw new MobileFailure('not_found')
        }
        job.resolve()
      } catch (error) { job.reject(error) }
    }
    return { ok: true } as const
  }

  return { request, tickets, present, finish, requestId: turns.requestId }
}

export type MobilePrompts = ReturnType<typeof mobilePrompts>
