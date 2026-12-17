import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { GO_BASE_URL, GO_DEFAULT_MODEL } from '../src/shared/model-endpoint.ts'
import type { ModelApiState } from '../src/shared/studio.ts'
import { startStudio } from '../src/studio/index.ts'
import { createModelApi } from '../src/studio/model-api.ts'

async function launch(home: string, model?: string) {
  const app = await startStudio({
    home, relay: 'http://127.0.0.1:1', port: 0,
    env: { HOME: home, SPARK_MODEL: model, OPENCODE_GO_API_KEY: 'fixture-launch-secret' },
  })
  const origin = new URL(app.url).origin
  const login = await fetch(app.url, { redirect: 'manual' })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  async function post(method: string, data: unknown, status = 200, headers = {}) {
    const response = await fetch(origin + '/spark/' + method, {
      method: 'POST', body: JSON.stringify(data),
      headers: { origin, cookie, 'content-type': 'application/json', 'x-spark-client': '1', ...headers },
    })
    const text = await response.text()
    assert.doesNotMatch(text, /fixture-|secret|Bearer|SPARK_ROUTE|apiKeyEnv|masked/i)
    assert.equal(response.status, status, method + ': ' + text.slice(0, 120))
    if (response.ok) return JSON.parse(text)
  }
  return { close: app.close, post }
}

test('model API follows the native default, separates credentials and restores routes on restart', { timeout: 90000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'spark-api-'))
  const custom = { kind: 'custom', baseUrl: 'http://127.0.0.1:2/v1', model: 'alpha' }
  const go = { kind: 'go', model: GO_DEFAULT_MODEL }
  const deepseek = { kind: 'deepseek', model: 'deepseek-flash' }
  let app = await launch(home)
  try {
    const { post } = app
    for (const path of ['modelApi', 'saveModelApi', 'clearModelKey']) {
      await post(path, {}, 401, { cookie: '' })
      await post(path, {}, 403, { origin: 'https://other.invalid' })
    }
    let view: ModelApiState = await post('modelApi', {})
    const save = async (input: object) => {
      view = await post('saveModelApi', { ifMatch: view.revision, ...input })
    }
    assert.deepEqual(view.current, { provider: 'spark-model', model: GO_DEFAULT_MODEL })
    assert.deepEqual(view.launch, { ...view.current, source: 'environment', go: true })
    assert.deepEqual(view.subscriptions.map(s => [s.kind, s.baseUrl, s.models, s.configured]), [
      ['go', GO_BASE_URL, [GO_DEFAULT_MODEL], false],
      ['deepseek', 'https://api.deepseek.com', ['deepseek-flash', 'deepseek-v4-pro'], false],
    ])
    const ifMatch = view.revision
    for (const invalid of [go, deepseek, custom, { ...deepseek, key: 'bad key' },
      { ...deepseek, model: 'other', key: 'fixture-reject-secret' }, { ...go, baseUrl: custom.baseUrl },
      { ...custom, baseUrl: 'http://remote.invalid', key: 'fixture-reject-secret' }]) {
      await post('saveModelApi', { ifMatch, ...invalid }, 400)
    }
    await post('clearModelKey', { ifMatch, provider: view.launch.provider }, 400)
    await save({ ...deepseek, key: 'fixture-official-secret' })
    assert.equal(view.current.model, 'deepseek-flash')
    assert.equal((await post('state', {})).model, view.current.model)
    await post('saveModelApi', { ifMatch, ...go, key: 'fixture-stale-secret' }, 409)
    await save({ ...go, key: 'fixture-go-secret' })
    assert.equal(view.current.provider, view.subscriptions[0].provider)
    await save({ ...deepseek, model: 'deepseek-v4-pro' })
    assert.equal(view.current.model, 'deepseek-v4-pro')
    await save({ kind: 'launch' })
    assert.equal(view.current.provider, view.launch.provider)
    await save({ ...custom, key: 'fixture-first-secret' })
    const first = view.current.provider
    const second = { ...custom, baseUrl: custom.baseUrl + '/second' }
    await post('saveModelApi', { ifMatch: view.revision, ...second }, 400)
    await save({ ...second, key: 'fixture-second-secret' })
    assert.notEqual(first, view.current.provider)
    await save({ ...custom, baseUrl: custom.baseUrl + '/', model: 'beta', key: 'fixture-rotated-secret' })
    assert.deepEqual(view.current, { provider: first, model: 'beta' })
    assert.equal(view.custom.length, 2)
    assert.deepEqual(view.custom[0].models, ['alpha', 'beta'])
    assert.equal(view.subscriptions.every(s => s.configured), true)
    await app.close()
    const file = join(home, 'native', '.credentials.yaml')
    const contents = readFileSync(file, 'utf8')
    assert.doesNotMatch(contents, /fixture-(launch|first|reject|stale)-secret/)
    assert.match(contents, /fixture-rotated-secret/)
    assert.doesNotMatch(readFileSync(join(home, 'native/profiles/web/cordis.patch.yml'), 'utf8'), /fixture-/)
    app = await launch(home)
    const restored: ModelApiState = await app.post('modelApi', {})
    assert.deepEqual(restored, { ...view, revision: restored.revision })
    const cleared: ModelApiState = await app.post('clearModelKey', { ifMatch: restored.revision, provider: first })
    assert.equal(cleared.custom[0].configured, false)
    assert.equal(cleared.custom[1].configured, true)
    assert.equal((await app.post('inspectRuntime', {})).model, 'missing')
    assert.doesNotMatch(readFileSync(file, 'utf8'), /fixture-rotated-secret/)
    await app.post('saveModelApi', { ifMatch: cleared.revision, ...custom }, 400)
    await app.post('saveModelApi', { ifMatch: cleared.revision, kind: 'launch' })
    assert.equal((await app.post('inspectRuntime', {})).model, 'configured')
    await app.close()
    app = await launch(home, 'deepseek-v4-pro')
    const followed: ModelApiState = await app.post('modelApi', {})
    assert.deepEqual(followed.current, { provider: 'spark-model', model: 'deepseek-v4-pro' })
    assert.equal((await app.post('inspectRuntime', {})).model, 'configured')
  } finally {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  }
})

