import assert from 'node:assert/strict'
import { createHash, randomBytes, scryptSync } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { Accounts } from '../src/relay/accounts.ts'
import { AdminAudit } from '../src/relay/audit.ts'
import { Contacts } from '../src/relay/contacts.ts'
import { RelayServer } from '../src/relay/events.ts'
import { createDevelopmentRelay, createRelay, type RelayOptions } from '../src/relay/index.ts'
import { openDatabase } from '../src/shared/database.ts'
import { connectMobile } from '../src/shared/mobile-client.ts'
import { mobileKey, mobilePublic } from '../src/shared/mobile-crypto.ts'
import { TeamClient, type Session } from '../src/shared/team.ts'
import { adminAuthorization, adminPassword, createAccount, loginPhone, provision } from './team-account.ts'

const alice = { handle: 'alice', displayName: '小艾', password: 'test-password' }
const key = () => randomBytes(32).toString('hex')
const opaque = () => randomBytes(32).toString('base64url')
const app = { enabled: true, clientId: 'ding-app', corpId: 'ding-team', clientSecret: 'test-client-secret' }
const options = { publicHost: 'relay.example', httpsPort: '8443', dingtalkKey: key() }
const providerToken = 'fixture-provider-access-token'
const sessionDenied = { status: 401, code: 'unauthenticated' }

function storage(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'spark-identity-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'relay.sqlite')
}

async function start(t: TestContext, config: Partial<RelayOptions> = {}, developmentHost?: string) {
  const options = { database: ':memory:', adminPassword, ...config }
  const server = developmentHost ? (await createDevelopmentRelay(options, developmentHost)).server : createRelay(options)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { if (server.listening) await server[Symbol.asyncDispose]() })
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const api = url + '/v1'
  async function admin(path: string, method = 'GET', body?: unknown, revision?: string, status = 200) {
    const response = await fetch(api + '/admin/' + path, {
      method, body: JSON.stringify(body), headers: {
        Authorization: adminAuthorization(adminPassword), 'Content-Type': 'application/json',
        'X-Forwarded-Host': 'malicious.example', ...(revision && { 'If-Match': '"' + revision + '"' }),
      },
    })
    assert.equal(response.status, status)
    const data = await response.json()
    if (data.revision) assert.equal(response.headers.get('etag'), '"' + data.revision + '"')
    return data
  }
  const save = (body: unknown, revision: string, status = 200) => admin('login', 'PUT', body, revision, status)
  const methods = () => fetch(api + '/auth/methods').then(response => response.json())
  async function post(path: string, body: unknown, status = 200, platform?: string) {
    const response = await fetch(api + '/auth/dingtalk/' + path, {
      method: 'POST', body: JSON.stringify(body), headers: {
        'Content-Type': 'application/json', ...(platform && { 'X-Spark-Platform': platform }),
      },
    })
    assert.equal(response.status, status)
    return response.json()
  }
  async function begin() {
    const verifier = opaque()
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const data = await post('start', { port: 53456, challenge })
    const auth = new URL(data.url)
    assert.equal(auth.origin + auth.pathname, 'https://login.dingtalk.com/oauth2/auth')
    assert.equal(auth.searchParams.get('state'), data.state)
    assert.equal(auth.searchParams.get('redirect_uri'), 'https://relay.example:8443/v1/auth/dingtalk/callback')
    assert.match(data.url, /scope=openid%20corpid/)
    assert.equal(auth.searchParams.get('response_type'), 'code')
    assert.equal(auth.searchParams.get('prompt'), 'consent')
    assert.equal(auth.searchParams.get('client_id'), app.clientId)
    assert.equal(auth.searchParams.get('corpId'), app.corpId)
    assert.ok(data.expiresAt > Date.now())
    assert.doesNotMatch(data.url, /test-client-secret|challenge|verifier/)
    return { state: String(data.state), verifier }
  }
  async function callback(state: string, query = 'authCode=auth-code', status = 303) {
    const response = await fetch(api + '/auth/dingtalk/callback?state=' + state + '&' + query, { redirect: 'manual' })
    assert.equal(response.status, status)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const location = response.headers.get('location')
    if (status !== 303) {
      assert.equal(location, null)
      return new URLSearchParams()
    }
    assert.equal(await response.text(), '')
    assert.ok(location)
    assert.doesNotMatch(location, /auth-code|access-token|test-client-secret|union-identity|error_description/)
    const target = new URL(location)
    assert.equal(target.origin + target.pathname, 'http://127.0.0.1:53456/dingtalk/callback')
    assert.equal(target.searchParams.get('state'), state)
    assert.equal(target.searchParams.size, 2)
    return target.searchParams
  }
  async function verified() {
    const pending = await begin()
    const ticket = (await callback(pending.state)).get('ticket')
    assert.ok(ticket)
    return { ...pending, ticket }
  }
  return { server, url, admin, methods, save, post, begin, callback, verified }
}

function provider(t: TestContext) {
  const localFetch = globalThis.fetch
  const calls: { url: string; init: RequestInit }[] = []
  const upstream = {
    token: { corpId: app.corpId, accessToken: providerToken } as unknown,
    me: { unionId: 'union-identity', nick: alice.displayName } as unknown,
    calls,
  }
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    if (url.startsWith('http://127.0.0.1:')) return localFetch(input, init)
    calls.push({ url, init })
    if (url === 'https://api.dingtalk.com/v1.0/oauth2/userAccessToken') return Response.json(upstream.token)
    if (url === 'https://api.dingtalk.com/v1.0/contact/users/me') return Response.json(upstream.me)
    throw new Error('unexpected provider URL')
  })
  return upstream
}

