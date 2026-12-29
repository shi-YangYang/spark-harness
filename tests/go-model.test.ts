import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { modelGateway } from '../src/sdk/gateway.ts'
import { openSparkHarness } from '../src/sdk/index.ts'
import { GO_BASE_URL, GO_DEFAULT_MODEL } from '../src/shared/model-endpoint.ts'
import { profile } from '../src/studio/profile.ts'
import { studioModel, studioSettings } from '../src/studio/settings.ts'
import { startProvider } from './provider.ts'

function desktop(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'spark-desktop-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, '.dsh/profiles/desktop')
  mkdirSync(dir, { recursive: true })
  const patch = join(dir, 'cordis.patch.yml')
  const refs = join(home, '.dsh/.credentials.yaml')
  const source = [
    '- id: agent-default-model',
    '  config: { provider: opencode-go, model: deepseek-v4.1-flash, reasoningEffort: max }',
    '- id: unrelated',
    '  config: !!js process.exit(99)',
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      opencode-go:',
    '        apiKeyEnv: OPENCODE_GO_API_KEY',
    '        baseURL: https://not-go.invalid',
    '        models:',
    '          - { id: deepseek-v4.1-flash, contextWindow: 900000, maxTokens: 16000, input: [text, image] }',
  ].join('\n')
  const secret = 'version: 1\nrefs: { OPENCODE_GO_API_KEY: fixture-go, OTHER: fixture-unrelated }\n'
  writeFileSync(patch, source)
  writeFileSync(refs, secret, { mode: 0o600 })
  return { home, patch, refs, source, secret, env: { HOME: home } }
}

test('desktop Go route uses a fixed destination and one literal reference; overrides do not share keys', t => {
  const { home, patch, refs, source, secret, env } = desktop(t)
  const route = studioModel({ ...env, SPARK_API_KEY: 'old-local' })
  assert.deepEqual(route, {
    model: 'deepseek-v4.1-flash', baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    effort: 'max', maxTokens: 16000, contextWindow: 900000, vision: true,
    key: 'fixture-go', source: 'dsh',
  })
  const settings = studioSettings(home, env, route)
  const overlay = profile(home, 'http://127.0.0.1:1', settings, 'http://127.0.0.1:2/v1', undefined, route.source)
  assert.doesNotMatch(JSON.stringify({ settings, overlay }), /fixture-|not-go|old-local|OPENCODE_GO_API_KEY/)
  assert.equal(readFileSync(patch, 'utf8'), source)
  assert.equal(readFileSync(refs, 'utf8'), secret)
  assert.equal(studioModel({ ...env, OPENCODE_GO_API_KEY: 'go-env' }).key, 'go-env')
  const custom = { ...env, SPARK_BASE_URL: GO_BASE_URL + '/other', OPENCODE_GO_API_KEY: 'go-env' }
  assert.throws(() => studioModel(custom), /SPARK_MODEL/)
  assert.equal(studioModel({ ...custom, SPARK_MODEL: 'custom' }).key, '')
  assert.equal(studioModel({ ...custom, SPARK_MODEL: 'custom', SPARK_API_KEY: 'custom-key' }).key, 'custom-key')
  writeFileSync(patch, source.replaceAll(GO_DEFAULT_MODEL, 'another-go-model'))
  assert.equal(studioModel(env).model, 'another-go-model')
  for (const row of [source.replace('opencode-go', 'other'), source.replace('OPENCODE_GO_API_KEY', 'OTHER')]) {
    writeFileSync(patch, row)
    assert.equal(studioModel(env).source, 'missing')
  }
  writeFileSync(patch, source)
  for (const row of [secret.replace('fixture-go', '!!js process.exit(99)'), 'refs: { broken: [']) {
    writeFileSync(refs, row)
    assert.equal(studioModel(env).key, '')
  }
  assert.equal(studioModel({}).model, GO_DEFAULT_MODEL)
  assert.equal(studioModel({ SPARK_API_KEY: 'old-local' }).source, 'missing')
})

