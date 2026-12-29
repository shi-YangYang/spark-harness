import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRelay } from '../src/relay/index.ts'
import { connectMobile } from '../src/shared/mobile-client.ts'
import { GO_BASE_URL, GO_DEFAULT_MODEL } from '../src/shared/model-endpoint.ts'
import type { StudioApi } from '../src/shared/studio.ts'
import { TeamClient } from '../src/shared/team.ts'
import { startStudio } from '../src/studio/index.ts'
import { startProvider } from './provider.ts'
import { adminAuthorization, adminPassword, createAccount, loginPhone } from './team-account.ts'

async function launch(home: string, relay: string, overrides?: NodeJS.ProcessEnv) {
  const app = await startStudio({ home, relay, port: 0, env: { HOME: home, ...overrides } })
  const origin = new URL(app.url).origin
  const cookie = (await fetch(app.url, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]
  async function request(method: string, data: unknown) {
    return fetch(origin + '/spark/' + method, {
      method: 'POST', body: JSON.stringify(data),
      headers: { origin, cookie, 'content-type': 'application/json', 'x-spark-client': '1' },
    })
  }
  async function post<K extends keyof StudioApi>(method: K, data: StudioApi[K][0]): Promise<StudioApi[K][1]> {
    const response = await request(method, data)
    const text = await response.text()
    assert.doesNotMatch(text, /fixture-|Bearer|SPARK_ROUTE|apiKeyEnv/)
    assert.equal(response.status, 200, method + ': ' + text.slice(0, 120))
    return JSON.parse(text)
  }
  return { close: app.close, post, request }
}

test('official default: live Studio, relay login, activation, streamed tools and persistent per-session routes',
  { timeout: 90000 }, async t => {
    const home = mkdtempSync(join(tmpdir(), 'spark-official-studio-'))
    const relay = createRelay({ database: ':memory:', adminPassword }).listen(0, '127.0.0.1')
    let statusReads = 0
    let legacy = true
    let events: ServerResponse | undefined
    const sessions: (string | string[] | undefined)[] = []
    relay.prependListener('request', (req, res) => {
      if (req.url === '/v1/events') events = res
      if (req.url === '/v1/official') {
        statusReads++
        if (legacy) req.url = '/v1/not-supported'
      }
      if (req.url === '/v1/official/chat/completions') sessions.push(req.headers['x-opencode-session'])
    })
    await once(relay, 'listening')
    const origin = 'http://127.0.0.1:' + (relay.address() as AddressInfo).port
    const note = randomUUID()
    const model = await startProvider(call => {
      if (JSON.stringify(call.messages).includes('Generate the session title')) return '读便签'
      // A rejected read gives a real tool result without a browser granting an approval.
      if (call.stream && !call.messages.some(m => m.role === 'tool')) return { tool: 'read', args: { file_path: '../note.txt' } }
      return '已处理'
    })
    t.after(async () => {
      model.close()
      await relay[Symbol.asyncDispose]()
      rmSync(home, { recursive: true, force: true })
    })
    const local = globalThis.fetch
    const headers: Headers[] = []
    const upstream = Promise.withResolvers<AbortSignal>()
    let block = false
    let failure = 0
    t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
      if (String(url).startsWith('http://127.0.0.1:')) return local(url, init)
      assert.equal(url, GO_BASE_URL + '/chat/completions')
      headers.push(new Headers(init.headers))
      if (failure) return Promise.resolve(new Response('fixture-private-upstream', { status: failure }))
      if (block) {
        upstream.resolve(init.signal!)
        return new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('closed'))))
      }
      return local(model.baseUrl + '/chat/completions', init)
    })

    // A working personal DSH configuration must not outrank the new factory default.
    const desktop = join(home, '.dsh/profiles/desktop')
    mkdirSync(desktop, { recursive: true })
    writeFileSync(join(desktop, 'cordis.patch.yml'), [
      '- id: agent-default-model', '  config: { provider: opencode-go, model: personal-model }',
      '- id: llm-pi-ai', '  config: { providers: { opencode-go: { apiKeyEnv: OPENCODE_GO_API_KEY } } }',
    ].join('\n'))
    writeFileSync(join(home, '.dsh/.credentials.yaml'), 'version: 1\nrefs: { OPENCODE_GO_API_KEY: fixture-personal }\n')
    let studio = await launch(home, origin)
    try {
      const { post } = studio
      writeFileSync(join(home, 'note.txt'), note)
      const current = { provider: 'spark-official', model: GO_DEFAULT_MODEL }
      const first = await post('modelApi', {})
      assert.deepEqual(first.current, current)
      assert.equal(first.official.status, 'signed-out')
      assert.equal(first.launch.source, 'dsh')
      assert.equal(first.launch.model, 'personal-model')
      assert.equal(first.modelNeedsSetup, true)
      assert.equal(statusReads, 0)
      const user = { handle: 'member', password: randomUUID() }
      await createAccount(origin, { ...user, displayName: '成员' })
      await post('login', user)
      const probe = { action: 'test', target: { kind: 'official' }, model: GO_DEFAULT_MODEL } as const
      const unsupported = await post('modelApi', {})
      assert.equal(unsupported.official.status, 'unavailable')
      assert.equal((await studio.request('checkModel', { ...probe, ifMatch: unsupported.revision })).status, 502)
      // After a relay upgrade, the previous stream has missed all intervening changes.
      await t.waitFor(async () => assert.equal((await post('state', {})).team.status, 'online'))
      assert.ok(events)
      events.end()
      legacy = false
      await t.waitFor(async () => assert.equal((await post('state', {})).officialStatus, 'missing'), { timeout: 5000 })
      const before = await post('modelApi', {})
      assert.equal(before.official.status, 'missing')
      assert.equal((await post('inspectRuntime', {})).model, 'missing')
      assert.equal((await studio.request('checkModel', { ...probe, ifMatch: before.revision })).status, 503)
      assert.equal(sessions.length, 0)
      const phone = new TeamClient(origin, (await loginPhone(origin, user)).token)
      const computers = async () => (await phone.mobile.computers()).computers
      await t.waitFor(async () => assert.equal((await computers()).length, 1), { timeout: 10000 })
      const link = await connectMobile(phone, (await computers())[0].id)
      const count = statusReads
      const overview = await link.call({ action: 'overview' })
      assert.equal(overview.action, 'overview')
      assert.equal(overview.models[0].id, overview.defaultModelId)
      assert.equal(overview.models[0].name, 'spark订阅 · ' + current.model)
      assert.equal(overview.models[0].vision, true)
      await link.call({ action: 'overview' })
      assert.equal((await post('state', {})).modelNeedsSetup, true)
      assert.equal(statusReads, count)
      assert.equal(headers.length, 0)

      // Do not refresh the model settings between admin activation and the first real turn.
      const applied = await local(origin + '/v1/admin/official', {
        method: 'PUT', headers: { authorization: adminAuthorization(adminPassword), 'if-match': '"initial"', 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'fixture-admin-only' }),
      })
      assert.equal(applied.status, 200)
      await t.waitFor(async () => {
        const state = await post('state', {})
        assert.equal(state.officialStatus, 'configured')
        assert.equal(state.modelNeedsSetup, undefined)
      })
      assert.equal(statusReads, count + 1)
      assert.equal(sessions.length, 0)
      assert.equal(headers.length, 0)
      const workspaceId = overview.defaultWorkspaceId!
      const created = await link.call({ action: 'create', workspaceId })
      assert.equal(created.action, 'create')
      const target = { workspaceId, sessionId: created.session.id }
      async function turn(text: string) {
        assert.equal((await link.call({ action: 'send', ...target, text })).action, 'send')
        await t.waitFor(async () => {
          const latest = await link.call({ action: 'history', ...target, limit: 1, officialFailures: true })
          assert.equal(latest.action, 'history')
          assert.equal(latest.session.running, false)
          assert.equal(latest.session.outcome, 'completed')
          assert.equal(latest.session.officialFailure, undefined)
          assert.equal(latest.messages.at(-1)?.text, '已处理')
        }, { interval: 60, timeout: 12000 })
      }
      await turn('读取便签')
      assert.equal((await post('state', {})).modelNeedsSetup, undefined)
      const ready = await post('modelApi', {})
      assert.equal(ready.official.status, 'configured')
      const personal = await post('saveModelApi', { ifMatch: ready.revision, kind: 'launch' })
      assert.equal(personal.current.model, 'personal-model')
      await turn('仍然使用原有模型')
      const real = model.calls.map((call, i) => ({ call, headers: headers[i] }))
        .filter(({ call }) => call.stream && !JSON.stringify(call.messages).includes('Generate the session title'))
      assert.equal(real.length, 3)
      assert.ok(real[0].call.tools?.some(tool => tool.function.name === 'read'))
      assert.ok(real[1].call.messages.some(m => m.role === 'tool' && JSON.stringify(m.content).includes('手机回合不允许')))
      assert.ok(!JSON.stringify(model.calls).includes(note))
      assert.equal(new Set(real.map(({ headers }) => headers.get('x-opencode-session'))).size, 1)
      assert.ok(sessions.some(id => typeof id === 'string' && /^[\w-]{43}$/.test(id)))
      assert.ok(model.calls.every(call => call.model === current.model))
      assert.ok(headers.every(header => header.get('authorization') === 'Bearer fixture-admin-only'))

      // The current default is personal. This existing session still runs the official route.
      failure = 402
      assert.equal((await link.call({ action: 'send', ...target, text: '查看余额不足的回合' })).action, 'send')
      const history = { action: 'history', ...target } as const
      const legacyPage = await t.waitFor(async () => {
        const page = await link.call(history)
        assert.equal(page.action, 'history')
        assert.equal(page.session.outcome, 'failed')
        return page
      }, { interval: 60, timeout: 12000 })
      assert.equal('officialFailure' in legacyPage.session, false)
      const page = await link.call({ ...history, officialFailures: true })
      assert.deepEqual(page, { ...legacyPage, session: { ...legacyPage.session, officialFailure: 'balance' } })
      assert.doesNotMatch(JSON.stringify(page), /fixture-|SPARK_OFFICIAL|额度不足，请联系管理员/)
      const delta = await link.call({ ...history, officialFailures: true, after: legacyPage.messages.at(-1)!.index })
      assert.deepEqual(delta, { ...page, messages: [] })
      failure = 0
      await turn('继续使用「spark订阅」')
      await link.disconnect()
      const selected = await post('saveModelApi', { ifMatch: personal.revision, kind: 'official', model: GO_DEFAULT_MODEL })
      assert.deepEqual(selected.current, current)
      const check = { ...probe, ifMatch: selected.revision }
      for (const [status, expected, code, message] of [
        [402, 402, 'official_balance', 'spark订阅额度不足，请联系管理员'],
        [429, 429, 'official_limited', 'spark订阅请求较多，请稍后重试'],
        [401, 502, 'official_unavailable', 'spark订阅暂时不可用，请稍后重试或联系管理员'],
      ] as const) {
        failure = status
        const count: number = headers.length
        const result = await studio.request('checkModel', check)
        assert.equal(result.status, expected)
        assert.deepEqual(await result.json(), { code, message })
        assert.equal((await post('state', {})).modelNeedsSetup, undefined)
        assert.equal(headers.length, count + 1)
      }
      // The original settings window can retry after rotation, without a modelApi refresh.
      const countBeforeRotation = headers.length
      const rotated = await local(origin + '/v1/admin/official', {
        method: 'PUT', headers: { authorization: adminAuthorization(adminPassword), 'if-match': applied.headers.get('etag')!,
          'content-type': 'application/json' },
        body: JSON.stringify({ key: 'fixture-admin-new' }),
      })
      assert.equal(rotated.status, 200)
      failure = 0
      const previousCalls = model.calls.length
      assert.deepEqual(await post('checkModel', check), { ok: true })
      assert.equal(headers.length, countBeforeRotation + 1)
      assert.equal(headers.at(-1)!.get('authorization'), 'Bearer fixture-admin-new')
      assert.equal(model.calls.length, previousCalls + 1)
      assert.deepEqual(model.calls.at(-1), {
        model: GO_DEFAULT_MODEL, messages: [{ role: 'user', content: 'Reply OK' }], max_tokens: 8, stream: false,
      })
      await studio.close()
      const profile = join(home, 'native/profiles/web/cordis.patch.yml')
      assert.doesNotMatch(readFileSync(profile, 'utf8'), /fixture-|Bearer|SPARK_ROUTE/)
      const credentials = join(home, 'native/.credentials.yaml')
      if (existsSync(credentials)) assert.doesNotMatch(readFileSync(credentials, 'utf8'), /fixture-/)
      studio = await launch(home, origin, { OPENCODE_GO_API_KEY: 'fixture-override' })
      const restored = await studio.post('modelApi', {})
      assert.deepEqual(restored.current, current)
      assert.equal(restored.official.status, 'configured')
      assert.equal((await studio.post('inspectRuntime', {})).model, 'configured')
      block = true
      const input = { ...probe, ifMatch: restored.revision }
      const pending = studio.request('checkModel', input)
      const signal = await upstream.promise
      await studio.post('logout', {})
      await t.waitFor(() => assert.equal(signal.aborted, true), { timeout: 3000 })
      assert.equal((await pending).ok, false)
      assert.equal((await studio.post('modelApi', {})).official.status, 'signed-out')
      assert.equal((await studio.post('state', {})).modelNeedsSetup, true)
      const other = { handle: 'other', password: randomUUID() }
      await createAccount(origin, { ...other, displayName: '其他成员' })
      await studio.post('login', other)
      assert.equal((await studio.request('checkModel', input)).status, 409)
    } finally {
      await studio.close()
    }
  })