test('default development member: only the local source relay provisions an empty profile', async t => {
  const database = storage(t)
  const credentials = { handle: '111', password: '111' }
  for (const host of [undefined, '0.0.0.0']) {
    const other = await start(t, { database }, host)
    assert.equal((await other.admin('accounts')).total, 0)
    await assert.rejects(new TeamClient(other.url).login(credentials), { status: 400 })
    await other.server[Symbol.asyncDispose]()
  }
  const local = await start(t, { database }, '127.0.0.1')
  const client = new TeamClient(local.url)
  await assert.rejects(client.login({ ...credentials, password: '112' }), { status: 401 })
  assert.equal((await client.login(credentials)).user.handle, credentials.handle)
  const account = (await local.admin('accounts')).items[0]
  await local.admin('accounts/111/password', 'POST', { password: alice.password }, account.revision)
  await local.server[Symbol.asyncDispose]()
  const restarted = await start(t, { database }, '::1')
  const next = new TeamClient(restarted.url)
  await assert.rejects(next.login(credentials), { status: 401 })
  assert.equal((await next.login({ ...credentials, password: alice.password })).user.handle, credentials.handle)
})

test('local development member: one login, isolated policy, no password reset or reactivation on restart', async t => {
  const database = storage(t)
  const handle = 'local-test'
  const password = opaque().slice(0, 3)
  const other = password.slice(1) + '!'
  const configure = (secret?: string) => writeFileSync(join(dirname(database), '.env'),
    'SPARK_DEV_HANDLE=' + handle + '\n' + (secret ? 'SPARK_DEV_PASSWORD=' + secret : ''), { mode: 0o600 })
  const dev = () => start(t, { database }, '127.0.0.1')
  const invalid = { status: 400, code: 'invalid_input' }
  configure(password)
  const network = await start(t, { database }, '0.0.0.0')
  assert.equal((await network.admin('accounts')).total, 0)
  await network.server[Symbol.asyncDispose]()

  const first = await dev()
  const guest = new TeamClient(first.url)
  const accounts = await first.admin('accounts')
  assert.equal(accounts.total, 1)
  const account = accounts.items[0]
  assert.equal(account.handle, handle)
  assert.equal(account.source, 'local')
  await assert.rejects(guest.login({ handle: 'someone', password }), invalid)
  await assert.rejects(guest.login({ handle, password: other }), { status: 401 })
  await first.admin('accounts', 'POST', { handle: 'someone', displayName: '甲', password }, undefined, 400)
  await first.admin('accounts/' + handle + '/password', 'POST', { password }, account.revision, 400)
  const session = await guest.login({ handle, password })
  assert.equal(session.user.handle, handle)
  await first.server[Symbol.asyncDispose]()

  configure()
  const resumed = await dev()
  assert.deepEqual((await new TeamClient(resumed.url).login({ handle, password })).user, session.user)
  await resumed.server[Symbol.asyncDispose]()
  configure(other)
  const repeated = await dev()
  assert.deepEqual((await new TeamClient(repeated.url).login({ handle, password })).user, session.user)
  await repeated.admin('accounts/' + handle, 'PATCH', { enabled: false }, account.revision)
  await repeated.server[Symbol.asyncDispose]()
  const disabled = await dev()
  await assert.rejects(new TeamClient(disabled.url).login({ handle, password }), { status: 401 })
  assert.equal((await disabled.admin('accounts?status=disabled')).total, 1)
  await disabled.server[Symbol.asyncDispose]()
  const standalone = await start(t, { database })
  await assert.rejects(new TeamClient(standalone.url).login({ handle, password }), invalid)
})

test('logins: desktop and Android slots survive restarts; old clients replace only their own kind', async t => {
  const database = storage(t)
  const { server, url } = await start(t, { database })
  await createAccount(url, alice)
  const credentials = { handle: alice.handle, password: alice.password }
  const guest = new TeamClient(url)
  const headers = (token: string) => ({ Authorization: 'Bearer ' + token })
  async function signIn(extra: Record<string, string>, status = 200): Promise<Session> {
    const res = await fetch(url + '/v1/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(credentials),
    })
    assert.equal(res.status, status)
    return res.json()
  }
  const oldDesktop = await signIn({ 'User-Agent': 'node' })
  const oldPhone = await signIn({ 'User-Agent': 'okhttp/4.12.0' })
  const desktop = new TeamClient(url, oldDesktop.token)
  const phone = new TeamClient(url, oldPhone.token)
  await desktop.describeDesktop({ platform: 'Mac', name: '书房' }, AbortSignal.timeout(5000))
  await signIn({ 'X-Spark-Platform': 'Unknown' }, 400)
  await assert.rejects(guest.login({ ...credentials, password: 'wrong-password' }), { status: 401 })
  const refresh = await fetch(url + '/v1/session', {
    headers: { ...headers(oldDesktop.token), 'X-Spark-Platform': 'Android' },
  })
  assert.deepEqual(await refresh.json(), { handle: alice.handle })
  assert.deepEqual((await phone.signedDevices()).map(row => row.platform), ['Android', 'Mac'])
  const stream = await fetch(url + '/v1/events', { headers: headers(oldDesktop.token), signal: AbortSignal.timeout(5000) })
  const pc = await signIn({ 'X-Spark-Platform': 'Windows', 'User-Agent': 'okhttp/4.12.0' })
  assert.match(await stream.text(), /refresh/)
  await assert.rejects(desktop.logout(), sessionDenied)
  assert.deepEqual((await phone.snapshot()).me, oldPhone.user)
  const android = await loginPhone(url, alice)
  await assert.rejects(phone.snapshot(), sessionDenied)
  const active = new TeamClient(url, pc.token)
  assert.deepEqual((await active.signedDevices()).map(row => row.platform), ['Desktop', 'Android'])
  await server[Symbol.asyncDispose]()

  const reopened = await start(t, { database })
  const client = (session: Session) => new TeamClient(reopened.url, session.token)
  for (const old of [oldDesktop, oldPhone]) await assert.rejects(client(old).snapshot(), sessionDenied)
  for (const current of [pc, android]) assert.deepEqual((await client(current).snapshot()).me, current.user)
  const sent: unknown[] = []
  reopened.server.on('request', req => { if (req.url === '/v1/login') sent.push(req.headers['x-spark-platform']) })
  const login = () => new TeamClient(reopened.url).login(credentials)
  const race = await Promise.all([login(), login()])
  assert.deepEqual(sent, ['Desktop', 'Desktop'])
  const statuses = await Promise.all(race.map(async ({ token }) => {
    const res = await fetch(reopened.url + '/v1/session', { headers: headers(token) })
    return res.status
  }))
  assert.deepEqual(statuses.sort(), [200, 401])
  await assert.rejects(client(pc).snapshot(), sessionDenied)
  assert.deepEqual((await client(android).signedDevices()).map(row => row.platform), ['Android', 'Desktop'])
})

