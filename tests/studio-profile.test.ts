import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { profile, seedProfile } from '../src/studio/profile.ts'
import { studioSettings } from '../src/studio/settings.ts'

function directory(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'spark-profile-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}

test('studio rejects insecure model URLs and invalid workspace paths before launch', t => {
  const home = directory(t)
  for (const url of ['http://remote.example/v1', 'https://user:pass@model.example/v1', 'https://model.example/?key=foo']) {
    assert.throws(() => studioSettings(home, { SPARK_BASE_URL: url }), { code: 'invalid_model_url' })
  }
  assert.throws(() => studioSettings(home, { SPARK_WORKSPACE: join(home, 'missing') }), { code: 'invalid_workspace' })
  assert.throws(() => studioSettings(home, { SPARK_WORKSPACE: '.' }), { code: 'invalid_workspace' })
  assert.equal(existsSync(join(home, 'workspace')), false)
})

test('native presets keep workspace tools; editable settings and peer input stay separate from private data', t => {
  const home = directory(t)
  const native = join(home, 'native')
  seedProfile(native)
  const file = join(native, 'profiles', 'web', 'cordis.patch.yml')
  const seed = readFileSync(file, 'utf8')
  assert.match(seed, /tool-bash/)
  assert.match(seed, /tool-fs/)
  assert.doesNotMatch(seed, /tool-plugin-(?:manager|market)|深度求索/)
  const user = '\n- id: llm-pi-ai\n  config: { providers: {} }\n'
  appendFileSync(file, user)
  seedProfile(native)
  assert.equal(readFileSync(file, 'utf8'), seed + user)
  assert.ok(Array.isArray(parseEntryYaml(seed + user)))

  const settings = studioSettings(home, {
    SPARK_MODEL: 'spark-stub', SPARK_BASE_URL: 'https://models.example/v1',
    SPARK_PERSONA: 'PRIVATE_PERSONA', SPARK_API_KEY: 'PRIVATE_KEY',
  })
  const gateway = 'http://127.0.0.1:23456/v1'
  const overlay = profile(home, 'http://127.0.0.1:4311', settings, gateway)
  assert.doesNotMatch(JSON.stringify(overlay), /models\.example|PRIVATE_PERSONA|PRIVATE_KEY/)
  assert.ok(!overlay.some(row => row.id === 'llm-pi-ai' || row.id === 'agent-default-model'))
  const target = overlay.find(row => 'insert' in row && row.insert)
  assert.ok(target && 'insert' in target && target.insert)
  const team = target.insert.find(row => row.id === 'spark-harness')!
  assert.ok(team.config && 'peer' in team.config)
  assert.equal(team.config.peer.baseUrl, gateway)
  assert.equal(team.config.peer.model, 'spark-stub')
  assert.equal(team.config.peer.workspace, '')
  assert.equal(team.config.peer.personaEnabled, false)
})
