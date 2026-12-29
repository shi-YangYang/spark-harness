import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, get } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRelay } from '../src/relay/index.ts'
import type { StudioState, UsageReport } from '../src/shared/studio.ts'
import { TeamClient } from '../src/shared/team.ts'
import { startStudio } from '../src/studio/index.ts'
import { adminPassword, createAccount, provision } from './team-account.ts'

test('studio reserves its home before setup and releases it on failure, abort and shutdown', { timeout: 90_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'spark-owner-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const options = { home, port: 0, relay: 'http://127.0.0.1:1', env: { SPARK_MODEL: 'local-test' } }
  // An invalid workspace reaches settings only if the caller acquired the home.
  const invalid = { ...options, env: { SPARK_WORKSPACE: 'relative' } }
  await assert.rejects(startStudio(invalid), { code: 'invalid_workspace' })
  const controller = new AbortController()
  const opening = startStudio({ ...options, signal: controller.signal })
  const duplicate = startStudio(invalid)
  controller.abort()
  await Promise.all([
    assert.rejects(opening, { name: 'AbortError' }),
    assert.rejects(duplicate, /SPARK_HOME.*SPARK_PORT/),
  ])

  const app = await startStudio(options)
  try {
    await assert.rejects(startStudio(invalid), /SPARK_HOME.*SPARK_PORT/)
    assert.equal(readdirSync(home).filter(file => file.startsWith('.launch-')).length, 1)
  } finally { await app.close() }
  await assert.rejects(startStudio(invalid), { code: 'invalid_workspace' })
  assert.equal(readdirSync(home).some(file => file.startsWith('.launch-')), false)
})

test('studio retries only an occupied development default port', { timeout: 90_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'spark-port-'))
  const occupied = createServer().listen(0, '127.0.0.1')
  t.after(async () => {
    await occupied[Symbol.asyncDispose]()
    rmSync(home, { recursive: true, force: true })
  })
  await once(occupied, 'listening')
  const port = (occupied.address() as AddressInfo).port
  const options = { home, relay: 'http://127.0.0.1:1', env: { SPARK_MODEL: 'local-test' } }
  await assert.rejects(async () => {
    const app = await startStudio({ ...options, port })
    await app.close()
  }, new RegExp(`工作台端口 ${port} .*SPARK_PORT=0`))
  const app = await startStudio({ ...options, port: { preferred: port } })
  try {
    assert.equal(app.fallbackFrom, port)
    assert.notEqual(new URL(app.url).port, String(port))
    assert.equal((await fetch(app.url, { redirect: 'manual' })).status, 303)
  } finally { await app.close() }
})