test('logins: a failed database write preserves the previous login and does not close its stream', async t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const server = new RelayServer()
  const revoke = t.mock.method(server, 'revoke')
  const accounts = new Accounts(db, new AdminAudit(db), server)
  new Contacts(db)
  await accounts.create(alice)
  const auth = 'Bearer ' + (await accounts.login(alice)).token
  db.exec(`CREATE TRIGGER refuse_login BEFORE INSERT ON session_devices
           BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END`)
  await assert.rejects(accounts.login(alice), /fixture write failure/)
  assert.equal(accounts.authenticate(auth).platform, 'Desktop')
  assert.equal(revoke.mock.callCount(), 0)
  db.exec('DROP TRIGGER refuse_login')
  await accounts.login(alice)
  assert.throws(() => accounts.authenticate(auth), sessionDenied)
  assert.equal(revoke.mock.callCount(), 1)
})

test('signed devices: only this account’s valid logins, including disconnected and legacy clients', async t => {
  const database = storage(t)
  const { url, admin } = await start(t, { database })
  const { revision } = await createAccount(url, alice)
  const guest = new TeamClient(url)
  const login = () => guest.login({ handle: alice.handle, password: alice.password })
  const legacy = new TeamClient(url, (await login()).token)
  const db = new DatabaseSync(database)
  t.after(() => db.close())
  db.exec('DELETE FROM session_devices') // Simulate a retained session from before device descriptions.
  const phone = await loginPhone(url, alice)
  const mobile = new TeamClient(url, phone.token)
  assert.deepEqual(await legacy.signedDevices(), [
    { current: true, platform: null, name: null, online: true },
    { current: false, platform: 'Android', name: null, online: false },
  ])
  const desktop = new TeamClient(url, (await login()).token)
  await assert.rejects(legacy.signedDevices(), sessionDenied)
  const bob = new TeamClient(url, (await provision(url, { ...alice, handle: 'bob' })).token)
  const name = '书房电脑'
  const signal = () => AbortSignal.timeout(5000)
  await desktop.describeDesktop({ platform: 'Mac', name }, signal())
  await assert.rejects(mobile.describeDesktop({ platform: 'Mac', name }, signal()), { status: 403, code: 'desktop_only' })
  await bob.describeDesktop({ platform: 'Windows', name: '其他账号' }, signal())
  const headers = { Authorization: 'Bearer ' + phone.token, 'X-Spark-Platform': 'Android' }
  const identity = () => fetch(url + '/v1/session', { headers }).then(res => res.json())
  assert.deepEqual(await identity(), { handle: 'alice' })
  const version = () => db.prepare('PRAGMA data_version').get()!.data_version
  const before = version()
  assert.deepEqual(await identity(), { handle: 'alice' })
  assert.equal(version(), before)
  await assert.rejects(guest.signedDevices(), sessionDenied)
  assert.equal((await fetch(url + '/v1/devices?handle=bob', { headers })).status, 400)
  for (const invalid of ['x'.repeat(49), 'a/b', 'a\nname']) {
    await assert.rejects(desktop.describeDesktop({ platform: 'Mac', name: invalid }, signal()), { status: 400 })
  }
  const first = { current: true, platform: 'Mac', name }
  const second = { ...first, current: false }
  const android = { current: false, platform: 'Android', name: null }
  const original = await fetch(url + '/v1/devices', { headers })
  assert.deepEqual(await original.json(), [{ ...android, current: true }, second])
  assert.deepEqual(await desktop.signedDevices(), [
    { ...first, online: true }, { ...android, online: false },
  ])
  assert.deepEqual(await bob.signedDevices(), [{ current: true, platform: 'Windows', name: '其他账号', online: true }])
  const stop = desktop.subscribe(() => {})
  t.after(stop)
  await t.waitFor(async () => assert.equal((await mobile.signedDevices())[1].online, true))
  stop()
  await t.waitFor(async () => assert.equal((await mobile.signedDevices())[1].online, false))
  await desktop.describeDesktop({ platform: 'Mac', name: '客厅' }, signal())
  assert.equal((await mobile.signedDevices())[1].name, '客厅')
  await desktop.logout()
  await assert.rejects(desktop.signedDevices(), sessionDenied)
  assert.deepEqual(await mobile.signedDevices(), [{ ...android, current: true, online: true }])
  const fresh = new TeamClient(url, (await login()).token)
  db.exec("UPDATE sessions SET expires = 1 WHERE hash IN (SELECT hash FROM session_devices WHERE platform = 'Android')")
  assert.deepEqual(await fresh.signedDevices(), [{ current: true, platform: 'Desktop', name: null, online: true }])
  await assert.rejects(mobile.signedDevices(), sessionDenied)
  await admin('accounts/alice', 'PATCH', { enabled: false }, revision)
  await assert.rejects(fresh.signedDevices(), sessionDenied)
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_devices').get()!.n, 1)
})

