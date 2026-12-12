import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { openSparkHarness } from '../src/sdk/index.ts'
import { openRuntime } from '../src/sdk/runtime.ts'
import { UsageLedger } from '../src/plugins/usage.ts'
import { totalTokens } from '../src/plugins/vendor/token/shared/model.ts'
import { startProvider } from './provider.ts'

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

test('native SDK: initialization, commands, session tree, model turn, usage and persisted resume', { timeout: 150000 }, async t => {
  const { model, ledger, launch } = await environment(t)
  const id = randomUUID()
  const { workspace } = launch.preferences
  const child = join(workspace, 'nested')
  mkdirSync(child)
  const first = await openRuntime(launch)
  try {
    await first.harness.start()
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
    assert.match(JSON.stringify(model.calls[0].messages), /PERSONAL_WORK_STYLE/)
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

test('peer SDK: fresh working directory, no commands, tools, private workspace, profile or style', { timeout: 90000 }, async t => {
  const { model, ledger, launch } = await environment(t)
  const runtime = await openRuntime({ ...launch, peer: true })
  try {
    const result = await runtime.harness.run('来自 @amy 的好友消息：/plan', {
      onNotification: ledger.observe(launch.preferences.model, 'peer'),
    })
    assert.equal(result.finalResponse, '已通过兼容接口')
    assert.equal(model.calls.length, 1)
    assert.ok(!model.calls[0].tools?.length)
    const prompt = JSON.stringify(model.calls[0].messages)
    assert.doesNotMatch(prompt, /PERSONAL_WORK_STYLE/)
    assert.equal(prompt.includes(launch.preferences.workspace), false)
    assert.match(prompt, /@amy/)
    assert.equal(ledger.report(0).totals.requests, 1)
  } finally {
    await runtime.close()
  }
})
