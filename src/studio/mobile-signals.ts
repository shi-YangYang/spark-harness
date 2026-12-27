import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { mobileEvents } from './mobile-events.ts'

/** Observe committed host transitions, never reconstruct notifications by
 * scanning conversation logs or by polling the native composer. */
export function mobileSignals(ctx: Context) {
  const events = mobileEvents()
  const human = new WeakSet<Session>()
  const ended = new WeakSet<Session>()
  const output = new WeakSet<Session>()
  const registry = ctx.workspaceRegistry
  let pinned: readonly SessionId[] = []
  let archived: readonly SessionId[] = []

  ctx.on('session/created', session => {
    if (!session.seq) events.emit(session.id, 'changed')
  }, { global: true })

  ctx.on('session/event', (session, event) => {
    switch (event.type) {
      case 'turn/start':
        human.delete(session)
        break
      case 'user/message': {
        const { source } = event.data
        if (event.surfaceOp !== 'append' || (source.kind !== 'user' && source.kind !== 'retry') ||
            ('principal' in source && source.principal)) break
        human.add(session)
        events.emit(session.id, 'running')
        break
      }
      case 'turn/end':
        if (!human.delete(session)) break
        ended.add(session)
        events.emit(session.id, event.data.reason.kind === 'completed' ? 'completed' : 'interrupted')
        break
      case 'session/title':
      case 'model/selection':
        events.emit(session.id, 'changed')
        break
    }
  }, { global: true })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle' && ended.delete(agent.session)) events.emit(agent.id, 'changed')
  }, { global: true })

  // Coalesce high frequency text deltas. A terminal event supersedes the
  // last frame; a delayed output signal cannot turn the task back to running.
  function stream(session: Session) {
    if (!events.active || !human.has(session) || output.has(session)) return
    output.add(session)
    setTimeout(() => {
      output.delete(session)
      if (human.has(session)) events.emit(session.id, 'output')
    }, 550).unref()
  }

  type Wait = { kind: 'question' | 'approval' }
  const waiting = new WeakMap<Agent, Set<Wait>>()
  async function observe<T>(agent: Agent | undefined, kind: Wait['kind'], next: () => Promise<T>) {
    if (!agent || !human.has(agent.session)) return next()
    const pending = waiting.get(agent) ?? new Set<Wait>()
    waiting.set(agent, pending)
    const wait = { kind }
    // Policies can answer without user interaction. Only announce a live wait.
    const timer = setTimeout(() => {
      if (!human.has(agent.session)) return
      pending.add(wait)
      if (pending.size === 1) events.emit(agent.id, kind)
    }, 160).unref()
    try { return await next() }
    finally {
      clearTimeout(timer)
      const first = pending.values().next().value
      if (pending.delete(wait) && wait === first && human.has(agent.session)) {
        events.emit(agent.id, pending.values().next().value?.kind ?? 'settled')
      }
    }
  }
  ctx.on('approval/request', ({ agent }, next) => observe(agent, 'approval', next), { global: true, prepend: true })
  ctx.on('user-questions/request', ({ agent }, next) => observe(agent, 'question', next), { global: true, prepend: true })

  // Pin/unpin has no session-log event. The registry replaces these immutable
  // arrays after a commit; inspect them only at watch boundaries, not on a timer.
  function changes() {
    if (events.active) {
      if (pinned !== registry.pinnedSessionIds) {
        const prior = new Set(pinned)
        const current = new Set(registry.pinnedSessionIds)
        for (const id of current) if (!prior.has(id)) events.emit(id, 'changed')
        for (const id of prior) if (!current.has(id)) events.emit(id, 'changed')
      }
      if (archived !== registry.archivedSessionIds) {
        const prior = new Set(archived)
        const current = new Set(registry.archivedSessionIds)
        for (const id of current) if (!prior.has(id)) events.emit(id, 'settled')
        for (const id of prior) if (!current.has(id)) events.emit(id, 'changed')
      }
    }
    pinned = registry.pinnedSessionIds
    archived = registry.archivedSessionIds
  }

  return {
    clear: events.clear, friendsChanged: events.friendsChanged, needsText: events.needsText, stream,
    watch(...args: Parameters<typeof events.watch>) {
      changes()
      return events.watch(...args)
    },
  }
}
