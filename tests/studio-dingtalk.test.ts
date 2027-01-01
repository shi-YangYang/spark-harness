import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { get } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { createRelay } from '../src/relay/index.ts'
import { TeamClient, type Session } from '../src/shared/team.ts'
import { systemBrowser, type OpenBrowser } from '../src/studio/dingtalk-browser.ts'
import { Social } from '../src/studio/social.ts'
import { adminAuthorization, adminPassword, createAccount } from './team-account.ts'

const relay = 'https://relay.example:8443'
const app = { enabled: true, clientId: 'ding-team', clientSecret: 'secret-for-tests', corpId: 'ding-corp' }
const localFetch = globalThis.fetch
const random = () => randomBytes(32).toString('base64url')

function desktop(t: TestContext, openBrowser: OpenBrowser) {
  const db = new DatabaseSync(':memory:')
  const clients: Social[] = []
  const notify = t.mock.fn()
  const open = () => {
    const social = new Social({ relay, db, openBrowser, respond: async () => 'unused', notify })
    clients.push(social)
    return social
  }
  t.after(async () => {
    for (const social of clients) await social.close()
    db.close()
  })
  return { db, open, social: open(), notify }
}

// Use the real client, listener, relay and sessions. Translate only our test
// HTTPS origin to a private HTTP server; never access DingTalk or open a browser.
async function connected(t: TestContext, beforeRelay?: (url: URL, init: RequestInit) => Promise<void>) {
  const launches: URL[] = []
  const desktopState = desktop(t, systemBrowser(undefined, 'darwin', async (_command, args) => {
    const link = new URL(args.at(-1)!)
    launches.push(new URL(link.searchParams.get('url')!))
  }))
  const server = createRelay({
    database: ':memory:', adminPassword, publicHost: 'relay.example', httpsPort: '8443',
    dingtalkKey: randomBytes(32).toString('hex'),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { await server[Symbol.asyncDispose]() })
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input)
    if (url.origin === relay) {
      await beforeRelay?.(url, init)
      return localFetch(origin + url.pathname + url.search, init)
    }
    if (url.href === 'https://api.dingtalk.com/v1.0/oauth2/userAccessToken') {
      return Response.json({ accessToken: 'fixture-provider-token', corpId: app.corpId })
    }
    if (url.href === 'https://api.dingtalk.com/v1.0/contact/users/me') {
      return Response.json({ unionId: 'fixture-union-id', nick: '企业成员' })
    }
    throw new Error('Unexpected destination')
  })

  async function enable(enabled: boolean) {
    const settings = origin + '/v1/admin/login'
    const headers = { Authorization: adminAuthorization(adminPassword) }
    const previous = await localFetch(settings, { headers })
    const match = previous.headers.get('etag')!
    await previous.body!.cancel()
    const updated = await localFetch(settings, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json', 'If-Match': match },
      body: JSON.stringify(enabled ? app : { enabled }),
    })
    assert.equal(updated.status, 200)
    assert.equal((await updated.json()).dingtalk.enabled, enabled)
  }

  async function authorize(index: number, outcome: 'single' | 'aliases' | 'denied' = 'single') {
    await t.waitFor(() => assert.ok(launches[index]))
    const auth = launches[index]
    assert.equal(auth.origin + auth.pathname, 'https://login.dingtalk.com/oauth2/auth')
    assert.equal(auth.searchParams.get('corpId'), app.corpId)
    assert.doesNotMatch(auth.href, /secret-for-tests|token|challenge|verifier|ticket|127\.0\.0\.1/)
    const callback = new URL(auth.searchParams.get('redirect_uri')!)
    assert.equal(callback.href, relay + '/v1/auth/dingtalk/callback')
    callback.searchParams.set('state', auth.searchParams.get('state')!)
    if (outcome === 'denied') callback.searchParams.set('error', 'denied')
    else callback.searchParams.set('authCode', 'fixture-code')
    if (outcome === 'aliases') callback.searchParams.set('code', 'fixture-code')
    const result = await fetch(callback, { redirect: 'manual' })
    assert.equal(result.status, 303)
    const target = new URL(result.headers.get('location')!)
    assert.equal(target.protocol, 'http:')
    assert.equal(target.hostname, '127.0.0.1')
    assert.ok(Number(target.port) >= 1024)
    return target
  }
  return { ...desktopState, launches, authorize, enable }
}

