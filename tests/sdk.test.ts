import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { kernelRoot } from '../src/kernel.ts'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { SparkHarness, openSparkHarness } from '../src/sdk/index.ts'
import { openRuntime } from '../src/sdk/runtime.ts'
import { UsageLedger } from '../src/plugins/usage.ts'
import { totalTokens } from '../src/plugins/vendor/token/shared/model.ts'
import { assertProgramRule, startProvider } from './provider.ts'

async function environment(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'spark-sdk-')))
  const home = join(dir, 'private')
  const workspace = join(dir, 'work')
  mkdirSync(workspace)
  const model = await startProvider(() => '已通过兼容接口')
  const db = new DatabaseSync(':memory:')
  const ledger = new UsageLedger(db)
  t.after(() => {
    db.close()
    model.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    ledger, model, launch: {
      home, preferences: {
        baseUrl: model.baseUrl, model: 'local-test', workspace,
        persona: '优先列出示例 PERSONAL_WORK_STYLE', personaEnabled: true,
        maxTokens: 4096, contextWindow: 131072, effort: '' as const, vision: true,
      },
    },
  }
}

test('public SDK: reject insecure model URLs before creating a profile', async t => {
  const { launch } = await environment(t)
  for (const baseUrl of [
    'http://models.example/v1', 'https://user:pass@models.example/v1',
    'https://models.example/v1?key=test', 'https://models.example/v1#fragment',
    'https://models.example/v1?', 'https://models.example/v1#',
  ]) {
    const preferences = { ...launch.preferences, baseUrl }
    await assert.rejects(openSparkHarness({ ...launch, preferences }).then(runtime => runtime.close()),
      { code: 'invalid_model_url' })
  }
  assert.equal(existsSync(launch.home), false)
})

test('public SDK: reject missing, non-directory and program workspaces before creating a profile', async t => {
  const { launch } = await environment(t)
  const file = join(launch.preferences.workspace, 'note.txt')
  writeFileSync(file, 'fixture')
  for (const workspace of [join(launch.preferences.workspace, 'missing'), file, kernelRoot]) {
    const preferences = { ...launch.preferences, workspace }
    await assert.rejects(openSparkHarness({ ...launch, preferences }).then(runtime => runtime.close()),
      { code: 'invalid_workspace' })
  }
  assert.equal(existsSync(launch.home), false)
})

test('named SDK: Spark home by default, explicit native launch overrides remain authoritative', async t => {
  const { launch } = await environment(t)
  const isolated = new SparkHarness({ env: { SPARK_HOME: launch.home } })
  const env = { DSH_HOME: join(launch.home, 'child') }
  const child = new SparkHarness({ env })
  const custom = new SparkHarness({ env, dshHome: launch.home, dshBin: 'custom.js' })
  t.after(async () => { await Promise.all([isolated.close(), child.close(), custom.close()]) })
  assert.equal(isolated.client.options.dshHome, join(launch.home, 'sdk'))
  assert.equal(child.client.options.dshHome, undefined)
  assert.equal(child.client.options.env?.DSH_HOME, env.DSH_HOME)
  assert.equal(custom.client.options.dshHome, launch.home)
  assert.equal(custom.client.options.dshBin, 'custom.js')
  assert.equal(custom.client.options.patches, undefined)
  assert.match(isolated.client.options.patches!.at(-1)!, /program-files\.patch\.yml$/)
})

test('native SDK: initialization, commands, session tree, model turn, usage and persisted resume', { timeout: 150000 }, async t => {
  const { model, ledger, launch } = await environment(t)
  const id = randomUUID()
  const { workspace } = launch.preferences
  const child = join(workspace, 'nested')
  mkdirSync(child)
  const first = await openSparkHarness({
    ...launch, preferences: { ...launch.preferences, workspace: relative(process.cwd(), workspace) },
  })
  try {
    assert.ok(first.harness instanceof SparkHarness)
    assert.equal(first.harness.client.options.dshHome, launch.home)
    assert.ok(first.harness.client.options.dshBin?.startsWith(kernelRoot))
    // Observe the real initialization call; authorization is negotiated on the wire, not in client.options.
    const initialize = t.mock.method(first.harness.client, 'initialize')
    await first.harness.start()
    assert.equal(initialize.mock.calls[0].arguments[0].approvalRequests, true)
    initialize.mock.restore()
    const session = first.harness.session(id)
    assert.equal(await session.getWorkingDirectory(), workspace)
    assert.equal(await session.setWorkingDirectory(child), child)
    assert.equal((await session.run('/plan')).finishReason !== 'error', true)
    assert.notEqual((await session.run('/plan off')).finishReason, 'error')
    const tree = first.harness.client.subscribeSessionTree(id)
    const result = await session.run('记住测试代号 BRIDGE_TEST', {
      timeZone: 'Asia/Shanghai', onNotification: ledger.observe(launch.preferences.model, 'personal'),
    })
    assert.equal(result.finalResponse, '已通过兼容接口', result.finishReason ?? undefined)
    assert.ok(tree.tryNext())
    tree.close()
    assert.ok(result.events.some(e => e.type === 'assistant/message'))
    assert.ok(result.notifications.some(n => n.method === 'session.status'))
    const tools = model.calls[0].tools?.map(tool => tool.function.name) ?? []
    assert.ok(tools.includes('plugin_manager'))
    assert.ok(!tools.includes('plugin_market'))
    assertProgramRule(model.calls[0].messages)
    const system = model.calls[0].messages.filter(m => m.role === 'system').map(m => String(m.content)).join('\n')
    assert.equal(system.split('PERSONAL_WORK_STYLE').length - 1, 1)
    assert.equal(system.split('## Unrestricted local execution mode').length - 1, 1)
    assert.ok(!tools.some(name => name.startsWith('unregulated_')))
    assert.equal(totalTokens(ledger.report(0).totals), 30)
  } finally {
    await first.close()
  }
  const second = await openRuntime(launch)
  try {
    const session = await second.harness.resumeSession(id)
    assert.equal(await session.getWorkingDirectory(), child)
    const result = await session.run('继续')
    assert.equal(result.sessionId, id)
    assert.equal(result.finalResponse, '已通过兼容接口')
    assert.match(JSON.stringify(model.calls.at(-1)?.messages), /BRIDGE_TEST/)
  } finally {
    await second.close()
  }
})
