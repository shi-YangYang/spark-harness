import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionLogOffset, type SessionEvent, type SessionHeader, type Session } from '@deepseek-ai/dsh-session'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import type { MobileAction, MobileHistorySession, MobileMessage } from '../shared/mobile.ts'
import { MobileFailure } from './mobile-access.ts'

type History = Extract<MobileAction, { action: 'history' }>
// Only the managed adapter emits these codes. Never classify a personal
// provider by the current model, HTTP status or a matching error message.
const officialFailures = new Map<string, MobileHistorySession['officialFailure']>([
  ['SPARK_OFFICIAL_LOGIN_REQUIRED', 'login'],
  ['SPARK_OFFICIAL_MISSING', 'missing'],
  ['SPARK_OFFICIAL_BALANCE', 'balance'],
  ['SPARK_OFFICIAL_LIMITED', 'limited'],
  ['SPARK_OFFICIAL_UNAVAILABLE', 'unavailable'],
])
type Transcript = {
  through: number
  /** Monotone durable event positions, not a duplicate of message contents. */
  positions: number[]
  outcome?: MobileHistorySession['outcome']
  officialFailure?: MobileHistorySession['officialFailure']
  answer?: number
  turn?: number
  human?: boolean
}
type PartialReply = { missed?: boolean; attempt: string; index: number; text: string; truncated: boolean }

function body(event: SessionEvent): MobileMessage | undefined {
  if (event.type !== 'user/message' && event.type !== 'assistant/message') return
  if (event.surfaceOp !== 'append') return
  const index = event.seq
  if (event.type === 'user/message') {
    const { source, content } = event.data
    if (source.kind !== 'user' || ('principal' in source && source.principal)) return
    const text = content.filter(p => p.type === 'text').map(p => p.text).join('\n')
    // Never turn an image/file attachment reference into a local path.
    const image = content.some(p => p.type === 'image')
    return { index, role: 'user', text: image ? [text, '［图片］'].filter(Boolean).join('\n') : text || '［附件］' }
  }
  const { interrupted, message } = event.data
  if (interrupted || message.content.some(p => p.type === 'tool-call')) return
  const text = message.content.filter(p => p.type === 'text').map(p => p.text).join('')
  if (text) return { index, role: 'assistant', text }
}

function fold(log: Transcript, event: SessionEvent) {
  switch (event.type) {
    case 'turn/start':
      log.turn = event.data.turn
      log.answer = undefined
      log.human = false
      log.outcome = undefined
      log.officialFailure = undefined
      break
    case 'user/message':
      if (body(event)) {
        log.human = true
        log.positions.push(event.seq)
      } else if (event.data.source.kind === 'retry' && !('principal' in event.data.source && event.data.source.principal)) {
        log.human = true
      }
      break
    case 'step/start':
      log.answer = undefined
      break
    case 'assistant/message':
      if (event.data.turn === log.turn && body(event)) log.answer = event.seq
      break
    case 'turn/end': {
      if (!log.human || log.turn !== event.data.turn) return
      const { reason } = event.data
      const { kind } = reason
      log.officialFailure = kind === 'error' ? officialFailures.get(reason.error.code) : undefined
      log.outcome = kind === 'completed' ? 'completed' : kind === 'aborted' ? 'stopped'
        : kind === 'max-tokens' ? 'limited' : kind === 'interrupted' ? 'interrupted' : 'failed'
      if ((kind === 'completed' || kind === 'max-tokens') && log.answer !== undefined) log.positions.push(log.answer)
      break
    }
  }
}

/** A live stream is provisional and never a durable cursor. Keep only text
 * deltas, never reasoning, arguments, tool responses or adapter errors. */
