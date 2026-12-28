import { lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { CUA_PROMPT_SECTION_NAME } from '@deepseek-ai/dsh-cua/guidance'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-environment'
import type {} from '@deepseek-ai/dsh-subagent'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-user-questions'
import type { EnvironmentId } from '@deepseek-ai/dsh-workspace'
import type { UsageLedger } from '../plugins/usage.ts'
import { fileTargets, fileTools, searchTools } from '../sdk/file-targets.ts'
import { friendPresetId } from './friend-conversations.ts'
import { taskInput } from './task-sessions.ts'

type Run = {
  root: Agent
  parents: Map<string, string>
  directories: Map<Agent, Set<string>>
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
  // Desktop computer use is a local preference, not part of a delegated grant.
  'cua', 'cua_run_code',
])

// Native restrictions cover inherited tools, not Agent-local inclusions such as CUA.
class TaskRegistry extends NativeToolRegistry {
  override get(name: string, scope?: ScopeKey) {
    return forbidden.has(name) ? undefined : super.get(name, scope)
  }

  override getAll(scope?: ScopeKey) {
    return super.getAll(scope).filter(tool => !forbidden.has(tool.name))
  }
}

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

/** Native path-bearing tools resolve against this workspace. A shadowing definition is not the native backend. */
async function targets(ctx: Context, exec: ToolExecution) {
  const search = searchTools.has(exec.name)
  if (!search && !fileTools.has(exec.name)) return []
  if (exec.definition?.host !== 'bound') return
  await using scope = await ctx.agentPresets.acquireScope('standard')
  if (ctx.tools.get(exec.name, scope.key) !== exec.definition) return
  const paths = fileTargets(exec)
  if (!paths) return
  if (search) return paths.map(path => resolve(path))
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
  const restricted = new WeakSet<Agent>()
  const permits = new WeakMap<ToolExecution, { run: Run; files: string[] }>()

  // A new root is marked as a peer only after agent/created. Bind its scope
  // before the first ToolStep, once per live Agent, including delegated children.
  function activate(agent: Agent, run: Run) {
    if (!restricted.has(agent)) {
      agent.ctx.tools.restrict({ deny: [...forbidden] })
      agent.ctx.tools.setRoot(new TaskRegistry())
      // Runtime contexts are refreshed from their providers after assembly.
      // Preserve native names without instructing the child to call send_message.
      agent.ctx.systemPrompt.context({
        name: 'subagent:identity', order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
        required: true, interpolate: false,
        text() {
          const { self, parent } = ctx.subagents.namesOf(agent)
          return parent ? `你是由 ${parent} 委派的子智能体 ${self}。在最终答复中返回结果。` : `你是主智能体 ${self}。`
        },
      })
      restricted.add(agent)
    }
    active.set(agent, run)
  }

  function local(agent: Agent) {
    return ctx.agents.get(agent.id) === agent && ctx.agentPresets.composedPreset(agent.ctx) === 'standard' &&
      ctx.workingDirectory.get(agent.session) === process.cwd() && !ctx.workingDirectory.host(agent.session)
  }

  // DSH lists directories once per agent turn, then rechecks their availability
  // at every step. Even a missing directory can become writable after removal.
  function remember(paths: Set<string>, id: string) {
    const environment = ctx.workspaceRegistry.environments.get(id as EnvironmentId)
    for (const { path } of environment?.resources ?? []) paths.add(path)
  }

  function snapshot(agent: Agent, paths = new Set<string>()) {
    const record = agent.session.readonlyView().getState('environment')
    if (record?.meta.error) return
    const state = record?.value
    if (state != null) {
      if (typeof state !== 'object' || !('id' in state) || typeof state.id !== 'string') return
      remember(paths, state.id)
    }
    return paths
  }

  function withinGrant(run: Run, agent: Agent) {
    const roots = ctx.sandboxPolicy.resolve({ session: agent.session }).additionalWritableRoots
    if (!roots?.length) return true
    const paths = run.directories.get(agent) ?? snapshot(agent)
    // Unrelated native grants (e.g. linked worktree metadata) are not environment roots.
    return paths && roots.every(path => !paths.has(path) || inWorkspace(path, storage, true))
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
        activate(agent, run)
      }
    }
    return undefined
  }, { global: true })

  // The CUA provider advertises its tool independently of the registry.
  ctx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
    const prompt = await next()
    if (!agent || !active.has(agent)) return prompt
    const cua = prompt.sections.find(section => section.name === CUA_PROMPT_SECTION_NAME)
    if (cua && !cua.retire) cua.text = ''
    return prompt
  }, { global: true, prepend: true })

  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const run = active.get(agent)
    if (run && !admitted(run, agent, message)) run.mixed.abort()
  }, { global: true })

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end' && event.type !== 'environment/change') return
    const agent = ctx.agents.get(session.id)
    const run = agent && active.get(agent)
    if (!run || !agent) return
    if (event.type === 'environment/change') {
      // First-time binding happens inside the native pre-step, just before it reads the list.
      const paths = run.directories.get(agent)
      if (paths) remember(paths, event.data.id)
      return
    }
    if (agent !== run.root) return
    if (event.data.turn !== run.turn || event.data.reason.kind !== 'completed') run.mixed.abort()
    else run.completed = true
  }, { global: true })

  ctx.on('agent/pre-step', async ({ agent, messages, turn, step }, next): Promise<PreStepDecision> => {
    if (!usage.isPeerSession(agent.id)) return next()
    const run = active.get(agent)
    // A cold reopen cannot wake a claimed task. A direct owner prompt is not a relay task.
    if (!run) return messages.length && messages.every(m => m.source.kind === 'user') ? next() : { kind: 'reject' }
    if (run.signal.aborted || !local(agent) || (agent === run.root && turn !== run.turn)) return { kind: 'reject' }
    const refresh = step === 1 || !run.directories.has(agent)
    if (refresh) {
      const paths = snapshot(agent)
      if (!paths) return { kind: 'reject' }
      run.directories.set(agent, paths)
    }
    const decision = await next()
    if (decision.kind === 'reject') return decision
    // Resources may change while native pre-step is inspecting its first list.
    if (refresh && !snapshot(agent, run.directories.get(agent))) return { kind: 'reject' }
    if (run.signal.aborted || !withinGrant(run, agent) || decision.messages.some(m => !admitted(run, agent, m))) {
      return { kind: 'reject' }
    }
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
    if (!run || run.signal.aborted || exec.host || !local(exec.agent) || forbidden.has(exec.name) || exec.name.startsWith('wx_')) {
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
        !local(agent) || !local(run.root) || !withinGrant(run, agent) || ctx.agents.turnBoundaryOf(run.root.session).lastTurn !== run.turn ||
        (run.root.status !== 'running' && !run.completed) ||
        permit.files.some(file => !inWorkspace(file, storage, searchTools.has(exec.name)))) return denied
  })

  return (root: Agent, messageId: string, cancellation: AbortSignal) => {
    const mixed = new AbortController()
    const signal = AbortSignal.any([cancellation, mixed.signal])
    const turn = ctx.agents.turnBoundaryOf(root.session).lastTurn + 1
    const run: Run = { root, turn, messageId, signal, mixed, completed: false, parents: new Map(), directories: new Map() }
    activate(root, run)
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
