import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openDatabase } from '../src/shared/database.ts'
import { Unregulated } from '../src/studio/unregulated.ts'

const context = {
  session: { header: { cwd: '/work/{{model}}' } },
  modelSelection: { provider: 'spark-model', model: 'local-test' },
}
const brand = '你是 spark-harness 个人助手。'

test('personal prompt follows saved preferences at assembly without exposing them in registry previews', t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const mode = new Unregulated(db, '')
  const initial = mode.state()
  assert.equal(initial.enabled, false)
  assert.equal(initial.source, 'default')
  assert.ok(initial.prompt.trim())
  assert.equal(mode.personalPrompt(context), brand)
  const prompt = '工作区 {{cwd}}\n模型 {{provider}} / {{model}}\n示例 {{unknown}}'
  assert.deepEqual(mode.save({ enabled: true, prompt }), { enabled: true, prompt, source: 'local' })
  assert.equal(mode.personalPrompt({}), brand)
  assert.equal(mode.personalPrompt(context), brand + '\n工作区 /work/{{model}}\n模型 spark-model / local-test\n示例 { {unknown}}')
  mode.save({ enabled: false, prompt })
  assert.equal(mode.personalPrompt(context), brand)
  assert.deepEqual(mode.reset(), initial)
})

test('disabled overrides survive database reopen and reset follows the current launch environment', t => {
  const home = mkdtempSync(join(tmpdir(), 'spark-personal-'))
  const path = join(home, 'studio.sqlite')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const db = openDatabase(path)
  const preference = { enabled: false, prompt: '本机偏好' }
  try {
    const mode = new Unregulated(db, '环境设置')
    assert.equal(mode.personalPrompt(context), brand + '\n环境设置')
    mode.save(preference)
  } finally {
    db.close()
  }
  const reopened = openDatabase(path)
  try {
    const mode = new Unregulated(reopened, '新环境设置')
    assert.deepEqual(mode.state(), { ...preference, source: 'local' })
    assert.equal(mode.personalPrompt(context), brand)
    assert.deepEqual(mode.reset(), { enabled: true, prompt: '新环境设置', source: 'environment' })
    assert.equal(mode.personalPrompt(context), brand + '\n新环境设置')
  } finally {
    reopened.close()
  }
})