test('signed devices: discovery, ready computers and mobile channels follow each login, not the viewer', async t => {
  const database = storage(t)
  const { url } = await start(t, { database })
  const peer = await provision(url, alice)
  const desktop = new TeamClient(url, peer.token)
  const phone = new TeamClient(url, (await loginPhone(url, alice)).token)
  const states = async (viewer: TeamClient) => (await viewer.signedDevices()).map(row => row.online)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)

  await phone.mobile.computers()
  now += 5000
  await phone.mobile.computers()
  now += 8000
  assert.deepEqual(await states(desktop), [true, true])
  now += 5000
  assert.deepEqual(await states(desktop), [true, false])

  const { computerId } = await desktop.mobile.open({ name: '书房', publicKey: mobilePublic(mobileKey()) })
  assert.deepEqual(await states(phone), [true, false])
  await desktop.mobile.poll(computerId)
  assert.deepEqual(await states(phone), [true, true])
  await phone.mobile.computers()
  const channel = await connectMobile(phone, computerId)
  assert.deepEqual(await states(desktop), [true, true])
  await phone.mobile.computers()
  await channel.disconnect()
  assert.deepEqual(await states(desktop), [true, false])

  // The list cannot renew another session or keep its phone online past that session's expiry.
  await connectMobile(phone, computerId)
  const db = new DatabaseSync(database)
  t.after(() => db.close())
  db.prepare('UPDATE sessions SET expires = ? WHERE hash = ?').run(now + 1000, createHash('sha256').update(peer.token).digest())
  assert.deepEqual(await states(phone), [true, true])
  now += 1000
  assert.deepEqual(await states(phone), [true])
})

test('accounts: legacy data, search, password reset, session streams, grants, disable and restore', async t => {
  const database = storage(t)
  const db = new DatabaseSync(database)
  db.exec('CREATE TABLE users (handle TEXT PRIMARY KEY, displayName TEXT NOT NULL, salt BLOB NOT NULL, verifier BLOB NOT NULL) STRICT')
  const salt = randomBytes(16)
  const verifier = scryptSync(alice.password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 })
  db.prepare('INSERT INTO users VALUES (?, ?, ?, ?)').run(alice.handle, alice.displayName, salt, verifier)
  db.close()
  const { url, admin } = await start(t, { database })
  const credentials = { handle: alice.handle, password: alice.password }
  const guest = new TeamClient(url)
  const first = await guest.login(credentials)
  const second = await loginPhone(url, credentials)
  const member = new TeamClient(url, first.token)
  const peer = new TeamClient(url, (await provision(url, { ...alice, handle: 'bob', displayName: '小布' })).token)
  const stream = await fetch(url + '/v1/events', {
    headers: { Authorization: 'Bearer ' + first.token }, signal: AbortSignal.timeout(5000),
  })
  assert.equal(stream.status, 200)
  await member.friend('request', 'bob')
  await peer.friend('accept', 'alice')
  const { friendshipId } = (await member.snapshot()).friends[0]
  await member.taskAccess('bob', friendshipId, true, 0)
  await peer.taskAccess('alice', friendshipId, true, 0)
  const sent = await member.send({ to: 'bob', friendshipId, taskRevision: 1, kind: 'ask', clientId: 'ask', text: '保留' })
  const list = await admin('accounts?source=local&status=enabled&q=艾')
  assert.equal(list.total, 1)
  const [entry] = list.items
  assert.equal(entry.handle, 'alice')
  assert.equal(entry.source, 'local')
  assert.equal((await admin('accounts?page=2&limit=1')).items[0].handle, 'bob')
  assert.doesNotMatch(JSON.stringify(list), /salt|verifier|password|token/)
  const password = 'changed-password'
  const reset = await admin('accounts/alice/password', 'POST', { password }, entry.revision)
  assert.match(await stream.text(), /refresh/)
  await assert.rejects(member.snapshot(), sessionDenied)
  await assert.rejects(new TeamClient(url, second.token).snapshot(), sessionDenied)
  const grant = (await peer.snapshot({ agentAccess: true })).friends[0].agentAccess!
  assert.equal(grant.allowed || grant.canAsk, false)
  assert.deepEqual(await peer.pending(), [])
  await assert.rejects(guest.login(credentials), { status: 401 })
  const restored = { handle: 'alice', password }
  const fresh = new TeamClient(url, (await guest.login(restored)).token)
  assert.deepEqual((await fresh.history('bob')).messages, [sent])
  await admin('accounts/alice', 'PATCH', { enabled: false }, entry.revision, 412)
  const disabled = await admin('accounts/alice', 'PATCH', { enabled: false }, reset.revision)
  assert.equal((await admin('accounts?status=disabled')).total, 1)
  await assert.rejects(guest.login(restored), { status: 401 })
  await assert.rejects(peer.taskAccess('alice', friendshipId, true, grant.revision), { code: 'account_disabled' })
  await admin('accounts/alice', 'PATCH', { enabled: true }, disabled.revision)
  await assert.rejects(fresh.snapshot(), sessionDenied)
  assert.deepEqual((await guest.login(restored)).user, first.user)
  const audit = await admin('audit?category=account')
  assert.deepEqual(audit.items.map((item: { action: string }) => item.action), ['enable', 'disable', 'reset-password', 'create'])
  assert.doesNotMatch(JSON.stringify(audit), /changed-password|test-password|verifier/)
})

