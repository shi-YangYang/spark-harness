import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { dirname, join as pathJoin } from 'node:path'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { PreToolDecision, ToolExecution, ToolGuard, ToolRestriction } from '@deepseek-ai/dsh-tools'
import type { UsageLedger } from '../src/plugins/usage.ts'
import { taskTools } from '../src/studio/task-tools.ts'

const permit = async (): Promise<PreToolDecision> => ({ kind: 'allow' })
const operation = (agent: Agent, name = 'note_plugin') => ({
  agent, name, arguments: { note: '普通便签' }, signal: new AbortController().signal,
}) as unknown as ToolExecution

function fixture(childBound = true) {
  const controller = new AbortController()
  const waiting = Promise.withResolvers<void>()
  const join = Promise.withResolvers<boolean>()
  const inbox: { id: string; source: { kind: string; senderSessionId?: string } }[] = []
  const cancellations: string[] = []
  const resources = [{ path: process.cwd() }]
  const roots: string[] = []
  const masks = new Map<string, readonly string[]>()
  const scope = (id: string) => ({
    tools: {
      restrict({ deny }: ToolRestriction) { masks.set(id, deny ?? []) },
      setRoot() {},
    },
    systemPrompt: { context() {} },
  })
  const readonlyView = (bound = true) => ({ getState: () => ({ meta: {}, value: bound ? { id: 'project' } : null }) })
  const main = {
    id: 'parent', ctx: scope('parent'), status: 'running', session: { id: 'parent', readonlyView },
    cancel() { cancellations.push('parent') },
    whenIdle: async () => {},
    runMaintenance: (task: (signal: AbortSignal) => Promise<void>) => task(new AbortController().signal),
    inbox: {
      nextTurn: inbox, nextStep: [],
      remove(id: string) { inbox.splice(inbox.findIndex(item => item.id === id), 1) },
    },
  }
  const root = main as unknown as Agent
  const child = {
    id: 'child', ctx: scope('child'), status: 'running', cancel() { cancellations.push('child') },
    session: { id: 'child', readonlyView: () => readonlyView(childBound), header: { parentSession: root.id, origin: 'subagent' } },
  } as unknown as Agent
  const personal = { id: 'personal' } as unknown as Agent
  type Before = (exec: ToolExecution, next: () => Promise<PreToolDecision>) => Promise<PreToolDecision>
  type Request = (event: { agent: Agent }, next: () => Promise<string>) => Promise<string>
  type Step = (event: { agent: Agent; turn: number; step: number; messages: [] },
    next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>
  let step!: Step
  let before!: Before
  let guard!: ToolGuard
  let created!: (event: { agent: Agent; source: string }) => void
  let inserted!: (event: { agent: Agent; message: (typeof inbox)[number] }) => void
  let recorded!: (session: { id: string }, event: unknown) => void
  let approval!: Request
  let question!: Request
  let cwd = process.cwd()
  let turn = 0
  const ctx = {
    on(event: string, handler: unknown) {
      if (event === 'agent/pre-step') step = handler as Step
      if (event === 'tools/pre-execute') before = handler as Before
      if (event === 'agent/created') created = handler as typeof created
      if (event === 'agent/inbox/inserted') inserted = handler as typeof inserted
      if (event === 'session/event') recorded = handler as typeof recorded
      if (event === 'approval/request') approval = handler as Request
      if (event === 'user-questions/request') question = handler as Request
    },
    tools: { guard(check: ToolGuard) { guard = check } },
    systemPrompt: { getContextOrder: () => 0 },
    sandboxPolicy: { resolve: () => ({ additionalWritableRoots: roots }) },
    workspaceRegistry: { environments: { get: (id: string) => id === 'project' ? { resources } : undefined } },
    workingDirectory: { get: () => cwd, host: () => undefined },
    agentPresets: { composedPreset: () => 'standard' },
    agents: { get: (id: string) => id === root.id ? root : child, turnBoundaryOf: () => ({ lastTurn: turn }) },
    subagents: {
      waitForTreeWork(agent: Agent) {
        assert.equal(agent, root)
        waiting.resolve()
        return join.promise
      },
    },
  } as unknown as Context
  const usage = { isPeerSession: (id: string) => id !== personal.id } as unknown as UsageLedger
  const start = taskTools(ctx, usage, tmpdir())
  const message = createUserMessage({
    content: [{ type: 'text', text: '任务' }], source: { kind: 'spark-friend', form: 'relay', from: 'peer', taskId: 1 },
  })
  const run = start(root, message.id, controller.signal)
  turn++
  created({ agent: child, source: 'startup' })
  return {
    run, root, child, personal, before, guard, created, approval, question, controller, inbox, join, waiting, cancellations,
    resources, roots, masks,
    step: (agent: Agent, refresh: () => void, index = 2) => step({ agent, turn, step: index, messages: [] }, async () => {
      if (agent === child && index === 1 && !childBound) {
        childBound = true
        recorded(agent.session, { type: 'environment/change', data: { id: 'project' } })
      }
      refresh()
      return { kind: 'enter', messages: agent === root && index === 1 ? [message] : [] }
    }),
    move: () => { cwd += '/changed' },
    finished() {
      recorded(main.session, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
      main.status = 'idle'
      return run.settle()
    },
    insert(message: (typeof inbox)[number]) {
      inbox.push(message)
      inserted({ agent: root, message })
    },
  }
}

test('native permissions are not broadened, answered or reused by a delegated task', async () => {
  const f = fixture()
  const { before, guard, root, child } = f
  const nativeDeny = { kind: 'deny', reason: '本机策略不允许' } as const
  assert.equal(await before(operation(root), async () => nativeDeny), nativeDeny)
  assert.equal((await before(operation(root), async () => ({ kind: 'ask' }))).kind, 'deny')
  assert.equal((await before(operation(root), async () => ({ kind: 'cancel' }))).kind, 'cancel')
  f.created({ agent: f.personal, source: 'startup' })
  for (const tool of ['ask_friend_agent', 'send_message', 'session_send_message', 'schedule_create',
    'schedule_edit', 'plugin_manager', 'ask_user_question', 'cua', 'cua_run_code']) {
    for (const agent of [root, child]) {
      assert.ok(f.masks.get(agent.id)?.includes(tool))
      const call = operation(agent, tool)
      assert.equal((await before(call, permit)).kind, 'deny')
      assert.ok(guard(call))
    }
    const local = operation(f.personal, tool)
    assert.equal((await before(local, permit)).kind, 'allow')
    assert.equal(guard(local), undefined)
  }
  const interact = async () => 'personal-only'
  assert.equal(await f.approval({ agent: root }, interact), 'rejected')
  await assert.rejects(f.question({ agent: child }, interact), /不在当前任务/)
  assert.equal(await f.approval({ agent: f.personal }, interact), 'personal-only')
  assert.equal(await f.question({ agent: f.personal }, interact), 'personal-only')

  const direct = operation(root)
  assert.equal((await before(direct, permit)).kind, 'allow')
  assert.ok(guard({ ...direct }))
  assert.equal(guard(direct), undefined)
  assert.ok(guard(direct))
  const moved = operation(child)
  assert.equal((await before(moved, permit)).kind, 'allow')
  f.move()
  assert.ok(guard(moved))
  assert.equal((await before(operation(root), permit)).kind, 'deny')
  f.run.close()
})

test('delegated turns cannot inherit external environment directories or stale tool permits', async () => {
  const f = fixture()
  const outside = dirname(process.cwd())
  const nested = pathJoin(process.cwd(), 'src')
  f.resources.push({ path: nested }, { path: outside })
  // A listed but unavailable directory has no grant; independent Git roots stay unrelated.
  f.roots.push(pathJoin(outside, '.git'), nested)
  assert.equal((await f.step(f.root, () => {})).kind, 'enter')
  const pending = operation(f.child)
  assert.equal((await f.before(pending, permit)).kind, 'allow')
  assert.equal((await f.step(f.root, () => f.roots.push(outside))).kind, 'reject')
  assert.ok(f.guard(pending))
  assert.equal((await f.step(f.child, () => {})).kind, 'reject')
  assert.equal((await f.step(f.personal, () => {})).kind, 'enter')
  f.run.close()
})

test('delegated turns retain the native directory list across resource removal and reactivation', async () => {
  const f = fixture(false)
  const outside = pathJoin(dirname(process.cwd()), 'outside')
  const other = pathJoin(dirname(process.cwd()), 'other')
  f.resources.push({ path: outside })
  // No grant yet. The child binds later; the owner removes its directory during native refresh.
  assert.equal((await f.step(f.root, () => {}, 1)).kind, 'enter')
  f.resources.splice(1, 1, { path: other })
  assert.equal((await f.step(f.child, () => f.resources.pop(), 1)).kind, 'enter')
  const pending = operation(f.child)
  assert.equal((await f.before(pending, permit)).kind, 'allow')
  // DSH rechecks the saved list, not the edited registry, on the next step.
  assert.equal((await f.step(f.root, () => f.roots.push(outside))).kind, 'reject')
  assert.equal((await f.step(f.child, () => {})).kind, 'enter')
  f.roots.push(other)
  assert.ok(f.guard(pending))
  assert.equal((await f.step(f.child, () => {})).kind, 'reject')
  f.run.close()
})

test('a late child can finish its native tools before its settlement is retired without waking the root', async () => {
  const f = fixture()
  const done = f.finished()
  await f.waiting.promise
  const late = operation(f.child)
  assert.equal((await f.before(late, permit)).kind, 'allow')
  assert.equal(f.guard(late), undefined)
  f.insert({ id: 'own', source: { kind: 'subagent-settled', senderSessionId: f.child.id } })
  f.join.resolve(true)
  await done
  assert.deepEqual(f.inbox, [])
  assert.equal(f.run.signal.aborted, false)
  f.run.close()
  f.created({ agent: f.child, source: 'resume' })
  assert.equal((await f.before(operation(f.child), permit)).kind, 'deny')
})

test('revocation, owner input and unknown child notices abort waiting work without consuming private input', async () => {
  for (const source of [undefined, { kind: 'user' }, { kind: 'subagent-settled', senderSessionId: 'expired' },
    { kind: 'agent-message', senderSessionId: 'child' }]) {
    const f = fixture()
    const done = f.finished()
    await f.waiting.promise
    const call = operation(f.child)
    assert.equal((await f.before(call, permit)).kind, 'allow')
    if (source) f.insert({ id: 'private', source })
    else f.controller.abort()
    assert.deepEqual(f.cancellations, ['child'])
    assert.ok(f.guard(call))
    f.join.resolve(true)
    await assert.rejects(done, { name: 'AbortError' })
    if (source) assert.equal(f.inbox[0].id, 'private')
    f.run.close()
  }
})
