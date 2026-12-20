import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { fetchModelIds, testCompletion } from '../src/sdk/model-probe.ts'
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
    for (const path of ['modelApi', 'checkModel', 'saveModelApi', 'clearModelKey']) {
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
    for (const target of [
      { kind: 'launch', baseUrl: custom.baseUrl }, { kind: 'launch', key: 'fixture-injected' },
      { kind: 'go', baseUrl: custom.baseUrl }, { kind: 'custom', baseUrl: 'http://example.invalid/v1', key: 'fixture-wrong' },
      { kind: 'deepseek' }, { kind: 'custom', baseUrl: custom.baseUrl },
    ]) await post('checkModel', { target, action: 'list', ifMatch }, 400)
    await post('checkModel', { target: { kind: 'launch' }, action: 'test', model: '', ifMatch }, 400)
    await post('checkModel', { target: { kind: 'launch' }, action: 'list', model: 'not-a-test', ifMatch }, 400)
    await post('clearModelKey', { ifMatch, provider: view.launch.provider }, 400)
    await save({ ...deepseek, key: 'fixture-official-secret' })
    assert.equal(view.current.model, 'deepseek-flash')
    assert.equal((await post('state', {})).model, view.current.model)
    await post('saveModelApi', { ifMatch, ...go, key: 'fixture-stale-secret' }, 409)
    await post('checkModel', { target: { kind: 'launch' }, action: 'test', model: 'stale', ifMatch }, 409)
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
    assert.equal(cleared.modelNeedsSetup, true)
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
  const listed = 'other-subscription-model'
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, headers: new Headers(init.headers) })
    if (init.method === 'GET') return Response.json({ data: [{ id: listed }, { id: new Headers(init.headers).get('authorization')!.slice(7) }] })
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
  const ifMatch = official.revision
  const target = { kind: 'deepseek' } as const
  assert.deepEqual(await api.checkModel({ action: 'list', ifMatch, target }), { models: [listed] })
  assert.equal(calls.at(-1)!.url, 'https://api.deepseek.com/models')
  assert.equal(calls.at(-1)!.headers.get('authorization'), 'Bearer fixture-official')
  assert.deepEqual(await api.state(), official)
  const changeModel = { ifMatch, ...target, model: listed }
  await assert.rejects(api.save({ ...changeModel, key: 'fixture-another-key' }), { code: 'unknown_model' })
  await assert.rejects(api.save({ ...changeModel, kind: 'go' }), { code: 'unknown_model' })
  const changed = await api.save(changeModel)
  assert.equal(changed.current.model, listed)
  assert.ok(changed.subscriptions[1].models.includes(listed))
  assert.deepEqual(await api.checkModel({ action: 'list', ifMatch: changed.revision,
    target: { kind: 'custom', baseUrl: custom.baseUrl, key: 'fixture-new-draft' } }), { models: [listed] })
  assert.equal(calls.at(-1)!.url, custom.baseUrl + '/models')
  assert.equal(calls.at(-1)!.headers.get('authorization'), 'Bearer fixture-new-draft')
  // A manually configured endpoint can coincide with Go without inheriting
  // its account, model capabilities or the managed launch namespace.
  const colocated = await api.save({ kind: 'custom', baseUrl: GO_BASE_URL, model: GO_DEFAULT_MODEL,
    key: 'fixture-independent', ifMatch: changed.revision })
  assert.notEqual(colocated.current.provider, go.current.provider)
  assert.deepEqual(profiles.get(colocated.current.provider)!.models![0].input, ['text'])
  current = { provider: 'spark-launch-local', model: 'external' }
  assert.equal(api.configuredModel(), 'external')
  current = { provider: 'spark-launch-' + 'a'.repeat(64), model: 'old-launch-choice' }
  assert.equal(api.configuredModel(), '')
})