test('account reset and disable clear both access request directions without granting or replaying them', async t => {
  const { url, admin } = await start(t)
  const { revision } = await createAccount(url, alice)
  const login = async (password: string) =>
    new TeamClient(url, (await new TeamClient(url).login({ handle: alice.handle, password })).token)
  const first = await login(alice.password)
  const peer = new TeamClient(url, (await provision(url, { ...alice, handle: 'bob' })).token)
  await first.friend('request', 'bob')
  await peer.friend('accept', 'alice')
  const friend = async () => (await peer.snapshot({ agentAccess: true })).friends[0]
  const { friendshipId } = await friend()
  const request = { action: 'request', peer: 'alice', friendshipId, revision: 0 } as const
  const reverse = { ...request, peer: 'bob' }
  await first.accessRequest(reverse)
  await peer.accessRequest(request)
  const pending = (await friend()).accessRequest!
  assert.ok(pending.incoming)
  assert.equal(pending.outgoing, 'pending')

  const password = 'replacement-password'
  const reset = await admin('accounts/alice/password', 'POST', { password }, revision)
  assert.deepEqual((await friend()).accessRequest, {})
  const restored = await login(password)
  await restored.accessRequest(reverse)
  await assert.rejects(peer.taskAccess('alice', friendshipId, true, 0, pending.incoming), { code: 'agent_access_changed' })
  await peer.accessRequest(request)
  const disabled = await admin('accounts/alice', 'PATCH', { enabled: false }, reset.revision)
  assert.deepEqual((await friend()).accessRequest, {})
  await assert.rejects(peer.accessRequest(request), { code: 'account_disabled' })
  await admin('accounts/alice', 'PATCH', { enabled: true }, disabled.revision)
  const current = (await (await login(password)).snapshot({ agentAccess: true })).friends[0]
  assert.deepEqual(current.accessRequest, {})
  assert.equal(current.agentAccess!.allowed || current.agentAccess!.canAsk, false)
})

test('account changes on an older relay invalidate only the affected pairs of access requests', async t => {
  const database = storage(t)
  const { url, server } = await start(t, { database })
  const { token } = await provision(url, { ...alice, handle: 'bob' })
  const bob = new TeamClient(url, token)
  const db = new DatabaseSync(database)
  t.after(() => db.close())
  for (const handle of ['alice', 'carol', 'dan']) {
    const peer = new TeamClient(url, (await provision(url, { ...alice, handle })).token)
    // Legacy users have no control row until their first account change.
    if (handle === 'alice') db.exec("DELETE FROM account_controls WHERE handle = 'alice'")
    await peer.friend('request', 'bob')
    await bob.friend('accept', handle)
    const { friendshipId } = (await peer.snapshot()).friends[0]
    await peer.accessRequest({ action: 'request', peer: 'bob', friendshipId, revision: 0 })
    await bob.accessRequest({ action: 'request', peer: handle, friendshipId, revision: 0 })
  }
  const before = (await bob.snapshot({ agentAccess: true })).friends
  await server[Symbol.asyncDispose]()

  // Reproduce the old relay's account writes without touching the new request table.
  db.exec(`
    INSERT INTO account_controls (handle, enabled, revision) VALUES ('alice', 1, 'reset');
    UPDATE account_controls SET enabled = 0, revision = 'disabled' WHERE handle = 'carol';
    UPDATE account_controls SET enabled = 1, revision = 'enabled' WHERE handle = 'carol';
    DELETE FROM sessions WHERE handle IN ('alice', 'carol');
  `)
  const current = new TeamClient((await start(t, { database })).url, token)
  const after = (await current.snapshot({ agentAccess: true })).friends
  for (const { handle, friendshipId, accessRequest } of before) {
    assert.ok(accessRequest?.incoming)
    assert.equal(accessRequest.outgoing, 'pending')
    const friend = after.find(row => row.friendshipId === friendshipId)!
    assert.deepEqual(friend.accessRequest, handle === 'dan' ? accessRequest : {})
    if (handle === 'dan') continue
    await assert.rejects(current.taskAccess(handle, friendshipId, true, 0, accessRequest.incoming),
      { code: 'agent_access_changed' })
    await current.accessRequest({ action: 'request', peer: handle, friendshipId, revision: 0 })
  }
  assert.ok((await current.snapshot({ agentAccess: true })).friends.every(row =>
    row.accessRequest?.outgoing === 'pending' && !row.agentAccess?.allowed && !row.agentAccess?.canAsk))
})

test('active sessions slide in place at most hourly, including streams, and never revive', async t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const accounts = new Accounts(db, new AdminAudit(db), new RelayServer())
  new Contacts(db)
  await accounts.create(alice)
  const day = 86_400_000
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const auth = 'Bearer ' + (await accounts.login(alice)).token
  const first = accounts.authenticate(auth)
  assert.equal(first.expires, now + 30 * day)
  const writes = () => db.prepare('SELECT total_changes() AS n').get()!.n
  const before = writes()
  now += 3_599_999
  assert.equal(accounts.authenticate(auth).expires, first.expires)
  accounts.heartbeat(first)
  assert.equal(writes(), before)
  now += 29 * day
  const renewed = accounts.authenticate(auth)
  assert.deepEqual(renewed.hash, first.hash)
  assert.equal(renewed.expires, now + 30 * day)
  accounts.heartbeat(first)
  assert.equal(first.expires, renewed.expires)
  assert.equal(writes(), Number(before) + 1)
  now += 29 * day
  accounts.heartbeat(first)
  assert.equal(first.expires, now + 30 * day)
  assert.equal(accounts.authenticate(auth).expires, first.expires)
  now = first.expires
  assert.throws(() => accounts.heartbeat(first), sessionDenied)
  assert.throws(() => accounts.authenticate(auth), sessionDenied)
  const next = 'Bearer ' + (await accounts.login(alice)).token
  const revoked = accounts.authenticate(next)
  accounts.logout(revoked)
  now += day
  assert.throws(() => accounts.heartbeat(revoked), sessionDenied)
  assert.throws(() => accounts.authenticate(next), sessionDenied)
})

