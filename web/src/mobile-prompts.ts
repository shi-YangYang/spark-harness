import type { PendingApproval } from '@deepseek-ai/dsh-client-ui-approval/client'
import type { PendingQuestion } from '@deepseek-ai/dsh-client-ui-user-questions/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { presentMobileCard, type MobileAnswer, type MobileTicket } from '../../src/shared/mobile-prompts.ts'
import type { StudioApi } from '../../src/shared/studio.ts'
import type { ClientContext } from './plugin.tsx'
import { api, type Team } from './team.ts'

type Pending = PendingApproval | PendingQuestion
type Seat = { id: string; pending: Pending; release?: () => void }
type Card = StudioApi['presentMobileCard'][0]['card']

function presentation(pending: Pending): Card {
  const desktop = { kind: 'desktop' } as const
  if (pending.kind === 'approval') {
    if (!pending.answerable) return
    const { toolName, callId } = pending
    if (toolName !== 'read' && toolName !== 'todo_write' && toolName !== 'ask_user_question') return desktop
    return callId ? { kind: 'approval', tool: toolName, callId } : desktop
  }
  if (pending.kind !== 'question') return desktop
  const { channel, closed } = pending.getSnapshot()
  if (pending.review || closed || channel === 'none') return
  // Plan and permission cards have different semantics (including remember).
  // They must never fall through to the free-text question path.
  if (channel === 'rpc' || pending.questions.some(q => q.intent)) return desktop
  return {
    kind: 'question', callId: pending.callId, continued: false, cancellable: pending.dismissal === 'cancel',
    questions: pending.questions.map(({ question, detail, header, options, multiSelect }) => ({
      question, detail, header, multi: !!multiSelect,
      options: (options ?? []).map(({ label, description }) => ({ label, description })),
    })),
  }
}

/** Settle the original native card, not a second competing answer listener. */
async function settle(pending: Pending, answer: MobileAnswer) {
  if (pending.kind === 'approval' && pending.answerable && answer.kind === 'approval') {
    await pending.answer(answer.decision)
  } else if (pending.kind === 'question' && !pending.questions.some(q => q.intent)) {
    if (answer.kind === 'cancel' && pending.dismissal === 'cancel') await pending.dismiss()
    else if (answer.kind === 'question') {
      await pending.answer({
        answers: pending.questions.map((question, i) => ({
          id: question.id, selected: answer.answers[i].selected.map(index => question.options![index].label),
          ...(answer.answers[i].custom && { custom: answer.answers[i].custom }),
        })),
      })
    } else return false
  } else return false
  return true
}

/** A ticket arrives on the existing owner-only state feed. Expose only
 * that session's foremost card and only while the same phone service is
 * active. Hide/show, a new card, or a switch to late reply rotates the ID. */
export function connectMobilePrompts(ctx: ClientContext, client: Team) {
  const registry = ctx.uiSession.pendingInteractions
  const seats = new Map<SessionId, Seat>()
  const seen = new Set<string>()
  const lifetime = new AbortController()
  const reconcile = () => {
    const current = registry.getSnapshot()
    for (const [session, seat] of seats) {
      if (current.get(session) !== seat.pending) {
        seat.release?.()
        seats.delete(session)
      }
    }
    for (const [session, pending] of current) {
      if (seats.has(session)) continue
      const seat: Seat = { id: crypto.randomUUID(), pending }
      seats.set(session, seat)
      if (pending.kind !== 'question') continue
      let channel = pending.getSnapshot().channel
      seat.release = pending.subscribe(() => {
        const next = pending.getSnapshot().channel
        if (channel !== next) seat.id = crypto.randomUUID()
        channel = next
      })
    }
  }
  async function inspect({ ticket, sessionId, revision }: MobileTicket) {
    const target = sessionId as SessionId
    const row = seats.get(target)
    const seat = row?.id ?? crypto.randomUUID()
    const card = row && presentation(row.pending)
    const parsed = presentMobileCard.safeParse({ ticket, seat, card })
    const input = parsed.success && JSON.stringify(parsed.data).length <= 36000
      ? parsed.data : { ticket, seat, card: { kind: 'desktop' as const } }
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)])
    const { answer, expiresAt } = await api('presentMobileCard', input, signal)
    if (!answer) return
    let accepted = false
    try {
      const { state, issue } = client.snapshot()
      const mobile = state?.mobile
      if (!row || !expiresAt || Date.now() >= expiresAt || signal.aborted || issue ||
          mobile?.revision !== revision || mobile.status !== 'online' || !mobile.connections ||
          seats.get(target)?.id !== seat || registry.getSnapshot().get(target) !== row.pending ||
          JSON.stringify(presentation(row.pending)) !== JSON.stringify(card)) return
      accepted = await settle(row.pending, answer)
    } finally {
      await api('finishMobileCard', { ticket, accepted }, signal)
    }
  }
  const update = () => {
    const { state, issue } = client.snapshot()
    const mobile = state?.mobile
    const tickets = state?.mobileTickets ?? []
    for (const id of seen) if (!tickets.some(t => t.ticket === id)) seen.delete(id)
    if (issue || mobile?.status !== 'online' || !mobile.connections) return
    for (const job of tickets) {
      if (seen.has(job.ticket) || job.revision !== mobile.revision) continue
      seen.add(job.ticket)
      // Failed/ambiguous tickets expire in the host; never retry a reply.
      void inspect(job).catch(() => {})
    }
  }
  const stop = registry.subscribe(reconcile)
  const off = client.subscribe(update)
  reconcile()
  update()
  return () => {
    lifetime.abort()
    off()
    stop()
    for (const seat of seats.values()) seat.release?.()
  }
}