// Failures between native services must leave an editable route, not a half-applied catalog.
test('managed routing binds each key to its endpoint and can recover a failed save', async t => {
  const db = new DatabaseSync(':memory:')
  const profiles = new Map<string, PiAiProviderProfile>()
  const records = new Map<string, CredentialRecord>()
  const cleanups: (() => void)[] = []
  t.after(() => { for (const cleanup of cleanups) cleanup(); db.close() })
  const launch = { provider: 'spark-model', model: GO_DEFAULT_MODEL, source: 'missing', go: true } as const
  let current: ModelApiState['current'] = launch
  let failure = ''
  const ctx = {
    on() {},
    effect(fn: () => () => void) { cleanups.push(fn()) },
    agentDefaultModel: {
      currentSelection: () => current,
      async saveSelection(next: typeof current) { if (failure !== 'selection') current = next },
    },
    credentials: {
      readRecord: async (key: string) => records.get(key),
      async modifyRecord(key: string, fn: () => Promise<CredentialRecord>) {
        if (failure === 'write') throw new Error('private credential failure')
        records.set(key, await fn())
      },
    },
    llm: {
      listProviders: () => [...profiles.keys()].map(id => ({ id })),
      listConfigurableProviders: () => [...profiles.keys()].map(provider => ({ provider, settingsNs: 'spark-harness' })),
    },
    piAiProviders: {
      register(id: string, profile: PiAiProviderProfile) {
        const withdraw = () => profiles.delete(id)
        withdraw.replace = (next: PiAiProviderProfile) => {
          if (failure === 'register') throw new Error('private registration failure')
          profiles.set(id, next)
        }
        withdraw.replace(profile)
        return withdraw
      },
    },
  } as unknown as Context
  const token = 'test-local-route'
  const api = await createModelApi(ctx, db, launch, token, () => {})
  const custom = { kind: 'custom', baseUrl: 'https://example.invalid/v1', model: 'first' } as const
  const initial = await api.state()
  await assert.rejects(api.save({ kind: 'launch', ifMatch: initial.revision }), { code: 'api_key_missing' })
  const saved = await api.save({ ...custom, ifMatch: initial.revision, key: 'fixture-custom' })
  const id = saved.current.provider
  const change = { ...custom, ifMatch: saved.revision, model: 'second', key: 'fixture-new' }
  for (failure of ['register', 'write']) {
    await assert.rejects(api.save(change), { code: failure === 'register' ? 'api_registration_failed' : 'api_write_failed' })
    assert.deepEqual(await api.state(), saved)
    assert.deepEqual(profiles.get(id)?.models?.map(m => m.id), ['first'])
    assert.equal(db.prepare('SELECT count(*) n FROM local_model_api').get()?.n, 1)
  }
  failure = 'selection'
  await assert.rejects(api.save(change), { code: 'api_selection_failed' })
  const ready = await api.state()
  assert.deepEqual(ready.current, saved.current)
  assert.deepEqual(ready.custom[0].models, ['first', 'second'])
  failure = ''
  const selected = await api.save({ ...custom, model: 'second', ifMatch: ready.revision })
  const go = await api.save({ kind: 'go', model: GO_DEFAULT_MODEL, ifMatch: selected.revision, key: 'fixture-go' })
  const official = await api.save({ kind: 'deepseek', model: 'deepseek-flash', ifMatch: go.revision, key: 'fixture-official' })
  const local = fetch
  const calls: { url: string; headers: Headers }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, headers: new Headers(init.headers) })
    return new Response('private upstream text', { status: 401 })
  })
  for (const provider of [go.current.provider, id, official.current.provider]) {
    const base = profiles.get(provider)!.baseURL!
    assert.equal(new URL(base).hostname, '127.0.0.1')
    const result = await local(base + '/chat/completions', {
      method: 'POST', body: '{}', headers: { authorization: 'Bearer ' + token, 'x-opencode-session': 'one-session' },
    })
    assert.equal(result.status, 401)
    assert.doesNotMatch(await result.text(), /fixture-|private/)
  }
  assert.deepEqual(calls.map(c => c.url), [GO_BASE_URL, custom.baseUrl, 'https://api.deepseek.com'].map(u => u + '/chat/completions'))
  assert.deepEqual(calls.map(c => c.headers.get('authorization')), ['Bearer fixture-go', 'Bearer fixture-new', 'Bearer fixture-official'])
  assert.deepEqual(calls.map(c => c.headers.get('x-opencode-session')), ['one-session', null, null])
  assert.match(calls[0].headers.get('user-agent')!, /^spark-harness\//)
})