test('account revocation invalidates password checks already awaiting scrypt', async () => {
  const db = openDatabase(':memory:')
  try {
    const accounts = new Accounts(db, new AdminAudit(db), new RelayServer())
    new Contacts(db)
    const account = await accounts.create(alice)
    const pending = accounts.login(alice)
    const disabled = accounts.setEnabled('alice', false, '"' + account.revision + '"')
    accounts.setEnabled('alice', true, '"' + disabled.revision + '"')
    await assert.rejects(pending, { code: 'credentials' })
  } finally {
    db.close()
  }
})

test('DingTalk: disabled by default, server-only configuration, encrypted retention, rotation and recovery', async t => {
  const mock = provider(t)
  const empty = await start(t)
  assert.deepEqual(await empty.methods(), { password: true, dingtalk: false })
  const unset = await empty.admin('login')
  assert.equal(unset.dingtalk.callbackUrl, null)
  assert.equal(unset.dingtalk.keyConfigured, false)
  await empty.save(app, unset.revision, 409)
  await empty.post('start', { port: 43210, challenge: opaque() }, 403)
  assert.equal(mock.calls.length, 0)

  const database = storage(t)
  const api = await start(t, { database, ...options })
  const initial = await api.admin('login')
  assert.equal(initial.dingtalk.callbackUrl, 'https://relay.example:8443/v1/auth/dingtalk/callback')
  assert.equal(initial.dingtalk.ready, false)
  await api.save({ enabled: true }, initial.revision, 409)
  const saved = await api.save(app, initial.revision)
  assert.equal(saved.dingtalk.hasSecret, true)
  assert.equal(saved.dingtalk.ready, true)
  assert.doesNotMatch(JSON.stringify(saved), /clientSecret|test-client-secret|dingtalkKey/)
  await api.save({ enabled: false }, initial.revision, 412)
  await api.save({ enabled: true, corpId: 'another' }, saved.revision, 409)
  const off = await api.save({ enabled: false }, saved.revision)
  assert.equal(off.dingtalk.hasSecret, true)
  const enabled = await api.save({ enabled: true }, off.revision)
  const changed = await api.save({ enabled: true, clientSecret: 'rotated-secret' }, enabled.revision)
  assert.notEqual(changed.revision, enabled.revision)
  const db = new DatabaseSync(database, { readOnly: true })
  const blob = db.prepare('SELECT secret FROM login_settings').get()!.secret as Uint8Array
  assert.equal(Buffer.from(blob).includes('rotated-secret'), false)
  db.close()
  const auth = await api.verified()
  assert.equal(JSON.parse(String(mock.calls[0].init.body)).clientSecret, 'rotated-secret')
  const session = await api.post('exchange', auth)
  await api.server[Symbol.asyncDispose]()
  const restarted = await start(t, { database, ...options })
  assert.equal((await restarted.methods()).dingtalk, true)
  assert.deepEqual((await new TeamClient(restarted.url, session.token).snapshot()).me, session.user)
  await restarted.server[Symbol.asyncDispose]()
  const lost = await start(t, { database, ...options, dingtalkKey: key() })
  assert.deepEqual(await lost.methods(), { password: true, dingtalk: false })
  await assert.rejects(new TeamClient(lost.url, session.token).snapshot(), sessionDenied)
  const state = await lost.admin('login')
  assert.equal(state.dingtalk.ready, false)
  assert.match(state.dingtalk.issue, /无法解密/)
  const recovered = await lost.save(app, state.revision)
  assert.equal(recovered.dingtalk.enabled, true)
  const cleared = await lost.save({ enabled: false, clearSecret: true }, recovered.revision)
  assert.equal(cleared.dingtalk.hasSecret, false)
  const audit = JSON.stringify(await lost.admin('audit'))
  assert.match(audit, /rotate/)
  assert.match(audit, /clear/)
  assert.doesNotMatch(audit, /rotated-secret|test-client-secret|ding-app|ding-team|union-identity|access-token/)
})