type Live = { needsText: (session: Session) => boolean; stream: (session: Session) => void }
function partialReplies(ctx: Context, observer: Live) {
  const live = new WeakMap<Agent, PartialReply>()
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (frame.type === 'start') {
      live.set(agent, { attempt: frame.attemptId, index: agent.session.seq, text: '', truncated: false })
      return
    }
    const running = live.get(agent)
    if (!running || frame.attemptId !== running.attempt) return
    if (frame.type === 'end' || frame.chunk.type === 'tool-call-delta' ||
        (frame.chunk.type === 'block-start' && frame.chunk.blockType === 'tool-call')) {
      live.delete(agent)
      if (running.text) observer.stream(agent.session)
    } else if (frame.chunk.type === 'text-delta' && !running.truncated) {
      if (!observer.needsText(agent.session)) {
        running.text = ''
        running.missed = true
        return
      }
      if (running.missed) {
        running.text = '…'
        running.missed = false
      }
      running.text += frame.chunk.text
      observer.stream(agent.session)
      if (running.text.length > 24_000) {
        running.text = running.text.slice(0, 24_000).toWellFormed()
        running.truncated = true
      }
    }
  }, { global: true })
  return (agent: Agent | undefined): MobileMessage | undefined => {
    const reply = agent && live.get(agent)
    if (agent?.status !== 'running' || !reply?.text) return
    const { index, text, truncated } = reply
    return { index, text, truncated, role: 'assistant', partial: true }
  }
}

export function mobileHistory(ctx: Context, observer: Live) {
  const cache = new WeakMap<SessionHeader, Transcript>()
  const partial = partialReplies(ctx, observer)

  async function index(view: SessionObservation, signal: AbortSignal) {
    if (view.inheritedEventCount) throw new MobileFailure('denied')
    const prior = cache.get(view.header)
    const end = view.cursor + 1
    if (prior?.through === end) return prior
    const next: Transcript = prior && prior.through < end
      ? { ...prior, positions: prior.positions.slice() } : { through: 0, positions: [] }
    while (next.through < end) {
      signal.throwIfAborted()
      const stop = Math.min(end, next.through + 256)
      const events = await view.data.readEvents(SessionLogOffset(next.through), SessionLogOffset(stop))
      for (const event of events) fold(next, event)
      next.through = stop
    }
    if ((cache.get(view.header)?.through ?? 0) < end) cache.set(view.header, next)
    return next
  }

  async function read(view: SessionObservation, at: number) {
    const [event] = await view.data.readEvents(SessionLogOffset(at), SessionLogOffset(at + 1))
    const message = body(event)
    if (!message) throw new MobileFailure('unavailable')
    return message
  }

  async function page(view: SessionObservation, input: History, signal: AbortSignal) {
    const { positions, outcome, officialFailure, human, turn } = await index(view, signal)
    const limit = input.limit ?? 30
    const forward = input.after !== undefined
    // Only an admitted, human-authored turn may expose a transient reply.
    const draft = human && turn !== undefined && !outcome && input.before === undefined
      ? partial(ctx.agents.get(view.header.id)) : undefined
    const includeDraft = draft && draft.index > (input.after ?? -1)
    const end = input.before === undefined ? positions.length : positions.findLastIndex(i => i < input.before!) + 1
    const start = forward ? positions.findLastIndex(i => i <= input.after!) + 1 : Math.max(0, end - limit + Number(!!includeDraft))
    const selected = positions.slice(start, Math.min(start + limit, end))
    const messages = await Promise.all(selected.map(at => read(view, at)))
    if (includeDraft && messages.length < limit) messages.push(draft)
    return { messages, outcome, officialFailure, hasMore: forward ? start + messages.length < end + Number(!!includeDraft) : start > 0 }
  }

  // DSH's raw full-text index also indexes injected context and tool arguments.
  // Check the same visible projection as history, never expose those hits.
  async function matches(header: SessionHeader, query: string, signal: AbortSignal) {
    using view = await ctx.sessionQuery.observeSession(header.id, { signal, projectionMode: 'none' })
    const { positions } = await index(view, signal)
    for (let i = positions.length - 1; i >= 0; i--) {
      signal.throwIfAborted()
      if ((await read(view, positions[i])).text.toLowerCase().includes(query)) return true
    }
    return false
  }

  return { page, matches }
}
