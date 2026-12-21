import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PreToolDecision, ToolExecution, ToolGuard } from '@deepseek-ai/dsh-tools'
import type { UsageLedger } from '../src/plugins/usage.ts'
import { taskTools } from '../src/studio/task-tools.ts'

const permit = async (): Promise<PreToolDecision> => ({ kind: 'allow' })
const operation = (agent: Agent, name = 'note_plugin') => ({
  agent, name, arguments: { note: '普通便签' }, signal: new AbortController().signal,
}) as unknown as ToolExecution

function fixture() {
  const controller = new AbortController()
  const waiting = Promise.withResolvers<void>()
  const join = Promise.withResolvers<boolean>()
  const inbox: { id: string; source: { kind: string; senderSessionId?: string } }[] = []
  const cancellations: string[] = []
  const main = {
    id: 'parent', status: 'running', session: { id: 'parent' },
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
    id: 'child', status: 'running', cancel() { cancellations.push('child') },
    session: { id: 'child', header: { parentSession: root.id, origin: 'subagent' } },
  } as unknown as Agent
  const personal = { id: 'personal' } as unknown as Agent
  type Before = (exec: ToolExecution, next: () => Promise<PreToolDecision>) => Promise<PreToolDecision>
  type Request = (event: { agent: Agent }, next: () => Promise<string>) => Promise<string>
  let before!: Before
  let guard!: ToolGuard
  let created!: (event: { agent: Agent; source: string }) => void
  let inserted!: (event: { agent: Agent; message: (typeof inbox)[number] }) => void
  let recorded!: (session: typeof main.session, event: unknown) => void
  let approval!: Request
  let question!: Request
  let cwd = process.cwd()
  let turn = 0
  const ctx = {
    on(event: string, handler: unknown) {
      if (event === 'tools/pre-execute') before = handler as Before
      if (event === 'agent/created') created = handler as typeof created
      if (event === 'agent/inbox/inserted') inserted = handler as typeof inserted
      if (event === 'session/event') recorded = handler as typeof recorded
      if (event === 'approval/request') approval = handler as Request
      if (event === 'user-questions/request') question = handler as Request
    },
    tools: { guard(check: ToolGuard) { guard = check } },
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
  const run = start(root, 'message-id', controller.signal)
  turn++
  created({ agent: child, source: 'startup' })
  return {
    run, root, child, personal, before, guard, created, approval, question, controller, inbox, join, waiting, cancellations,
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
  for (const tool of ['ask_friend_agent', 'send_message', 'session_send_message', 'schedule_create', 'plugin_manager']) {
    assert.equal((await before(operation(child, tool), permit)).kind, 'deny')
  }
  for (const tool of ['cua', 'cua_run_code']) {
    for (const agent of [root, child]) {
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
