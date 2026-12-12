import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { openDatabase } from '../src/shared/database.ts'
import { Settings } from '../src/studio/settings.ts'
import { Personal } from '../src/studio/personal.ts'
import { Turn } from '../src/studio/turn.ts'
import { startProvider } from './provider.ts'

function directory(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'spark-personal-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('studio settings: credentials never persist or cross model routes, invalid workspaces are rejected', t => {
  const home = directory(t)
  const db = openDatabase(':memory:')
  const env = { SPARK_API_KEY: 'secret-1', SPARK_BASE_URL: 'https://models.example/v1/' }
  const settings = new Settings(db, home, env)
  const initial = settings.preferences
  assert.equal(settings.key, env.SPARK_API_KEY)
  settings.save({ ...initial, model: 'test', apiKey: 'secret-2' })
  assert.equal(settings.key, 'secret-2')
  assert.doesNotMatch(String(db.prepare('SELECT value FROM settings').get()?.value), /secret|apiKey/)
  assert.throws(() => settings.save({ ...initial, baseUrl: 'http://remote.example/v1' }), /HTTPS/)
  assert.throws(() => settings.save({ ...initial, workspace: join(home, 'missing') }), /工作区/)
  assert.throws(() => settings.save({ ...initial, workspace: '.' }), /工作区/)
  assert.equal(settings.key, 'secret-2')
  settings.save({ ...initial, baseUrl: 'https://models.example/other' })
  assert.equal(settings.key, '')
  assert.equal(new Settings(db, home, env).key, '')
  db.close()
})

test('studio approvals: one explicit grant, no stale approval, fail closed on stop', async () => {
  const turn = new Turn('local', () => {})
  const question = { sessionId: 'local', toolName: 'example' }
  const first = turn.approval(question)
  const { id } = turn.progress.interactions[0]
  const answer = { outcome: 'allowed-once' } as const
  assert.throws(() => turn.interact({ id, answer: { cancelled: true } }), /不匹配/)
  turn.interact({ id, answer })
  assert.deepEqual(await first, answer)
  assert.throws(() => turn.interact({ id, answer }), /失效/)
  const second = turn.approval(question)
  turn.abort.abort()
  assert.deepEqual(await second, { outcome: 'rejected' })
  assert.deepEqual(turn.progress.interactions, [])
})

async function until(ready: () => boolean) {
  const end = Date.now() + 45000
  while (!ready()) {
    if (Date.now() >= end) assert.fail('Timed out waiting for studio state')
    await wait(30)
  }
}

test('studio: actual SDK question, local transcript, restart and cancellation release the session', { timeout: 135000 }, async t => {
  const home = directory(t)
  const workspace = join(home, 'own')
  mkdirSync(workspace)
  let ask = true
  const provider = await startProvider(() => {
    if (!ask) return '已确认'
    ask = false
    return { tool: 'ask_user_question', args: {
      questions: [{ id: 'city', question: '我的位置？', options: [{ label: '上海' }, { label: '杭州' }] }],
    } }
  })
  const env = { SPARK_WORKSPACE: workspace, SPARK_MODEL: 'local-test', SPARK_BASE_URL: provider.baseUrl }
  const dbPath = join(home, 'studio.sqlite')
  let db = openDatabase(dbPath)
  let studio = new Personal(db, home, env, () => {})
  try {
    const { sessionId } = studio.run({ text: 'PERSIST_TEST' })
    assert.throws(() => studio.run({ text: 'busy' }), /先完成/)
    await until(() => !studio.active || studio.active.interactions.length > 0)
    const prompt = studio.active?.interactions[0]
    assert.equal(prompt?.kind, 'question', JSON.stringify(studio.history.entries(sessionId)))
    assert.throws(() => studio.interact({ id: prompt.id, answer: { answers: [{ id: 'city', selected: ['错误'] }] } }), /不匹配/)
    studio.interact({ id: prompt.id, answer: { answers: [{ id: 'city', selected: ['杭州'] }] } })
    await until(() => !studio.active)
    assert.match(JSON.stringify(provider.calls.at(-1)?.messages), /杭州/)
    assert.equal(studio.history.entries(sessionId).at(-1)?.text, '已确认')
    await studio.close()
    db.close()

    db = openDatabase(dbPath)
    studio = new Personal(db, home, env, () => {})
    assert.equal(studio.history.sessions()[0].workspace, workspace)
    assert.equal(studio.history.entries(sessionId).length, 2)
    ask = true
    studio.run({ sessionId, text: '再问我一次' })
    await until(() => !studio.active || studio.active.interactions.length > 0)
    assert.ok(studio.active?.interactions.length)
    assert.match(JSON.stringify(provider.calls.at(-1)?.messages), /PERSIST_TEST/)
    await studio.stop(sessionId)
    assert.equal(studio.active, null)
    assert.equal(studio.history.entries(sessionId).at(-1)?.text, '已停止')
    assert.ok(studio.usage.report(0).totals.requests >= 3)
  } finally {
    await studio.close()
    db.close()
    provider.close()
  }
})