test('the launcher lists and tests through its fixed Go route; only explicit selection survives restart',
  { timeout: 90000 }, async t => {
    const home = mkdtempSync(join(tmpdir(), 'spark-model-list-'))
    const local = fetch
    const calls: { url: string; auth: string | null; method?: string; body?: unknown }[] = []
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      if (new URL(url).hostname === '127.0.0.1') return local(url, init)
      const body = init.body && await new Response(init.body).json()
      calls.push({ url, auth: new Headers(init.headers).get('authorization'), method: init.method, body })
      assert.equal(init.redirect, 'error')
      if (init.method === 'GET') return Response.json({
        data: [{ id: 'inference-a', type: 'chat' }, { id: 'inference-a' }, { id: 'image-a', type: 'image' },
          { id: 'fixture-launch-secret' }, { id: '' }, { id: 42 }, { id: 'inference-b' }],
      })
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'fixture-private' } }] })
    })
    let app = await launch(home)
    try {
      const state: ModelApiState = await app.post('modelApi', {})
      const model = 'inference-b'
      const target = { kind: 'launch' }
      const input = { ifMatch: state.revision, target }
      assert.equal(calls.length, 0)
      await app.post('saveModelApi', { ...target, model, ifMatch: state.revision }, 400)
      assert.deepEqual(await app.post('checkModel', { ...input, action: 'list' }), { models: ['inference-a', model] })
      assert.equal(calls.length, 1)
      assert.deepEqual(await app.post('checkModel', { ...input, action: 'test', model }), { ok: true })
      assert.deepEqual(calls, [
        { method: 'GET', url: 'https://opencode.ai/inference/go/v1/models', auth: 'Bearer fixture-launch-secret', body: undefined },
        { method: 'POST', url: GO_BASE_URL + '/chat/completions', auth: 'Bearer fixture-launch-secret',
          body: { model, messages: [{ role: 'user', content: 'Reply OK' }], max_tokens: 8, stream: false } },
      ])
      assert.deepEqual(await app.post('modelApi', {}), state)
      const next: ModelApiState = await app.post('saveModelApi', { ...target, ifMatch: state.revision, model })
      assert.deepEqual(next.launch.additional, { provider: next.current.provider, models: [model] })
      assert.equal(next.current.model, model)
      assert.equal(next.modelNeedsSetup, undefined)
      assert.equal(next.subscriptions[0].configured, false)
      await app.post('clearModelKey', { provider: next.current.provider, ifMatch: next.revision }, 400)
      await app.close()
      app = await launch(home)
      const restored: ModelApiState = await app.post('modelApi', {})
      assert.deepEqual(restored, { ...next, revision: restored.revision })
      assert.equal((await app.post('inspectRuntime', {})).model, 'configured')
      const original = await app.post('saveModelApi', { ...target, ifMatch: restored.revision })
      assert.deepEqual(original.current, state.current)
      assert.equal(calls.length, 2)
    } finally {
      await app.close()
      rmSync(home, { force: true, recursive: true })
    }
  })

test('a malformed response, error page or failed request cannot pass a connection test or leak private details', async t => {
  const target = { baseUrl: 'https://models.invalid/v1', key: 'fixture-key' }
  const queue = [
    Response.json({ data: [] }), Response.json({ error: 'fixture-private', data: [] }),
    Response.json({ choices: [] }), Response.json({ choices: [{ message: { role: 'assistant', content: '' } }] }),
    Response.json({ error: 'fixture-private', choices: [{ message: { role: 'assistant', content: 'OK' } }] }),
    new Response('x'.repeat(128 * 1024 + 1)), new Response('<html>fixture-private</html>'),
    ...[401, 402, 404, 429, 504].map(status => new Response('fixture-private', { status })),
  ]
  t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal)
    return queue.shift()
  })
  assert.deepEqual(await fetchModelIds(target), [])
  await assert.rejects(fetchModelIds(target), { code: 'model_response' })
  for (const code of [...Array(5).fill('model_response'), 'model_auth', 'model_balance', 'model_unsupported',
    'model_limited', 'model_timeout']) {
    await assert.rejects(testCompletion(target, 'model'), { code, message: /^(?!.*fixture-).+/ })
  }
  assert.equal(queue.length, 0)
})