test('studio only omits the launch provider when personal Go has no key', t => {
  const { home, env } = desktop(t)
  function advertised(input: NodeJS.ProcessEnv) {
    const route = studioModel(input)
    const settings = studioSettings(home, input, route)
    const overlay = profile(home, 'http://127.0.0.1:1', settings, 'http://127.0.0.1:2/v1', undefined, route.source)
    return overlay.some(row => 'insert' in row && row.insert?.some(plugin => plugin.id === 'spark-model'))
  }
  assert.equal(advertised({}), false)
  assert.equal(advertised(env), true)
  assert.equal(advertised({ OPENCODE_GO_API_KEY: 'fixture-env' }), true)
  assert.equal(advertised({ SPARK_BASE_URL: 'http://127.0.0.1:3/v1', SPARK_MODEL: GO_DEFAULT_MODEL }), true)
})

test('missing Go key stays offline; transport rejects upstream errors without echoing or crossing routes', async t => {
  const local = fetch
  const calls: Headers[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls.push(new Headers(init.headers))
    return new Response('upstream-private', { status: 401 })
  })
  const ask = async (base: string, key: string) => {
    const gateway = await modelGateway(base, key)
    try {
      assert.equal((await local(gateway.url + '/models', {
        headers: { authorization: 'Bearer ' + gateway.token },
      })).status, 403)
      const response = await local(gateway.url + '/chat/completions', {
        method: 'POST', body: '{}',
        headers: { authorization: 'Bearer ' + gateway.token, 'x-opencode-session': 'fixture-session' },
      })
      assert.equal(response.status, 401)
      return await response.text()
    } finally { gateway.close() }
  }
  assert.match(await ask(GO_BASE_URL, ''), /OPENCODE_GO_API_KEY/)
  assert.equal(calls.length, 0)
  const denied = await ask(GO_BASE_URL, 'fixture-go')
  assert.match(denied, /鉴权失败/)
  assert.doesNotMatch(denied, /upstream-private|fixture-go/)
  await ask('https://custom.invalid/v1', 'fixture-custom')
  assert.equal(calls[1].get('authorization'), 'Bearer fixture-custom')
  assert.equal(calls[1].has('x-opencode-session'), false)
  assert.equal(calls[1].has('user-agent'), false)
})

test('SDK sends Go-compatible turns with stable session attribution through the parent-only gateway',
  { timeout: 90_000 }, async t => {
    const { home, env } = desktop(t)
    const route = studioModel(env)
    const preferences = studioSettings(home, env, route)
    const provider = await startProvider(() => 'fixture-reply')
    t.after(() => provider.close())
    const local = fetch
    const calls: { url: string; headers: Headers; redirect?: RequestRedirect }[] = []
    t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
      calls.push({ url, headers: new Headers(init.headers), redirect: init.redirect })
      return local(provider.baseUrl + '/chat/completions', init)
    })
    const runtime = await openSparkHarness({ home: join(home, 'sdk'), preferences, key: route.key })
    try {
      assert.doesNotMatch(JSON.stringify(runtime.harness.client.options.env), /fixture-go/)
      const first = runtime.harness.session(randomUUID())
      const second = runtime.harness.session(randomUUID())
      for (const session of [first, first, second]) {
        const result = await session.run('reply briefly')
        assert.equal(result.finalResponse, 'fixture-reply', result.finishReason ?? undefined)
      }
      assert.equal(calls.length, 3)
      for (const { url, headers, redirect } of calls) {
        assert.equal(url, GO_BASE_URL + '/chat/completions')
        assert.equal(redirect, 'error')
        assert.equal(headers.get('authorization'), 'Bearer fixture-go')
        assert.match(headers.get('user-agent')!, /^spark-harness\//)
        assert.ok(headers.get('x-opencode-session'))
      }
      const ids = calls.map(call => call.headers.get('x-opencode-session'))
      assert.equal(ids[0], ids[1])
      assert.notEqual(ids[0], ids[2])
      assert.equal(provider.calls[0].model, GO_DEFAULT_MODEL)
      assert.equal(Reflect.get(provider.calls[0], 'reasoning_effort'), 'max')
    } finally { await runtime.close() }
  })