test('DingTalk directory: verified company only, paginated search, account changes and legacy snapshots', async t => {
  const mock = provider(t)
  const database = storage(t)
  const { url, admin, post, verified, save } = await start(t, { ...options, database })
  await save(app, (await admin('login')).revision)
  const enter = async (unionId: string, nick: string): Promise<Session> => {
    mock.me = { unionId, nick }
    return post('exchange', await verified())
  }
  const local = new TeamClient(url, (await provision(url, alice)).token)
  assert.equal((await local.snapshot()).teamRevision, undefined)
  await assert.rejects(local.teamMembers(), { status: 403, code: 'no_team_directory' })
  await assert.rejects(new TeamClient(url).teamMembers(), sessionDenied)

  // A binding from another company can have the same UnionId and display name.
  const db = openDatabase(database)
  const other = new Accounts(db, new AdminAudit(db), new RelayServer())
    .enterpriseLogin({ corpId: 'elsewhere', unionId: 'peer', displayName: '小布' })
  db.close()
  const first = await enter('owner', '小艾')
  const client = new TeamClient(url, first.token)
  const headers = { Authorization: 'Bearer ' + first.token }
  const legacy = await fetch(url + '/v1/snapshot?channels=1', { headers })
  assert.deepEqual(await legacy.json(), { me: first.user, friends: [], incoming: [], outgoing: [] })
  const revision = (await client.snapshot()).teamRevision
  assert.ok(revision)
  assert.deepEqual(await client.teamMembers(), { page: 1, limit: 30, total: 0, items: [] })
  for (const query of ['corpId=elsewhere', 'handle=' + other.user.handle, 'page=0', 'limit=101', 'q=' + 'x'.repeat(65),
    'q=foo&q=bar']) {
    assert.equal((await fetch(url + '/v1/team-members?' + query, { headers })).status, 400)
  }

  let events = 0
  t.after(client.subscribe(() => events++))
  await t.waitFor(() => assert.equal(events, 1))
  const peer = await enter('peer', '小布')
  await t.waitFor(() => assert.equal(events, 2))
  const second = new TeamClient(url, peer.token)
  const joined = await client.snapshot()
  assert.notEqual(joined.teamRevision, revision)
  assert.deepEqual(joined.friends, [])
  assert.deepEqual((await second.teamMembers()).items, [first.user])
  assert.deepEqual((await new TeamClient(url, other.token).teamMembers()).items, [])
  const repeat = await enter('peer', '小布')
  assert.deepEqual(repeat.user, peer.user)
  await assert.rejects(second.teamMembers(), sessionDenied)
  const current = new TeamClient(url, repeat.token)
  assert.deepEqual((await current.teamMembers()).items, [first.user])
  assert.equal((await client.snapshot()).teamRevision, joined.teamRevision)
  const third = await enter('third', 'Spark')
  await t.waitFor(() => assert.equal(events, 3))
  const all = (await client.snapshot()).teamRevision
  assert.deepEqual(await client.teamMembers({ limit: 1 }), { page: 1, limit: 1, total: 2, items: [third.user] })
  assert.deepEqual(await client.teamMembers({ page: 2, limit: 1 }), { page: 2, limit: 1, total: 2, items: [peer.user] })
  assert.deepEqual((await client.teamMembers({ q: '布' })).items, [peer.user])
  assert.deepEqual((await client.teamMembers({ q: '@' + peer.user.handle.toUpperCase() })).items, [peer.user])
  assert.deepEqual((await client.teamMembers({ q: 'spark' })).items, [third.user])
  assert.deepEqual((await client.teamMembers({ q: '%' })).items, [])

  const path = 'accounts/' + peer.user.handle
  const entry = (await admin('accounts?q=' + peer.user.handle)).items[0]
  const off = await admin(path, 'PATCH', { enabled: false }, entry.revision)
  await t.waitFor(() => assert.equal(events, 4))
  const disabled = (await client.snapshot()).teamRevision
  assert.notEqual(disabled, all)
  assert.deepEqual((await client.teamMembers()).items, [third.user])
  await assert.rejects(current.teamMembers(), sessionDenied)
  await admin(path, 'PATCH', { enabled: true }, off.revision)
  await t.waitFor(() => assert.equal(events, 5))
  assert.notEqual((await client.snapshot()).teamRevision, disabled)
  assert.deepEqual((await client.teamMembers()).items, [third.user, peer.user])
  await assert.rejects(current.teamMembers(), sessionDenied)
  await client.friend('request', peer.user.handle)
  const back = new TeamClient(url, (await enter('peer', '小布')).token)
  assert.deepEqual((await back.snapshot()).incoming, [first.user])
  await back.friend('accept', first.user.handle)
  const { agentAccess } = (await client.snapshot({ agentAccess: true })).friends[0]
  assert.equal(agentAccess?.allowed, false)
  assert.equal(agentAccess?.canAsk, false)
})

test('DingTalk: matching authorization code aliases redeem once; ambiguous callbacks never reach the provider', async t => {
  const { calls } = provider(t)
  const { admin, save, begin, callback, post } = await start(t, options)
  await save(app, (await admin('login')).revision)
  for (const query of ['authCode=auth-code&code=auth-code', 'code=auth-code&authCode=auth-code',
    'authCode=auth-code', 'code=auth-code']) {
    const pending = await begin()
    const before = calls.length
    const ticket = (await callback(pending.state, query)).get('ticket')
    assert.ok(ticket)
    assert.equal(calls.length, before + 2)
    assert.equal(JSON.parse(String(calls[before].init.body)).code, 'auth-code')
    await callback(pending.state, query, 410)
    await post('exchange', { ...pending, ticket })
    await post('exchange', { ...pending, ticket }, 410)
  }
  const valid = calls.length
  for (const query of ['', 'authCode=', 'code=', 'authCode=auth-code&code=', 'authCode=&code=auth-code',
    'authCode=left&code=right', 'authCode=a&authCode=a', 'code=a&code=a', 'code=a&code=a&authCode=a',
    'authCode=a&code=a&authCode=a', 'authCode=a%20b&code=a%20b', 'code=' + 'x'.repeat(2049)]) {
    const { state } = await begin()
    assert.equal((await callback(state, query)).get('error'), 'failed')
    await callback(state, 'authCode=auth-code', 410)
  }
  const denied = await callback((await begin()).state, 'authCode=a&code=a&error=denied')
  assert.equal(denied.get('error'), 'denied')
  assert.equal(calls.length, valid)
})