test('native owner login, workspace, team boundary and shutdown', { timeout: 90_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'spark-http-'))
  const workspace = join(home, 'own')
  mkdirSync(workspace)
  const relay = createRelay({ database: ':memory:', adminPassword }).listen(0, '127.0.0.1')
  await once(relay, 'listening')
  const relayUrl = 'http://127.0.0.1:' + (relay.address() as AddressInfo).port
  t.after(async () => {
    await relay[Symbol.asyncDispose]()
    rmSync(home, { recursive: true, force: true })
  })
  const app = await startStudio({
    home, port: 0, relay: relayUrl,
    env: {
      SPARK_MODEL: 'local-test', SPARK_WORKSPACE: workspace, SPARK_API_KEY: 'private-test-key',
      SPARK_PERSONA: 'private-env-prompt',
    },
  })
  try {
    const origin = new URL(app.url).origin
    assert.equal((await fetch(origin + '/spark/events')).status, 401)
    const login = await fetch(app.url, { redirect: 'manual' })
    assert.equal(login.status, 303)
    assert.equal(login.headers.get('location'), './')
    const cookie = login.headers.get('set-cookie')!.split(';')[0]
    const page = await (await fetch(origin, { headers: { cookie } })).text()
    assert.ok(page.includes('<title>Spark Harness</title>'))
    assert.ok(page.includes('name="apple-mobile-web-app-title" content="Spark Harness"'))
    const manifest = await (await fetch(origin + '/manifest.webmanifest')).json()
    assert.equal(manifest.name, 'Spark Harness')
    assert.equal(manifest.short_name, 'Spark Harness')
    assert.ok(page.includes('./spark.svg'))
    assert.ok(!page.includes('private-test-key'))
    const registry = JSON.parse(readFileSync(join(home, 'native', 'storages', 'workspace.json'), 'utf8'))
    const { defaultEnvironmentId } = registry.tables.workspaces[registry.global.defaultWorkspaceId]
    assert.deepEqual(registry.tables.environments[defaultEnvironmentId].resources,
      [{ kind: 'dir', path: realpathSync(workspace) }])

    const wrongHost = get(origin + '/spark/events', { headers: { cookie, host: 'rebound.invalid' } })
    const [blocked] = await once(wrongHost, 'response')
    assert.equal(blocked.statusCode, 403)
    blocked.resume()
    const post = (method: string, data: unknown, extra: Record<string, string> = {}) =>
      fetch(origin + '/spark/' + method, {
        method: 'POST', body: JSON.stringify(data),
        headers: { origin, cookie, 'content-type': 'application/json', 'x-spark-client': '1', ...extra },
      })
    assert.equal((await post('state', {}, { cookie: '' })).status, 401)
    assert.equal((await post('state', {}, { origin: 'https://external.invalid' })).status, 403)
    assert.equal((await post('state', {}, { 'x-spark-client': 'bad' })).status, 403)
    assert.equal((await post('state', {}, { 'content-type': 'text/plain' })).status, 415)
    // A legacy custom key without an address cannot make the Go subscription appear configured.
    assert.equal((await (await post('inspectRuntime', {})).json()).model, 'missing')
    assert.equal((await post('constructor', {})).status, 404)
    for (const name of ['unregulatedStatus', 'activateUnregulated', 'restoreUnregulatedPatches', 'deactivateUnregulated', 'unregulatedLogs', 'unregulatedUpdate']) {
      assert.equal((await post(name, {}, { cookie: '' })).status, 401)
      assert.equal((await post(name, {}, { origin: 'https://external.invalid' })).status, 403)
      assert.equal((await post(name, {})).status, 404)
    }
    assert.equal((await post('send', { kind: 'reply', text: 'forged' })).status, 400)
    assert.equal((await post('friend', { action: 'request', handle: 'amy' })).status, 401)
    assert.equal((await post('friend', { action: 'remove', handle: 'amy' })).status, 400)
    assert.equal((await post('friend', { action: 'remove', handle: 'amy', friendshipId: randomUUID() })).status, 401)
    const access = { peer: 'amy', friendshipId: randomUUID(), allowed: true, revision: 0 }
    const recipient = { sessionId: 'session-' + randomUUID() }
    assert.equal((await post('friendRecipient', recipient, { cookie: '' })).status, 401)
    assert.equal((await post('friendRecipient', recipient, { origin: 'https://external.invalid' })).status, 403)
    assert.equal((await post('friendRecipient', recipient, { 'x-spark-client': '' })).status, 403)
    assert.equal((await (await post('friendRecipient', recipient)).json()).code, 'signed_out')
    for (const invalid of [{}, { sessionId: 1 }, { sessionId: '' }, { sessionId: 'a/b' }, { sessionId: 'a'.repeat(129) },
      { sessionId: recipient.sessionId + '\0' }, { ...recipient, peer: 'amy' }]) {
      assert.equal((await post('friendRecipient', invalid)).status, 400)
    }
    const summaries = { ifMatch: randomUUID(), enabled: true }
    assert.equal((await post('setFriendSummaries', summaries, { cookie: '' })).status, 401)
    assert.equal((await post('setFriendSummaries', summaries, { origin: 'https://external.invalid' })).status, 403)
    assert.equal((await post('setFriendSummaries', summaries)).status, 401)
    for (const invalid of [{ enabled: true }, { ...summaries, enabled: 'yes' }, { ...summaries, home: '/tmp' }]) {
      assert.equal((await post('setFriendSummaries', invalid)).status, 400)
    }
    assert.equal((await post('taskAccess', access, { cookie: '' })).status, 401)
    assert.equal((await post('taskAccess', access, { origin: 'https://external.invalid' })).status, 403)
    assert.equal((await post('taskAccess', access)).status, 401)
    for (const invalid of [{ ...access, friendshipId: undefined }, { ...access, allowed: 'true' },
      { ...access, recipient: 'bob' }, { ...access, revision: -1 }, { ...access, revision: undefined }]) {
      assert.equal((await post('taskAccess', invalid)).status, 400)
    }
    const request = { peer: 'amy', friendshipId: access.friendshipId, action: 'request', revision: 0 }
    assert.equal((await post('accessRequest', request, { cookie: '' })).status, 401)
    assert.equal((await post('accessRequest', request, { origin: 'https://external.invalid' })).status, 403)
    assert.equal((await post('accessRequest', request)).status, 401)
    assert.equal((await post('accessRequest', { ...request, text: 'hello' })).status, 400)
    assert.equal((await post('accessRequest', { ...request, action: 'decline' })).status, 400)
    assert.equal((await post('taskAccess', { ...access, requestId: randomUUID(), allowed: false })).status, 400)
    const question = { peer: 'amy', friendshipId: randomUUID(), id: 1 }
    assert.equal((await post('answer', question)).status, 400)
    assert.equal((await post('answer', { ...question, resendId: randomUUID() })).status, 401)
    assert.equal((await post('answer', { ...question, resendId: 'invalid' })).status, 400)
    assert.equal((await post('answer', { ...question, text: 'not a cached reply' })).status, 400)
    const cancel = { ...question, runId: randomUUID() }
    assert.equal((await post('cancelAnswer', cancel, { cookie: '' })).status, 401)
    assert.equal((await post('cancelAnswer', cancel, { origin: 'https://external.invalid' })).status, 403)
    assert.equal((await post('cancelAnswer', question)).status, 400)
    assert.equal((await post('cancelAnswer', { ...cancel, runId: 'invalid' })).status, 400)
    assert.equal((await post('cancelAnswer', cancel)).status, 401)
    assert.equal((await post('pendingQuestion', question, { cookie: '' })).status, 401)
    assert.equal((await post('pendingQuestion', question, { origin: 'https://external.invalid' })).status, 403)
    assert.equal((await post('pendingQuestion', question)).status, 401)
    for (const invalid of [{ ...question, id: 0 }, { ...question, friendshipId: 'old' }, { ...question, text: 'x' }]) {
      assert.equal((await post('pendingQuestion', invalid)).status, 400)
    }
    for (const method of ['run', 'settings', 'personal', 'stop', 'interact']) {
      assert.equal((await post(method, {})).status, 404)
    }

    // The native workbench is a child process. Valid catalog reads are mocked in usage-pricing.test.ts.
    assert.equal((await post('usagePricing', {}, { cookie: '' })).status, 401)
    assert.equal((await post('usagePricing', {}, { origin: 'https://external.invalid' })).status, 403)
    assert.equal((await post('usagePricing', {}, { 'x-spark-client': '' })).status, 403)
    assert.equal((await post('usagePricing', { model: 'private' })).status, 400)

    const usage = { channel: 'personal', days: 7 }
    const summary = { days: 7 }
    assert.equal((await post('usageSummary', summary, { cookie: '' })).status, 401)
    assert.equal((await post('usageSummary', summary, { origin: 'https://external.invalid' })).status, 403)
    assert.equal((await post('usageSummary', summary, { 'x-spark-client': '' })).status, 403)
    for (const invalid of [{}, usage, { days: '1' }, { days: 31 }, { ...summary, sessionId: 'private' },
      { ...summary, channel: 'owner' }, { ...summary, limit: 1 }]) {
      assert.equal((await post('usageSummary', invalid)).status, 400)
    }
    assert.equal((await post('usage', usage, { cookie: '' })).status, 401)
    assert.equal((await post('usage', usage, { origin: 'https://external.invalid' })).status, 403)
    assert.equal((await post('usage', usage, { 'x-spark-client': '' })).status, 403)
    for (const invalid of [{}, { ...usage, channel: 'all' }, { ...usage, days: '1' }, { ...usage, days: 31 },
      { ...usage, sessionId: 'private' }, { ...usage, summary: true }]) assert.equal((await post('usage', invalid)).status, 400)
    for (const channel of ['personal', 'peer', 'owner']) {
      const response = await post('usage', { ...usage, channel })
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      const report = await response.json() as UsageReport
      assert.equal(report.totals.requests, 0)
      assert.deepEqual(report.recent, [])
      assert.deepEqual(report.sessions, [])
      assert.deepEqual(report.days, [])
      assert.deepEqual(report.hours, [])
      assert.ok(report.pricingDate)
      assert.equal(report.partial, 0)
      if (channel === 'owner') {
        assert.deepEqual(report.activity?.daily, {})
        assert.equal(report.activity?.longestTaskMs, null)
        assert.equal(report.activity?.total, 0)
        const { activity, totals, models, partial } = report
        for (const days of [0, 1, 7, 30]) {
          const result = await post('usageSummary', { days })
          assert.equal(result.status, 200)
          assert.equal(result.headers.get('cache-control'), 'no-store')
          assert.deepEqual(await result.json(), { activity, totals, models, partial })
        }
      } else assert.ok(!('activity' in report))
    }

    const preferences = { enabled: false, prompt: 'private-local-prompt' }
    for (const method of ['unregulated', 'saveUnregulated', 'resetUnregulated']) {
      const input = method === 'saveUnregulated' ? preferences : {}
      assert.equal((await post(method, input, { cookie: '' })).status, 401)
      assert.equal((await post(method, input, { origin: 'https://external.invalid' })).status, 403)
      assert.equal((await post(method, input)).status, 404)
    }

    const sam = { handle: 'sam', password: randomUUID() }
    assert.equal((await post('register', { ...sam, displayName: 'Sam' })).status, 404)
    assert.equal((await post('login', { ...sam, displayName: 'Sam' })).status, 400)
    const attempt = { attempt: randomUUID() }
    for (const method of ['loginMethods', 'loginDingTalk', 'cancelDingTalk']) {
      const input = method === 'loginMethods' ? {} : attempt
      assert.equal((await post(method, input, { cookie: '' })).status, 401)
      assert.equal((await post(method, input, { origin: 'https://external.invalid' })).status, 403)
      assert.equal((await post(method, input, { 'x-spark-client': '' })).status, 403)
      assert.equal((await post(method, { ...input, url: 'https://external.invalid' })).status, 400)
    }
    assert.deepEqual(await (await post('loginMethods', {})).json(), { password: true, dingtalk: false })
    assert.equal((await post('loginDingTalk', { attempt: 'not-an-id' })).status, 400)
    assert.equal((await (await post('loginDingTalk', attempt)).json()).code, 'dingtalk_disabled')
    assert.deepEqual(await (await post('cancelDingTalk', attempt)).json(), { ok: true })
    await createAccount(relayUrl, { ...sam, displayName: 'Sam' })
    const events = await fetch(origin + '/spark/events', { headers: { cookie } })
    const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader()
    assert.equal((await reader.read()).value, 'id: 1\ndata: refresh\n\n')
    assert.deepEqual(await (await post('login', sam)).json(), { ok: true })
    assert.match((await reader.read()).value!, /^id: 2\ndata: refresh\n\n(id: [1-9]\d*\ndata: refresh\n\n)*$/)
    await reader.cancel()
    const status = await post('state', {})
    assert.equal(status.status, 200)
    assert.equal(status.headers.get('access-control-allow-origin'), null)
    const state = await status.json() as StudioState
    assert.equal(state.model, 'local-test')
    assert.equal(state.team.user?.handle, 'sam')
    assert.equal((await post('taskAccess', access)).status, 409)
    assert.equal((await post('pendingQuestion', question)).status, 409)
    assert.doesNotMatch(JSON.stringify(state), /private-test-key|private-local-prompt|private-env-prompt|token|password|workspace/i)
    const amy = new TeamClient(state.team.relay, (await provision(state.team.relay, {
      handle: 'amy', password: randomUUID(), displayName: 'Amy',
    })).token)
    await amy.friend('request', 'sam')
    assert.equal((await post('friend', { action: 'accept', handle: 'amy' })).status, 200)
    const team = async () => (await (await post('state', {})).json() as StudioState).team
    const initial = (await team()).friendSummaries!
    assert.equal(initial.enabled, false)
    const change = { ...summaries, ifMatch: initial.revision }
    assert.equal((await post('setFriendSummaries', change)).status, 200)
    const projection = await post('friendRecipient', recipient)
    assert.equal(projection.status, 200)
    assert.equal(projection.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await projection.json(), { status: 'unbound' })
    assert.equal((await post('setFriendSummaries', { ...change, enabled: false })).status, 409)

    assert.equal((await team()).friendSummaries?.enabled, true)
    const friendshipId = (await team()).snapshot!.friends[0].friendshipId
    const target = { peer: 'amy', friendshipId }
    assert.equal((await post('agentAccess', { ...target, allowed: true })).status, 426)
    assert.equal((await post('auto', { ...target, enabled: true })).status, 426)
    assert.deepEqual((await team()).localTaskAccess, [])
    assert.equal((await post('taskAccess', { ...access, friendshipId })).status, 200)
    assert.deepEqual((await team()).localTaskAccess, [friendshipId])
    const task = { ...target, kind: 'ask', text: '任务正文', clientId: randomUUID() }
    assert.equal((await post('send', task)).status, 426)
    assert.equal((await post('send', { ...task, askRevision: 1 })).status, 400)
    assert.equal((await post('send', { ...task, taskRevision: 1, kind: 'text' })).status, 400)
    assert.equal((await post('send', { ...task, taskRevision: 1 })).status, 403)
    assert.equal((await post('accessRequest', { ...request, friendshipId })).status, 200)
    assert.deepEqual((await team()).snapshot?.friends[0].accessRequest, { outgoing: 'pending' })
    assert.equal((await post('send', { ...task, taskRevision: 1 })).status, 403)
    await amy.taskAccess('sam', friendshipId, true, 0)
    await t.waitFor(async () => assert.equal((await team()).snapshot?.friends[0].agentAccess?.canAskRevision, 1))
    assert.deepEqual((await team()).snapshot?.friends[0].accessRequest, {})
    for (const kind of ['text', 'reply', undefined, null, 1]) {
      assert.equal((await post('send', { ...task, kind })).status, 400)
      assert.equal((await post('send', { ...task, taskRevision: 1, kind })).status, 400)
    }
    assert.equal((await post('send', { ...task, taskRevision: 1, channel: 'chat' })).status, 400)
    assert.equal((await post('history', { ...target, channel: 'chat' })).status, 400)
    const invalidChannels = ['channel=chat', 'channel=agent&channel=chat', 'channel=chat&channel=agent', 'channel=']
    for (const query of invalidChannels) {
      assert.equal((await post('send?' + query, { ...task, taskRevision: 1 })).status, 400)
      assert.equal((await post('history?' + query, target)).status, 400)
    }
    assert.equal((await post('history?channel=agent', target)).status, 200)
    assert.deepEqual(await (await post('history', target)).json(), { messages: [], hasMore: false })
    assert.deepEqual(await amy.pending(), [])
    assert.equal((await post('send', { ...task, taskRevision: 2 })).status, 409)
    assert.equal((await post('send', { ...task, taskRevision: 1, workspace: '/tmp' })).status, 400)
    assert.equal((await post('send', { ...task, taskRevision: 1 })).status, 200)
    const pending = await amy.pending()
    assert.deepEqual(pending.map(row => [row.text, row.taskRevision]), [[task.text, 1]])
    const reply = await amy.send({
      to: 'sam', friendshipId, kind: 'reply', text: '回复', replyTo: pending[0].id, clientId: randomUUID(),
    })
    await t.waitFor(async () => assert.equal((await team()).snapshot?.friends[0].last?.id, reply.id))
    assert.equal((await post('read', { ...target, through: reply.id, channel: 'chat' })).status, 400)
    for (const query of invalidChannels) {
      assert.equal((await post('read?' + query, { ...target, through: reply.id })).status, 400)
    }
    assert.equal((await team()).snapshot?.friends[0].unread, 1)
    assert.equal((await post('read', { ...target, through: reply.id })).status, 200)
    assert.equal((await team()).snapshot?.friends[0].unread, 0)
    assert.equal((await post('taskAccess', { ...target, allowed: false, revision: 1 })).status, 200)
    assert.deepEqual((await team()).localTaskAccess, [])
    assert.equal((await post('logout', {})).status, 200)
    assert.equal((await team()).friendSummaries, null)
    assert.equal((await (await post('state', {})).json() as StudioState).team.status, 'signed-out')

  } finally {
    await Promise.all([app.close(), app.close()])
  }
  assert.equal(readdirSync(home).some(file => file.startsWith('.launch-')), false)
  await assert.rejects(fetch(new URL(app.url).origin))
})

