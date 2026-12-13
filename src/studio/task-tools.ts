import { lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-fs'
import { parsePatch } from '@deepseek-ai/dsh-fs-patch'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-user-questions'
import type { UsageLedger } from '../plugins/usage.ts'
import { friendPresetId } from './friend-conversations.ts'
import { taskInput } from './task-sessions.ts'

type Run = {
  root: Agent
  parents: Map<string, string>
  turn: number
  messageId: string
  signal: AbortSignal
  mixed: AbortController
  completed: boolean
}

const denied = '此操作不在当前任务的本机授权范围内。'
const forbidden = new Set([
  'list_friends', 'ask_friend_agent', 'get_friend_reply', 'session_send_message', 'send_message',
  'plugin_manager', 'schedule_create', 'schedule_edit', 'ask_user_question', 'exit_plan_mode',
])

/** Check existing files or a new file's nearest existing directory without following a link outside the workspace. */
function inWorkspace(file: string, home: string, search: boolean) {
  const path = relative(process.cwd(), file)
  if ((!path && !search) || isAbsolute(path) || path.split(sep).some(part => part.startsWith('.'))) return false
  const storage = relative(home, file)
  if (storage === 'native' || storage.startsWith('native' + sep) || /^(studio|relay)\.sqlite($|-)/.test(storage)) return false
  try {
    let parent = file
    let info = lstatSync(parent, { throwIfNoEntry: false })
    while (!info && parent !== process.cwd()) {
      parent = dirname(parent)
      info = lstatSync(parent, { throwIfNoEntry: false })
    }
    return !!info && realpathSync(parent) === parent &&
      (info.isDirectory() ? parent !== file || search : info.isFile() && info.nlink === 1)
  } catch {
    return false
  }
}

const fileTools = new Set(['read', 'read_image', 'write', 'edit', 'apply_patch'])
const searchTools = new Set(['glob', 'grep'])

/** Native path-bearing tools resolve against this workspace. A shadowing definition is not the native backend. */
async function targets(ctx: Context, exec: ToolExecution) {
  const search = searchTools.has(exec.name)
  if (!search && !fileTools.has(exec.name)) return []
  const args = exec.arguments
  if (!args || typeof args !== 'object' || !exec.definition || exec.definition.host !== 'bound') return
  await using scope = await ctx.agentPresets.acquireScope('standard')
  if (ctx.tools.get(exec.name, scope.key) !== exec.definition) return
  if (search) {
    const path = 'path' in args ? args.path : '.'
    return typeof path === 'string' ? [resolve(path)] : undefined
  }
  const paths = exec.name === 'apply_patch' && 'input' in args && typeof args.input === 'string'
    ? parsePatch(args.input).flatMap(op => op.kind === 'update' && op.moveTo ? [op.path, op.moveTo] : [op.path])
    : 'file_path' in args && typeof args.file_path === 'string' ? [args.file_path] : undefined
  if (!paths) return
  const files = []
  for (const path of paths) {
    const target = await ctx.fs.resolve(path, { cwd: process.cwd(), signal: exec.signal })
    const file = resolve(path)
    if (ctx.fs.processPath(target) !== file) return
    files.push(file)
  }
  return files
}

function admitted(run: Run, agent: Agent, message: UserMessage) {
  const source = message.source
  if (source.kind === 'subagent-settled') return run.parents.get(source.senderSessionId) === agent.id
  if (source.kind === 'agent-message') return run.parents.get(agent.id) === source.senderSessionId
  return taskInput(message, agent === run.root ? run.messageId : undefined)
}

/** A local grant lets the native policy run; it never answers a request for additional authority. */
export function taskTools(ctx: Context, usage: UsageLedger, home: string) {
  const storage = realpathSync(home)
  const active = new Map<Agent, Run>()
  const permits = new WeakMap<ToolExecution, { run: Run; files: string[] }>()

  function local(agent: Agent) {
    return ctx.agents.get(agent.id) === agent && ctx.agentPresets.composedPreset(agent.ctx) === 'standard' &&
      ctx.workingDirectory.get(agent.session) === process.cwd() && !ctx.workingDirectory.host(agent.session)
  }

  ctx.on('agent/created', ({ agent, source }) => {
    if (!usage.isPeerSession(agent.id)) return
    // Legacy text-only conversations have no task binding. Never upgrade them on open.
    if (ctx.agentPresets.composedPreset(agent.ctx) === friendPresetId) agent.ctx.tools.restrict({ allow: [] })
    const { parentSession, origin } = agent.session.header
    if (parentSession && origin === 'subagent' && source === 'startup') {
      const parent = ctx.agents.get(parentSession)
      const run = parent && active.get(parent)
      if (run && !run.signal.aborted && local(agent)) {
        run.parents.set(agent.id, parentSession)
        active.set(agent, run)
      }
    }
    return undefined
  }, { global: true })

  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const run = active.get(agent)
    if (run && !admitted(run, agent, message)) run.mixed.abort()
  }, { global: true })

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return
    const agent = ctx.agents.get(session.id)
    const run = agent && active.get(agent)
    if (!run || agent !== run.root) return
    if (event.data.turn !== run.turn || event.data.reason.kind !== 'completed') run.mixed.abort()
    else run.completed = true
  }, { global: true })

  ctx.on('agent/pre-step', async ({ agent, messages, turn, step }, next): Promise<PreStepDecision> => {
    if (!usage.isPeerSession(agent.id)) return next()
    const run = active.get(agent)
    // A cold reopen cannot wake a claimed task. A direct owner prompt is not a relay task.
    if (!run) return messages.length && messages.every(m => m.source.kind === 'user') ? next() : { kind: 'reject' }
    if (run.signal.aborted || !local(agent) || (agent === run.root && turn !== run.turn)) return { kind: 'reject' }
    const decision = await next()
    if (decision.kind === 'reject') return decision
    if (run.signal.aborted || decision.messages.some(m => !admitted(run, agent, m))) return { kind: 'reject' }
    if (agent === run.root && step === 1 && !decision.messages.some(m => m.id === run.messageId)) return { kind: 'reject' }
    return decision
  }, { global: true, prepend: true })

  ctx.on('approval/request', async ({ agent }, next) =>
    usage.isPeerSession(agent.id) ? 'rejected' : next(), { global: true, prepend: true })
  ctx.on('user-questions/request', async ({ agent }, next) => {
    if (agent && usage.isPeerSession(agent.id)) throw new Error(denied)
    return next()
  }, { global: true, prepend: true })

  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    if (!exec.agent || !usage.isPeerSession(exec.agent.id)) return next()
    const run = active.get(exec.agent)
    if (!run || run.signal.aborted || exec.host || !local(exec.agent) || forbidden.has(exec.name)) {
      return { kind: 'deny', reason: denied }
    }
    const decision = await next()
    if (decision.kind === 'deny' || decision.kind === 'cancel') return decision
    if (decision.kind === 'ask') return { kind: 'deny', reason: denied }
    const files = await targets(ctx, exec)
    if (run.signal.aborted || exec.signal.aborted) return { kind: 'cancel' }
    if (!files) return { kind: 'deny', reason: denied }
    permits.set(exec, { run, files })
    return decision
  }, { global: true, prepend: true })

  ctx.tools.guard(exec => {
    const { agent } = exec
    if (!agent || !usage.isPeerSession(agent.id)) return
    const permit = permits.get(exec)
    permits.delete(exec)
    const run = active.get(agent)
    if (!run || permit?.run !== run || run.signal.aborted || exec.signal.aborted || agent.status !== 'running' ||
        !local(agent) || !local(run.root) || ctx.agents.turnBoundaryOf(run.root.session).lastTurn !== run.turn ||
        (run.root.status !== 'running' && !run.completed) ||
        permit.files.some(file => !inWorkspace(file, storage, searchTools.has(exec.name)))) return denied
  })

  return (root: Agent, messageId: string, cancellation: AbortSignal) => {
    const mixed = new AbortController()
    const signal = AbortSignal.any([cancellation, mixed.signal])
    const turn = ctx.agents.turnBoundaryOf(root.session).lastTurn + 1
    const run: Run = { root, turn, messageId, signal, mixed, completed: false, parents: new Map() }
    active.set(root, run)
    function cancel(agent: Agent) {
      if (agent.status !== 'running') return
      // Native cancellation still aborts on a failed queue write. Do not strand sibling agents.
      try { agent.cancel({ kind: 'user' }, { keepInbox: mixed.signal.aborted && agent === root }) }
      catch { ctx.logger.warn('停止受托任务时未能保存队列状态。') }
    }
    const stop = () => {
      for (const [agent, owner] of active) if (owner === run) cancel(agent)
    }
    signal.addEventListener('abort', stop, { once: true })
    return {
      signal,
      async settle() {
        await root.whenIdle()
        signal.throwIfAborted()
        if (!run.parents.size) return
        // Hold waking input while the native manager publishes its settlement notices. Only retire this
        // task's own late notices, never an owner prompt; releasing maintenance then opens no extra turn.
        await root.runMaintenance(async maintenance => {
          const abort = () => mixed.abort()
          maintenance.addEventListener('abort', abort, { once: true })
          try {
            await ctx.subagents.waitForTreeWork(root)
            signal.throwIfAborted()
            for (const message of [...root.inbox.nextTurn, ...root.inbox.nextStep]) {
              if (message.source.kind !== 'subagent-settled' || !admitted(run, root, message)) {
                mixed.abort()
                signal.throwIfAborted()
              }
              root.inbox.remove(message.id)
            }
          } finally {
            maintenance.removeEventListener('abort', abort)
          }
        })
      },
      close() {
        signal.removeEventListener('abort', stop)
        mixed.abort()
        for (const [agent, owner] of active) {
          if (owner !== run) continue
          active.delete(agent)
          if (agent !== root) cancel(agent)
        }
      },
    }
  }
}