test('DingTalk: corporate proof, one-use verifier exchange, stable independent identity and revocation', async t => {
  const mock = provider(t)
  const { server, url, admin, post, begin, callback, verified, methods, save } = await start(t, options)
  const local = await provision(url, alice)
  await assert.rejects(createAccount(url, { ...alice, handle: 'another' }, local.token), { status: 401 })
  const configured = await save(app, (await admin('login')).revision)
  assert.deepEqual(await methods(), { password: true, dingtalk: true })
  await post('start', { port: 80, challenge: opaque() }, 400)
  await post('start', { port: 53456, challenge: opaque(), returnUrl: 'https://untrusted.example' }, 400)
  await callback(opaque(), 'authCode=auth-code', 410)
  const denied = await begin()
  assert.equal((await callback(denied.state, 'error=denied&error_description=test-client-secret')).get('error'), 'denied')
  assert.equal(mock.calls.length, 0)
  for (const corpId of ['wrong-corp', undefined]) {
    mock.token = { corpId, accessToken: providerToken }
    const other = await begin()
    assert.equal((await callback(other.state, 'code=auth-code&corpId=ding-team')).get('error'), 'failed')
    await callback(other.state, 'code=auth-code', 410)
  }
  assert.equal(mock.calls.length, 2)
  mock.token = { corpId: app.corpId, accessToken: providerToken }
  mock.me = { nick: alice.displayName }
  assert.equal((await callback((await begin()).state)).get('error'), 'failed')
  mock.me = { unionId: 'union-identity', nick: alice.displayName }
  const login = await verified()
  await callback(login.state, 'authCode=auth-code', 410)
  assert.equal((await admin('accounts?source=dingtalk')).total, 0)
  const [token, me] = mock.calls.slice(-2)
  assert.equal(token.init.method, 'POST')
  assert.deepEqual(JSON.parse(String(token.init.body)), {
    clientId: app.clientId, clientSecret: app.clientSecret, grantType: 'authorization_code', code: 'auth-code',
  })
  assert.equal(new Headers(me.init.headers).get('x-acs-dingtalk-access-token'), providerToken)
  assert.ok(mock.calls.every(call => call.init.redirect === 'error' && call.init.signal && call.init.credentials === 'omit'))
  await post('exchange', { ...login, verifier: opaque() }, 403)
  await post('exchange', { ...login, ticket: opaque() }, 403)
  const first = await post('exchange', login)
  await post('exchange', login, 410)
  assert.notEqual(first.user.handle, local.user.handle)
  assert.equal(first.user.displayName, local.user.displayName)
  assert.equal((await fetch(url + '/v1/admin/login', { headers: { Authorization: 'Bearer ' + first.token } })).status, 401)
  mock.me = { unionId: 'union-identity', nick: '改名' }
  const second = await post('exchange', await verified(), 200, 'Android')
  assert.deepEqual(second.user, first.user)
  const desk = new TeamClient(url, first.token)
  const mobile = new TeamClient(url, second.token)
  const next = await verified()
  await post('exchange', { ...next, verifier: opaque() }, 403, 'Desktop')
  assert.deepEqual((await desk.signedDevices()).map(row => row.platform), ['Desktop', 'Android'])
  const request = once(server, 'request')
  const desktopLogin = await new TeamClient(url).exchangeDingTalk(next.state, next.ticket, next.verifier)
  assert.equal((await request)[0].headers['x-spark-platform'], 'Desktop')
  await assert.rejects(desk.snapshot(), sessionDenied)
  assert.deepEqual((await mobile.snapshot()).me, first.user)
  const phoneLogin = await post('exchange', await verified(), 200, 'Android')
  await assert.rejects(mobile.snapshot(), sessionDenied)
  assert.deepEqual((await new TeamClient(url, desktopLogin.token).snapshot()).me, first.user)
  const list = await admin('accounts?source=dingtalk')
  assert.equal(list.total, 1)
  assert.doesNotMatch(JSON.stringify(list), /union-identity|ding-team|access-token/)
  const path = 'accounts/' + first.user.handle
  const revision = list.items[0].revision
  await admin(path + '/password', 'POST', { password: alice.password }, revision, 409)
  await assert.rejects(new TeamClient(url).login({ handle: first.user.handle, password: alice.password }), { status: 401 })
  const pending = await verified()
  const off = await admin(path, 'PATCH', { enabled: false }, revision)
  await assert.rejects(new TeamClient(url, desktopLogin.token).snapshot(), sessionDenied)
  await assert.rejects(new TeamClient(url, phoneLogin.token).snapshot(), sessionDenied)
  await post('exchange', await verified(), 403)
  await admin(path, 'PATCH', { enabled: true }, off.revision)
  await post('exchange', pending, 410)
  const restored = await post('exchange', await verified())
  assert.deepEqual(restored.user, first.user)
  const stale = await verified()
  const disabled = await save({ enabled: false }, configured.revision)
  await assert.rejects(new TeamClient(url, restored.token).snapshot(), sessionDenied)
  await save({ enabled: true }, disabled.revision)
  await post('exchange', stale, 410)
  assert.deepEqual((await new TeamClient(url, local.token).snapshot()).me, local.user)
})

test('DingTalk: scoped cancellation, expiry and invalidation while an upstream response is pending', async t => {
  const mock = provider(t)
  const api = await start(t, options)
  const appState = await api.save(app, (await api.admin('login')).revision)
  const cancelled = await api.begin()
  await api.post('cancel', cancelled)
  await api.callback(cancelled.state, 'code=auth-code', 410)
  assert.equal(mock.calls.length, 0)
  const valid = await api.begin()
  await api.post('cancel', { state: valid.state, verifier: opaque() })
  const result = await api.callback(valid.state)
  const expired = await api.begin()
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  now += 61_000
  await api.post('exchange', { ...valid, ticket: result.get('ticket') }, 410)
  now += 300_000
  assert.equal((await api.callback(expired.state)).get('error'), 'expired')
  const pending = await api.begin()
  const started = Promise.withResolvers<void>()
  const localFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init: RequestInit = {}) => {
    if (!String(input).startsWith('https://api.dingtalk.com/')) return localFetch(input, init)
    started.resolve()
    return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('cancelled'))))
  })
  const browser = api.callback(pending.state)
  await started.promise
  await api.save({ enabled: true, clientSecret: 'change-during-login' }, appState.revision)
  assert.equal((await browser).get('error'), 'expired')
  assert.equal((await api.admin('accounts')).total, 0)
})