test('non-loopback relay requires a valid admin password even when the retired token is set', t => {
  const home = mkdtempSync(join(tmpdir(), 'spark-relay-config-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const file = join(home, '.env')
  const password = 'SPARK_ADMIN_PASSWORD=' + adminPassword
  for (const [config, reason] of [
    ['SPARK_ADMIN_TOKEN=' + adminPassword, /非回环中转服务必须设置/],
    ['SPARK_ADMIN_PASSWORD=bad\tfixture', /控制字符/],
    [password + '\nSPARK_INVITE=' + adminPassword, /旧邀请码/],
    [password + '\nSPARK_UPDATE_PUBLIC_KEY=' + adminPassword, /更新公钥/],
    [password + '\nSPARK_DINGTALK_KEY=' + adminPassword, /钉钉加密密钥/],
  ] as const) {
    writeFileSync(file, config)
    const child = spawnSync(process.execPath, ['src/main.ts', 'relay'], {
      env: { SPARK_RELAY_HOST: '0.0.0.0', SPARK_RELAY_PORT: '0', SPARK_ENV_FILE: file, SPARK_HOME: home },
      encoding: 'utf8', timeout: 5000,
    })
    assert.equal(child.status, 1)
    assert.match(child.stderr, /SPARK_ADMIN_PASSWORD/)
    assert.match(child.stderr, reason)
    for (const line of config.split('\n')) assert.ok(!(child.stderr + child.stdout).includes(line.split('=')[1]))
    assert.deepEqual(readdirSync(home), ['.env'])
  }
})
