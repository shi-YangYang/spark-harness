import type { DatabaseSync } from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { SessionId, SessionLogOffset, type SessionEvent, type UserMessage } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-workspace'
import type { UsageLedger } from '../plugins/usage.ts'
import { TeamError, type PendingMessage } from '../shared/team.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'spark-friend': { kind: 'spark-friend'; form: 'relay'; from: string; taskId: number }
  }
}

type Checkpoint = { sessionId: string; start: number; messageId: string }
const contextSources = new Set([
  'runtime-context', 'time-context', 'skill-catalog', 'agent-instructions', 'latest-reminder', 'repeat-tool-reminder',
  'skill-invocation', 'plan-mode', 'todo-reminder',
])

/** Reject other prompts, including the owner's input, even when they were steered into an existing turn. */
export function taskInput(message: UserMessage, messageId?: string) {
  return message.source.kind === 'spark-friend' ? message.id === messageId : contextSources.has(message.source.kind)
}

/** The root may receive notices only from children created during this exact turn, including after a restart. */
export function taskResult(events: readonly SessionEvent[], messageId: string) {
  const starts = events.filter(event => event.type === 'turn/start')
  const ends = events.filter(event => event.type === 'turn/end')
  const turn = starts[0]?.data.turn
  if (starts.length !== 1 || ends.length !== 1 || ends[0].data.turn !== turn || ends[0].data.reason.kind !== 'completed') return
  const children = new Set<string>()
  const known = (message: UserMessage) => message.source.kind === 'subagent-settled'
    ? children.has(message.source.senderSessionId)
    : taskInput(message, messageId)
  let admitted = false
  for (const event of events) {
    if (event.type === 'subagent/catalog') {
      if (event.seq <= starts[0].seq || event.seq >= ends[0].seq || event.data.mode !== 'continuable') return
      children.add(event.data.childId)
    }
    if (event.type === 'agent/inbox/spliced' && event.data.inserted.some(message =>
      !known(message) || (event.seq >= ends[0].seq && message.source.kind !== 'subagent-settled'))) return
    if (event.type !== 'user/message') continue
    if (event.seq <= starts[0].seq || event.seq >= ends[0].seq || !known(event.data)) return
    if (event.data.source.kind === 'spark-friend') {
      if (admitted) return
      admitted = true
    }
  }
  const lastStep = events.findLast(event => event.type === 'step/end')
  const answer = events.findLast(event => event.type === 'assistant/message' && event.surfaceOp === 'append')
  if (!admitted || !lastStep || lastStep.data.turn !== turn || answer?.type !== 'assistant/message' ||
      answer.data.turn !== turn || answer.data.step !== lastStep.data.step || answer.data.interrupted ||
      answer.seq <= starts[0].seq || answer.seq >= lastStep.seq || lastStep.seq >= ends[0].seq ||
      answer.data.message.content.some(part => part.type === 'tool-call')) return
  const text = answer.data.message.content.filter(part => part.type === 'text').map(part => part.text).join('')
  return text.trim() ? text : undefined
}

/** The local grant owns a pointer into the receiver's native log, never a copy of its contents. */
export function taskSessions(ctx: Context, usage: UsageLedger, db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_task_sessions (
      relay TEXT NOT NULL, owner TEXT NOT NULL, friendshipId TEXT NOT NULL, revision INTEGER NOT NULL,
      sessionId TEXT NOT NULL UNIQUE, start INTEGER NOT NULL, messageId TEXT NOT NULL,
      PRIMARY KEY (relay, owner, friendshipId),
      FOREIGN KEY (relay, owner, friendshipId) REFERENCES local_task_grants ON DELETE CASCADE
    ) STRICT;
  `)

  function usable(agent: Agent) {
    const { session, inbox } = agent
    return ctx.agents.get(agent.id) === agent && agent.status === 'idle' && !inbox.nextTurn.length && !inbox.nextStep.length &&
      !session.header.parentSession && !session.header.origin && !session.inheritedEventCount &&
      ctx.agentPresets.composedPreset(agent.ctx) === 'standard' &&
      session.header.cwd === process.cwd() && ctx.workingDirectory.get(session) === process.cwd() &&
      !ctx.workingDirectory.host(session) && !ctx.workspaceRegistry.archivedSessionIds.includes(agent.id)
  }

  async function recover({ sessionId, start, messageId }: Checkpoint) {
    if (!usage.isPeerSession(sessionId)) return
    const id = SessionId(sessionId)
    if (ctx.workspaceRegistry.archivedSessionIds.includes(id)) return
    const found = await ctx.sessionController.resolveAgent(id)
    if ('error' in found || !usable(found.agent)) return
    const { agent } = found
    const end = agent.session.seq
    if (start >= end || !taskResult(await agent.session.readEvents(SessionLogOffset(start), end), messageId)) return
    return { agent, end }
  }

  async function create(from: string, signal: AbortSignal) {
    const workspace = await ctx.workspaceRegistry.create(process.cwd())
    signal.throwIfAborted()
    const { sessionId } = await ctx.sessionController.create({ agentPreset: 'standard', workspaceId: workspace.id })
    usage.markPeerSession(sessionId)
    await ctx.sessionController.rename({ sessionId, title: 'Agent 聊天 · @' + from })
    const agent = ctx.agents.get(sessionId)!
    const end = agent.session.seq
    if ((await agent.session.readEvents(undefined, end)).some(event =>
      event.type === 'turn/start' || event.type === 'agent/inbox/spliced' || event.type === 'user/message')) throw unavailable()
    return { agent, end }
  }

  const unavailable = () => new TeamError(409, 'task_session_changed', '受托会话已发生变化，本次任务未执行。')

  return async (relay: string, request: PendingMessage, signal: AbortSignal) => {
    const { to, friendshipId, from, taskRevision, id } = request
    const scope = [relay, to, friendshipId]
    const grant = db.prepare(`
      SELECT sessionId, start, messageId FROM local_task_grants LEFT JOIN local_task_sessions
        USING(relay, owner, friendshipId, revision)
      WHERE relay = ? AND owner = ? AND friendshipId = ? AND peer = ? AND revision = ? AND workspace = ? AND claimedThrough = ?
    `).get(...scope, from, taskRevision, process.cwd(), id) as Checkpoint | undefined
    if (!grant) throw unavailable()
    const prior = grant.sessionId ? await recover(grant) : undefined
    signal.throwIfAborted()
    const { agent, end } = prior ?? await create(from, signal)
    return {
      agent,
      start() {
        if (agent.session.seq !== end || !usable(agent)) throw unavailable()
        agent.model.select(ctx.agentDefaultModel.currentSelection())
        return agent.session.seq
      },
      save(start: SessionLogOffset, messageId: string) {
        db.prepare(`
          INSERT INTO local_task_sessions (relay, owner, friendshipId, revision, sessionId, start, messageId)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(relay, owner, friendshipId) DO UPDATE SET
            revision = excluded.revision, sessionId = excluded.sessionId, start = excluded.start, messageId = excluded.messageId
        `).run(...scope, taskRevision, agent.id, start, messageId)
      },
    }
  }
}