test('desktop DingTalk: exact callback only, no exposed credentials, one handoff and a persisted team login', async t => {
  const { social, db, enable, launches, authorize, open, notify } = await connected(t)
  assert.deepEqual(await social.loginMethods(), { password: true, dingtalk: false })
  await enable(true)
  assert.deepEqual(await social.loginMethods(), { password: true, dingtalk: true })
  const attempt = randomUUID()
  const owner = new AbortController()
  const login = social.loginDingTalk(attempt, owner.signal)
  const target = await authorize(0, 'aliases')
  await assert.rejects(social.loginDingTalk(randomUUID()), { code: 'login_busy' })
  assert.equal(launches.length, 1)
  social.cancelDingTalk(randomUUID()) // stale renderer
  for (const url of [target.origin + '/other' + target.search, target.href + '&state=' + random(),
    target.href.replace(target.searchParams.get('state')!, random()), target.href + '&error=denied']) {
    assert.equal((await localFetch(url)).status, 400)
  }
  assert.equal((await localFetch(target, { method: 'POST' })).status, 400)
  const wrongHost = get(target, { headers: { Host: 'other.example' } })
  const [blocked] = await once(wrongHost, 'response')
  assert.equal(blocked.statusCode, 400)
  blocked.resume()
  const result = await localFetch(target)
  assert.equal(result.status, 200)
  assert.equal(result.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(result.headers.get('cache-control'), 'no-store')
  const html = await result.text()
  assert.match(html, /返回 Spark Harness/)
  assert.doesNotMatch(html, /token|state|ticket|verifier|fixture|企业成员/)
  for (const value of target.searchParams.values()) assert.ok(!html.includes(value))
  assert.deepEqual(await login, { ok: true })
  assert.ok(notify.mock.callCount() > 0)
  // Successful publication unmounts the dialog and closes its request.
  social.cancelDingTalk(attempt)
  owner.abort()
  assert.equal(social.state().taskAccessSupported, false)
  assert.throws(() => social.agentDirectory(), { code: 'offline' })
  await t.waitFor(() => assert.equal(social.status, 'online'))
  assert.equal(social.state().taskAccessSupported, true)
  await assert.rejects(localFetch(target))
  const user = social.state().user
  assert.ok(user)
  assert.equal(user.displayName, '企业成员')
  assert.match(user.handle, /^ding_/)
  assert.deepEqual(social.state().snapshot?.me, user)
  const directory = { q: '', page: 1, limit: 30 }
  assert.ok(social.state().snapshot?.teamRevision)
  assert.deepEqual(await social.teamMembers(directory), { page: 1, limit: 30, total: 0, items: [] })
  const stored = db.prepare('SELECT token FROM local_team').get()!
  assert.ok(!JSON.stringify(social.state()).includes(String(stored.token)))
  assert.doesNotMatch(JSON.stringify(social.state()), /verifier|ticket|fixture|secret-for-tests/)
  await social.close()
  const restored = open()
  assert.deepEqual(restored.state().user, user)
  await t.waitFor(() => assert.equal(restored.status, 'online'))
  // Even a valid directory page belongs to the login that requested it.
  const resume = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<void>()
  const members = TeamClient.prototype.teamMembers
  t.mock.method(TeamClient.prototype, 'teamMembers', async function (this: TeamClient, ...args: Parameters<typeof members>) {
    const result = await members.apply(this, args)
    ready.resolve()
    await resume.promise
    return result
  }, { times: 1 })
  const stale = assert.rejects(restored.teamMembers(directory), { code: 'session_changed' })
  await ready.promise
  await restored.logout()
  const again = restored.loginDingTalk(randomUUID())
  const next = await authorize(1)
  assert.notEqual(next.searchParams.get('state'), target.searchParams.get('state'))
  assert.equal((await localFetch(next)).status, 200)
  await again
  assert.deepEqual(restored.state().user, user)
  resume.resolve()
  await stale
})

test('desktop DingTalk: a denial and an administrator change before exchange never attach a session', async t => {
  const { social, db, enable, authorize } = await connected(t)
  await enable(true)
  const denied = assert.rejects(social.loginDingTalk(randomUUID()), { code: 'dingtalk_denied' })
  const cancelled = await authorize(0, 'denied')
  assert.match(await (await localFetch(cancelled)).text(), /授权未完成/)
  await denied
  const stale = assert.rejects(social.loginDingTalk(randomUUID()), { code: 'dingtalk_expired' })
  const target = await authorize(1)
  await enable(false)
  await localFetch(target)
  await stale
  assert.equal((await social.loginMethods()).dingtalk, false)
  assert.equal(social.state().user, null)
  assert.equal(db.prepare('SELECT 1 FROM local_team').get(), undefined)
})

test('desktop DingTalk: a late exchange is logged out and cannot replace the password login that superseded it', async t => {
  const { social, enable, authorize } = await connected(t)
  await enable(true)
  const credentials = { handle: 'alice', password: randomUUID() }
  await createAccount(relay, { ...credentials, displayName: '本地成员' })
  const issued = Promise.withResolvers<Session>()
  const resume = Promise.withResolvers<void>()
  const exchange = TeamClient.prototype.exchangeDingTalk
  t.mock.method(TeamClient.prototype, 'exchangeDingTalk', async function (this: TeamClient, ...args: Parameters<typeof exchange>) {
    const session = await exchange.apply(this, args)
    issued.resolve(session)
    await resume.promise
    return session
  })
  const late = assert.rejects(social.loginDingTalk(randomUUID()), { code: 'session_changed' })
  await localFetch(await authorize(0))
  const { token } = await issued.promise
  try { await social.login(credentials) }
  finally { resume.resolve() }
  await late
  assert.equal(social.state().user?.handle, credentials.handle)
  await assert.rejects(new TeamClient(relay, token).snapshot(), { status: 401 })
})

for (const stop of ['cancel', 'disconnect', 'close']) {
  test(`desktop DingTalk: ${stop} interrupts the first directory read and revokes the uncommitted login`, async t => {
    const reading = Promise.withResolvers<{ client: TeamClient; signal: AbortSignal }>()
    let first = true
    const requests: string[] = []
    const { social, db, enable, authorize, notify } = await connected(t, async (url, init) => {
      requests.push(url.pathname)
      if (!first || url.pathname !== '/v1/snapshot') return
      first = false
      const token = new Headers(init.headers).get('authorization')!.slice('Bearer '.length)
      const signal = init.signal!
      reading.resolve({ client: new TeamClient(relay, token), signal })
      await once(signal, 'abort')
    })
    await enable(true)
    const owner = new AbortController()
    const attempt = randomUUID()
    const pending = assert.rejects(social.loginDingTalk(attempt, owner.signal), { code: 'session_changed' })
    await localFetch(await authorize(0))
    const { client, signal } = await reading.promise
    assert.equal((await client.snapshot()).me.displayName, '企业成员')
    assert.equal(notify.mock.callCount(), 0)
    assert.equal(social.state().user, null)
    assert.equal(social.state().snapshot, null)
    assert.throws(() => social.agentDirectory(), { code: 'signed_out' })
    assert.equal(db.prepare('SELECT 1 FROM local_team').get(), undefined)
    assert.ok(!requests.includes('/v1/events') && !requests.includes('/v1/pending'))
    if (stop === 'close') await social.close()
    else if (stop === 'disconnect') owner.abort()
    else assert.deepEqual(social.cancelDingTalk(attempt), { ok: true })
    assert.equal(signal.aborted, true)
    await pending
    await assert.rejects(client.snapshot(), { status: 401 })
    assert.equal(db.prepare('SELECT 1 FROM local_team').get(), undefined)
    assert.equal(social.status, 'signed-out')
    if (stop === 'cancel') {
      const credentials = { handle: 'alice', password: randomUUID() }
      await createAccount(relay, { ...credentials, displayName: '本地成员' })
      await social.login(credentials)
      social.cancelDingTalk(attempt)
      assert.equal(social.state().user?.handle, credentials.handle)
    }
  })
}

function simulated(t: TestContext, open?: OpenBrowser) {
  const launches: string[] = []
  const cancellations: string[] = []
  const options = {
    failBrowser: false, lifetime: 300_000, delay: Promise.resolve(),
    adjust: (_url: URL) => {},
  }
  const { social } = desktop(t, async (url, signal) => {
    launches.push(url)
    if (options.failBrowser) throw new Error('private launcher details ' + url)
    await open?.(url, signal)
  })
  const starts: { state: string; port: number }[] = []
  t.mock.method(TeamClient.prototype, 'startDingTalk', async (port: number) => {
    const state = random()
    starts.push({ state, port })
    await options.delay
    const url = new URL('https://login.dingtalk.com/oauth2/auth')
    url.search = new URLSearchParams({
      client_id: app.clientId, redirect_uri: relay + '/v1/auth/dingtalk/callback', response_type: 'code',
      scope: 'openid corpid', prompt: 'consent', corpId: app.corpId, state,
    }).toString()
    options.adjust(url)
    return { url: url.href, state, expiresAt: Date.now() + options.lifetime }
  })
  t.mock.method(TeamClient.prototype, 'cancelDingTalk', async (state: string) => {
    cancellations.push(state)
    return { ok: true }
  })
  async function closed(index: number) {
    const { state, port } = starts[index]
    await assert.rejects(localFetch('http://127.0.0.1:' + port + '/dingtalk/callback'))
    assert.equal(cancellations[index], state)
    assert.equal(social.state().user, null)
  }
  return { social, launches, starts, options, closed }
}

test('desktop DingTalk: open the registered client first; only launch failure falls back to the same URL', async () => {
  const url = 'https://login.dingtalk.com/oauth2/auth?redirect_uri=https%3A%2F%2Frelay.example%2Fcallback&scope=openid%20corpid&state=abc'
  const link = 'dingtalk://dingtalkclient/page/link?url=' + encodeURIComponent(url) + '&pc_slide=true'
  const { signal } = new AbortController()
  for (const platform of ['darwin', 'win32', 'linux'] as const) {
    const calls: { command: string; args: string[]; env: NodeJS.ProcessEnv }[] = []
    const open = systemBrowser(undefined, platform, async (command, args, env) => {
      calls.push({ command, args, env })
      if (calls.length === 2) throw new Error('unavailable client')
    })
    await open(url, signal)
    assert.equal(calls.length, 1)
    const first = calls[0]
    if (platform === 'linux') {
      assert.equal(first.command, '/usr/bin/xdg-open')
      assert.deepEqual(first.args, [url])
      continue
    }
    if (platform === 'darwin') {
      assert.equal(first.command, '/usr/bin/open')
      assert.deepEqual(first.args, ['-b', 'com.alibaba.DingTalkMac', link])
    } else {
      assert.ok(first.command.endsWith('\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'))
      assert.deepEqual(first.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command'])
      assert.ok(first.args[3].includes('HKEY_CLASSES_ROOT\\dingtalk'))
      assert.ok(first.args[3].includes('URL Protocol'))
      assert.doesNotMatch(first.args.join(' '), /relay\.example|login\.dingtalk|state=abc/)
      assert.equal(first.env.SPARK_DINGTALK_LINK, link)
    }
    await open(url, signal)
    assert.equal(calls.length, 3)
    assert.deepEqual(calls[1], first)
    assert.equal(calls[2].args.at(-1), url)
    assert.equal(calls[2].env.SPARK_DINGTALK_LINK, undefined)
    assert.ok(platform === 'darwin' ? calls[2].command === '/usr/bin/open' : calls[2].command.endsWith('\\rundll32.exe'))
  }
})

for (const stop of ['cancel', 'expired', 'failed'] as const) {
  test(`desktop DingTalk: no delayed fallback after ${stop} while launching the native client`, async t => {
    const launch = Promise.withResolvers<void>()
    const done = Promise.withResolvers<void>()
    const run = t.mock.fn(() => launch.promise)
    const open = systemBrowser(undefined, 'win32', run)
    const { social, starts, options, closed } = simulated(t, (url, signal) => open(url, signal).finally(done.resolve))
    if (stop === 'expired') options.lifetime = 60
    const attempt = randomUUID()
    const result = assert.rejects(social.loginDingTalk(attempt), {
      code: stop === 'cancel' ? 'dingtalk_cancelled' : 'dingtalk_' + stop,
    })
    await t.waitFor(() => assert.equal(run.mock.callCount(), 1))
    if (stop === 'cancel') social.cancelDingTalk(attempt)
    if (stop === 'failed') {
      const { state, port } = starts[0]
      const response = await localFetch(`http://127.0.0.1:${port}/dingtalk/callback?state=${state}&error=failed`)
      assert.equal(response.status, 200)
      await response.body?.cancel()
    }
    await result
    launch.reject(new Error('late error'))
    await done.promise
    assert.equal(run.mock.callCount(), 1)
    await closed(0)
  })
}

test('desktop DingTalk: reject altered destinations, state and parameters before opening a browser', async t => {
  const { social, launches, options, closed } = simulated(t)
  const invalid: ((url: URL) => void)[] = [
    url => { url.hostname = 'login.dingtalk.com.example' },
    url => { url.protocol = 'http:' },
    url => { url.username = 'other' },
    url => { url.pathname = '/other' },
    url => { url.hash = 'fragment' },
    url => url.searchParams.set('redirect_uri', 'https://other.example/v1/auth/dingtalk/callback'),
    url => url.searchParams.set('redirect_uri', relay + '/other'),
    url => url.searchParams.set('state', random()),
    url => url.searchParams.append('state', random()),
    url => url.searchParams.set('scope', 'openid'),
    url => url.searchParams.set('client_id', 'bad&client'),
    url => url.searchParams.set('corpId', 'bad|id'),
    url => url.searchParams.set('prompt', 'none'),
    url => url.searchParams.set('response_type', 'token'),
    url => url.searchParams.set('other', 'value'),
  ]
  for (const [index, adjust] of invalid.entries()) {
    options.adjust = adjust
    await assert.rejects(social.loginDingTalk(randomUUID()), { code: 'dingtalk_redirect' })
    await closed(index)
  }
  assert.deepEqual(launches, [])
})

test('desktop DingTalk: browser failure, expiry, owner disconnect, user cancellation and shutdown clean up', async t => {
  const { social, launches, options, closed } = simulated(t)
  options.failBrowser = true
  await assert.rejects(social.loginDingTalk(randomUUID()), (err: Error) => {
    assert.doesNotMatch(err.message, /private launcher|https:/)
    return 'code' in err && err.code === 'dingtalk_browser'
  })
  await closed(0)
  options.failBrowser = false
  options.lifetime = 60
  await assert.rejects(social.loginDingTalk(randomUUID()), { code: 'dingtalk_expired' })
  await closed(1)
  options.lifetime = 300_000
  const owner = new AbortController()
  const attempt = randomUUID()
  const exits = [() => owner.abort(), () => social.cancelDingTalk(attempt), () => social.logout(), () => social.close()]
  for (const [index, stop] of exits.entries()) {
    const pending = assert.rejects(social.loginDingTalk(attempt, index === 0 ? owner.signal : undefined),
      { code: 'dingtalk_cancelled' })
    await t.waitFor(() => assert.equal(launches.length, index + 3))
    await stop()
    await pending
    await closed(index + 2)
  }
})

test('desktop DingTalk: cancelling during start closes the listener and revokes late state without opening', async t => {
  const { social, launches, starts, options, closed } = simulated(t)
  const response = Promise.withResolvers<void>()
  options.delay = response.promise
  const attempt = randomUUID()
  const pending = assert.rejects(social.loginDingTalk(attempt), { code: 'dingtalk_cancelled' })
  await t.waitFor(() => assert.ok(starts[0]))
  social.cancelDingTalk(attempt)
  await assert.rejects(localFetch('http://127.0.0.1:' + starts[0].port + '/'))
  response.resolve()
  await pending
  await closed(0)
  assert.deepEqual(launches, [])
})

test('desktop sign-in: legacy, malformed and unavailable relays still allow the password form', async t => {
  const { social } = desktop(t, async () => assert.fail('unexpected browser launch'))
  const fallback = { password: true, dingtalk: false }
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status: 404 }))
  assert.deepEqual(await social.loginMethods(), fallback)
  request.mock.mockImplementation(async () => Response.json({ password: false, dingtalk: true }))
  assert.deepEqual(await social.loginMethods(), fallback)
  request.mock.mockImplementation(async () => { throw new Error('offline') })
  assert.deepEqual(await social.loginMethods(), fallback)
})
