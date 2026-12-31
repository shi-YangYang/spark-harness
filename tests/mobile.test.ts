import assert from 'node:assert/strict'
import { createECDH, createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { createDevelopmentRelay, createRelay } from '../src/relay/index.ts'
import { mobileAction, mobileOutput, type MobileAction, type MobileResult } from '../src/shared/mobile.ts'
import { connectMobile, serveMobile, type MobileHostOptions, type MobileHostState } from '../src/shared/mobile-client.ts'
import { computerCipher, correlation, mobileKey, mobilePublic, phoneCipher } from '../src/shared/mobile-crypto.ts'
import { MOBILE_BYTES, MOBILE_LIFETIME } from '../src/shared/mobile-wire.ts'
import { TeamClient } from '../src/shared/team.ts'
import { adminAuthorization, adminPassword, createAccount, loginPhone } from './team-account.ts'

const authorize = { status: 401, code: 'unauthenticated' }
const offline = { status: 410, code: 'computer_offline' }
const disconnected = { status: 410, code: 'channel_closed' }
const stale = { status: 409, code: 'mobile_stale' }
const duplicate = { status: 409, code: 'duplicate_request' }
const overview = { action: 'overview' } as const
const catalog: MobileResult = { ...overview, workspaces: [{ id: 'w', name: '工作区' }], models: [], presets: [] }
const send: MobileAction = { action: 'send', workspaceId: 'w', sessionId: 's', text: '这是会话正文' }
const session = { id: 's', title: '项目', running: true, updatedAt: 2 }

function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'spark-mobile-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function listen(t: TestContext, server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { if (server.listening) await server[Symbol.asyncDispose]() })
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}

async function start(t: TestContext, database = ':memory:') {
  const server = createRelay({ database, adminPassword })
  const url = await listen(t, server)
  const guest = new TeamClient(url)
  let password = randomBytes(18).toString('hex')
  const member = (handle: string) => createAccount(url, { handle, displayName: '同名', password })
  const account = await member('alice')
  async function login(platform: 'Desktop' | 'Android' = 'Desktop', handle = 'alice') {
    const credentials = { handle, password }
    const { token } = platform === 'Android' ? await loginPhone(url, credentials) : await guest.login(credentials)
    return { client: new TeamClient(url, token), hash: createHash('sha256').update(token).digest() }
  }
  async function admin(update: { enabled: boolean } | { password: string }) {
    const reset = 'password' in update
    const response = await fetch(url + '/v1/admin/accounts/alice' + (reset ? '/password' : ''), {
      method: reset ? 'POST' : 'PATCH', body: JSON.stringify(update), headers: {
        Authorization: adminAuthorization(adminPassword), 'Content-Type': 'application/json', 'If-Match': '"' + account.revision + '"',
      },
    })
    assert.equal(response.status, 200)
    account.revision = (await response.json()).revision
    if ('password' in update) password = update.password
  }
  return { server, url, guest, member, login, admin }
}

async function host(t: TestContext, client: TeamClient, handle: MobileHostOptions['handle']) {
  const stop = new AbortController()
  let state: MobileHostState | null = null
  const finished = serveMobile(client, {
    name: '办公室', signal: stop.signal, onState: next => { state = next }, handle,
  }).catch(error => error)
  const computerId = await t.waitFor(() => {
    assert.ok(state)
    return state.computerId
  })
  t.after(async () => { stop.abort(); await finished })
  return { computerId, stop, finished, count: (n: number) => t.waitFor(() => assert.equal(state?.connections, n)) }
}

async function manual(desktop: TeamClient, mobile: TeamClient) {
  const computer = mobileKey()
  const phone = mobileKey()
  const { computerId } = await desktop.mobile.open({ name: '电脑', publicKey: mobilePublic(computer) })
  assert.equal((await desktop.mobile.poll(computerId)).connections, 0)
  const { channelId, publicKey } = await mobile.mobile.connect({ computerId, publicKey: mobilePublic(phone) })
  assert.equal((await desktop.mobile.poll(computerId)).connections, 1)
  const box = phoneCipher(phone, publicKey)
  const envelope = (expiresAt = Date.now() + 10_000) =>
    box.request({ computerId, channelId, requestId: randomUUID(), expiresAt }, send)
  return { computerId, channelId, envelope, box, desktopBox: computerCipher(computer, mobilePublic(phone)) }
}

test('mobile: public P-256/HKDF/AES-GCM interop fixture, direction, metadata and DTO validation', () => {
  const vector = JSON.parse(readFileSync(new URL('./mobile-vector.json', import.meta.url), 'utf8'))
  const key = (seed: string) => {
    const pair = createECDH('prime256v1')
    pair.setPrivateKey(createHash('sha256').update(seed).digest())
    return pair
  }
  const phone = key(vector.phoneSeed)
  const computer = key(vector.computerSeed)
  assert.equal(mobilePublic(phone), vector.phonePublic)
  assert.equal(mobilePublic(computer), vector.computerPublic)
  const host = computerCipher(computer, vector.phonePublic)
  const app = phoneCipher(phone, vector.computerPublic)
  const request = { ...vector.header, iv: vector.request.iv, data: vector.request.data }
  const reply = { ...vector.header, iv: vector.reply.iv, data: vector.reply.data }
  const input = host.read(request)
  assert.deepEqual(input, JSON.parse(vector.request.json))
  assert.deepEqual(app.read(vector.header, input, reply), JSON.parse(vector.reply.json))
  for (const change of [
    { expiresAt: request.expiresAt + 1 }, { computerId: randomUUID() }, { channelId: randomUUID() },
    { requestId: randomUUID() }, { iv: reply.iv }, { data: request.data.slice(0, -4) },
    { iv: vector.invalid.iv, data: vector.invalid.data }, reply,
  ]) assert.throws(() => host.read({ ...request, ...change }), { code: 'invalid_input' })
  assert.throws(() => app.read({ ...request, requestId: randomUUID() }, input, reply), { code: 'protocol' })
  assert.throws(() => app.read(request, input, request), { code: 'protocol' })
  for (const data of [
    { action: 'http', url: 'invalid' }, { ...send, token: 'invalid' }, { ...send, command: 'invalid' },
    { ...send, workspaceId: '../files' }, { ...send, text: ' ' }, { ...send, text: 'a'.repeat(16385) },
    { action: 'history', workspaceId: 'w', sessionId: 's', before: 1, after: 2 },
  ]) assert.equal(mobileAction.safeParse(data).success, false)
  for (const result of [
    { action: 'send', session: { ...session, credentials: 'invalid' } },
    { action: 'send', session: { ...session, id: 'other' } }, { action: 'error', code: 'failed', stack: 'private' },
  ]) assert.deepEqual(mobileOutput(send, result), { action: 'error', code: 'failed' })
})

test('mobile: only negotiated failed history can include a closed official failure category', () => {
  const legacy = { action: 'history', workspaceId: 'w', sessionId: 's' } as const
  const request = { ...legacy, officialFailures: true } as const
  const failed = { ...session, running: false, outcome: 'failed', officialFailure: 'balance' }
  const result = { action: 'history', session: failed, messages: [], hasMore: false }
  const rejected = { action: 'error', code: 'failed' }
  assert.equal(mobileAction.safeParse({ ...legacy, officialFailures: false }).success, false)
  assert.equal(mobileAction.safeParse({ ...send, officialFailures: true }).success, false)
  assert.deepEqual(mobileOutput(request, result), result)
  assert.deepEqual(mobileOutput(legacy, result), rejected)
  assert.deepEqual(mobileOutput(send, { action: 'send', session: failed }), rejected)
  for (const change of [
    { running: true }, { outcome: 'stopped' }, { outcome: 'completed' },
    { officialFailure: 'fixture-upstream' }, { message: 'fixture-upstream' },
  ]) assert.deepEqual(mobileOutput(request, { ...result, session: { ...failed, ...change } }), rejected)
})

test('mobile: only an opted-in editable question may carry a separate draft identity', () => {
  const legacy = { action: 'pending', workspaceId: 'w', sessionId: 's' } as const
  const request = { ...legacy, draftKeys: true } as const
  const card = {
    kind: 'question', questions: [{ question: '地点', options: [], multi: false }], cancellable: true, continued: false,
  }
  const prompt = { id: 'submit', draftKey: 'd'.repeat(43), card }
  const result = { action: 'pending', session, prompt }
  const rejected = { action: 'error', code: 'failed' }
  assert.deepEqual(mobileOutput(request, result), result)
  assert.deepEqual(mobileOutput(legacy, result), rejected)
  for (const change of [
    { draftKey: 'short' }, { id: prompt.draftKey }, { card: { ...card, continued: true } },
    { card: { kind: 'desktop' } }, { card: { kind: 'approval', tool: 'read', reason: '读取' } },
  ]) assert.deepEqual(mobileOutput(request, { ...result, prompt: { ...prompt, ...change } }), rejected)
  assert.equal(mobileAction.safeParse({
    ...legacy, action: 'respond', promptId: 'submit', answer: { kind: 'cancel' }, draftKey: prompt.draftKey,
  }).success, false)
})

test('mobile: bounded history keeps its cursor, flags excerpts and never forwards tool records', () => {
  const input = { action: 'history', workspaceId: 'w', sessionId: 's' } as const
  const page = {
    action: 'history', session, hasMore: false, messages: [
      { index: 0, role: 'user', text: '问题' },
      { index: 1, role: 'assistant', text: '🌟'.repeat(40_000) },
    ],
  }
  const latest = mobileOutput(input, page)
  assert.equal(latest.action, 'history')
  assert.equal(latest.hasMore, true)
  assert.equal(latest.messages.length, 1)
  assert.equal(latest.messages[0].index, 1)
  assert.equal(latest.messages[0].truncated, true)
  assert.ok(latest.messages[0].text.isWellFormed())
  assert.ok(Buffer.byteLength(JSON.stringify(latest)) <= MOBILE_BYTES)
  const forward = mobileOutput({ ...input, after: 0 }, page)
  assert.equal(forward.action, 'history')
  assert.deepEqual(forward.messages, [page.messages[0]])
  page.messages[1].role = 'tool'
  assert.deepEqual(mobileOutput(input, page), { action: 'error', code: 'failed' })
})

test('mobile HTTP: role and account isolation, replace a computer or phone, disconnect and re-open', async t => {
  const { login, guest, member } = await start(t)
  await member('bob')
  const { client: phone } = await login('Android')
  const { client: bob } = await login('Android', 'bob')
  const { client: first } = await login()
  await assert.rejects(guest.mobile.computers(), authorize)
  assert.deepEqual(await phone.mobile.computers(), { computers: [] })
  const received: MobileAction[] = []
  const a = await host(t, first, async input => {
    received.push(input)
    return input.action === 'overview' ? catalog : { action: 'send', session }
  })
  await assert.rejects(phone.mobile.open({ name: '办公室', publicKey: mobilePublic(mobileKey()) }), { status: 403, code: 'desktop_only' })
  assert.deepEqual(await phone.mobile.computers(), { computers: [{ id: a.computerId, name: '办公室' }] })
  assert.deepEqual(await bob.mobile.computers(), { computers: [] })
  for (const outsider of [first, bob]) await assert.rejects(connectMobile(outsider, a.computerId), offline)
  await assert.rejects(phone.mobile.close(a.computerId), offline)
  const active = await connectMobile(phone, a.computerId)
  await a.count(1)
  assert.deepEqual(await active.call(overview), catalog)
  assert.deepEqual(await active.call(send), { action: 'send', session })
  await active.pulse()
  const renewed = await connectMobile(phone, a.computerId)
  await assert.rejects(active.call(send), disconnected)
  const { client: second } = await login()
  assert.equal((await a.finished).code, 'unauthenticated')
  await assert.rejects(first.mobile.computers(), authorize)
  await assert.rejects(renewed.call(send), offline)
  const b = await host(t, second, async () => ({ action: 'error', code: 'busy' }))
  assert.deepEqual(await phone.mobile.computers(), { computers: [{ id: b.computerId, name: '办公室' }] })
  const next = await connectMobile(phone, b.computerId)
  await b.count(1)
  assert.deepEqual(await next.call(send), { action: 'error', code: 'busy' })
  assert.deepEqual(received, [overview, send])
  await next.disconnect()
  await b.count(0)
  b.stop.abort()
  assert.equal(await b.finished, undefined)
  await assert.rejects(connectMobile(phone, b.computerId), offline)
  const replacement = await host(t, second, async () => catalog)
  assert.notEqual(replacement.computerId, b.computerId)
  const old = await connectMobile(phone, replacement.computerId)
  await replacement.count(1)
  const { client: newPhone } = await login('Android')
  await replacement.count(0)
  await assert.rejects(old.call(overview), authorize)
  await assert.rejects(phone.logout(), authorize)
  assert.deepEqual(await (await connectMobile(newPhone, replacement.computerId)).call(overview), catalog)
  await second.logout()
  assert.equal((await replacement.finished).code, 'unauthenticated')
  assert.deepEqual(await newPhone.mobile.computers(), { computers: [] })
})

test('mobile HTTP: a lost send reply is confirmed only by authorized history for that request, target and registration', async t => {
  const { login } = await start(t)
  const { client: desktop } = await login()
  const { client: phone } = await login('Android')
  const history = { action: 'history', workspaceId: 'w', sessionId: 's' } as const
  const page: MobileResult = { action: 'history', session, messages: [], hasMore: false }
  const denied = { action: 'error', code: 'denied' } as const
  let allowed = true
  let sends = 0
  const handle: MobileHostOptions['handle'] = async input => {
    if (!allowed) return denied
    if (input.action === 'history') return { ...page, session: { ...session, id: input.sessionId } }
    if (input.action !== 'send') return denied
    sends++
    if (sends === 2) return denied
    if (sends === 3) return { action: 'send', session: { ...session, id: 'wrong' } }
    return { action: 'send', session }
  }
  const host1 = await host(t, desktop, handle)
  const original = await connectMobile(phone, host1.computerId)
  const { call } = phone.mobile
  const ids: string[] = []
  phone.mobile.call = async (envelope, signal) => {
    ids.push(envelope.requestId)
    const reply = await call(envelope, signal)
    if (ids.length === 1) throw new Error('lost reply')
    return reply
  }
  await assert.rejects(original.call(send), /lost reply/)
  await original.disconnect()
  const next = await connectMobile(phone, host1.computerId)
  const query = { ...history, sendReceipt: ids[0] }
  const accepted = { ...page, sendReceipt: ids[0] }
  assert.deepEqual(await next.call(history), page)
  assert.deepEqual(await next.call({ ...query, sendReceipt: randomUUID() }), page)
  assert.deepEqual(await next.call({ ...query, workspaceId: 'other' }), page)
  assert.deepEqual(await next.call({ ...query, sessionId: 'other' }), { ...page, session: { ...session, id: 'other' } })
  allowed = false
  assert.deepEqual(await next.call(query), denied)
  allowed = true
  assert.deepEqual(await next.call(query), accepted)
  assert.equal(sends, 1)
  const rejected = { action: 'error', code: 'failed' }
  assert.equal(mobileAction.safeParse({ ...send, sendReceipt: ids[0] }).success, false)
  assert.deepEqual(mobileOutput(history, accepted), rejected)
  assert.deepEqual(mobileOutput(query, { ...accepted, sendReceipt: randomUUID() }), rejected)
  for (const refusal of [denied, rejected]) {
    assert.deepEqual(await next.call(send), refusal)
    assert.deepEqual(await next.call({ ...history, sendReceipt: ids.at(-1) }), page)
  }
  assert.deepEqual(await next.call(send), { action: 'send', session })
  const latest = ids.at(-1)
  assert.deepEqual(await next.call(query), page)
  assert.deepEqual(await next.call({ ...history, sendReceipt: latest }), { ...page, sendReceipt: latest })
  host1.stop.abort()
  await host1.finished
  const replacement = await host(t, desktop, handle)
  const fresh = await connectMobile(phone, replacement.computerId)
  assert.deepEqual(await fresh.call({ ...history, sendReceipt: latest }), page)
  assert.equal(new Set(ids).size, ids.length)
})

test('mobile HTTP: queued, claimed, replayed, cancelled and stale calls bind both live sessions and one response', async t => {
  const { login } = await start(t)
  const { client: desktop } = await login()
  const { client: mobile } = await login('Android')
  const { computerId, envelope, box, desktopBox } = await manual(desktop, mobile)
  const request = envelope()
  assert.doesNotMatch(JSON.stringify(request), /会话正文|workspaceId|sessionId/)
  const header = correlation(request)
  await assert.rejects(mobile.mobile.call({ ...request, channelId: randomUUID() }), disconnected)
  await assert.rejects(desktop.mobile.claim(header), stale)
  const delivery = desktop.mobile.poll(computerId)
  const pending = mobile.mobile.call(request)
  assert.deepEqual((await delivery).request?.envelope, request)
  await assert.rejects(mobile.mobile.call(request), duplicate)
  await assert.rejects(mobile.mobile.claim(header), offline)
  await assert.rejects(desktop.mobile.reply(request), stale)
  await desktop.mobile.claim(header)
  await assert.rejects(desktop.mobile.claim(header), stale)
  const reply = desktopBox.reply(header, send, { action: 'send', session })
  await assert.rejects(desktop.mobile.reply({ ...reply, channelId: randomUUID() }), stale)
  await desktop.mobile.reply(reply)
  assert.deepEqual(box.read(header, send, await pending), { action: 'send', session })
  await assert.rejects(mobile.mobile.call(request), duplicate)
  await assert.rejects(desktop.mobile.reply(reply), stale)
  const cancelled = envelope()
  await mobile.mobile.cancel(correlation(cancelled))
  await assert.rejects(mobile.mobile.call(cancelled), duplicate)
  for (const until of [1, Date.now() + MOBILE_LIFETIME * 2, Date.now() + 200]) {
    await assert.rejects(mobile.mobile.call(envelope(until)), { code: 'request_expired' })
  }
  assert.equal((await desktop.mobile.poll(computerId)).request, null)
  await assert.rejects(mobile.mobile.call({ ...request, data: 'ab' }), { code: 'invalid_input' })
  await assert.rejects(mobile.mobile.call({ ...request, data: 'a'.repeat(131072) }), { status: 413 })
})

test('mobile HTTP: the in-memory queue is bounded and an unpolled computer disappears', async t => {
  const { login } = await start(t)
  const { client: desktop } = await login()
  const { client: mobile } = await login('Android')
  const { computerId, channelId, envelope } = await manual(desktop, mobile)
  const requests = Array.from({ length: 9 }, () => mobile.mobile.call(envelope()).then(() => 'unexpected', error => error.code))
  assert.equal(await Promise.race(requests), 'mobile_busy')
  await mobile.mobile.disconnect({ computerId, channelId })
  assert.equal((await Promise.all(requests)).filter(code => code === 'channel_closed').length, 8)
  assert.deepEqual(await desktop.mobile.poll(computerId), { connections: 0, active: [], request: null })
  const later = Date.now() + 6100
  t.mock.method(Date, 'now', () => later)
  assert.deepEqual(await mobile.mobile.computers(), { computers: [] })
  await assert.rejects(desktop.mobile.poll(computerId), offline)
})

test('mobile HTTP: cancelling a request or signing out interrupts a claimed job; a new login cannot inherit it', async t => {
  const { login } = await start(t)
  const { client: desktop } = await login()
  const { client: mobile } = await login('Android')
  let started = 0
  let aborted = 0
  const pc = await host(t, desktop, async (_input, signal) => {
    started++
    await once(signal, 'abort')
    aborted++
    return catalog
  })
  const channel = await connectMobile(mobile, pc.computerId)
  const abort = new AbortController()
  const cancelled = assert.rejects(channel.call(overview, abort.signal), { name: 'AbortError' })
  await t.waitFor(() => assert.equal(started, 1))
  abort.abort()
  await cancelled
  await t.waitFor(() => assert.equal(aborted, 1))
  const denied = assert.rejects(channel.call(overview), authorize)
  await t.waitFor(() => assert.equal(started, 2))
  await mobile.logout()
  await denied
  await pc.count(0)
  await t.waitFor(() => assert.equal(aborted, 2))
  await assert.rejects(channel.call(send), authorize)
  const { client: fresh } = await login('Android')
  assert.deepEqual(await fresh.mobile.computers(), { computers: [{ id: pc.computerId, name: '办公室' }] })
  const next = await connectMobile(fresh, pc.computerId)
  const replaced = assert.rejects(next.call(overview), authorize)
  await t.waitFor(() => assert.equal(started, 3))
  await login('Android')
  await replaced
  await pc.count(0)
  await t.waitFor(() => assert.equal(aborted, 3))
})

test('mobile HTTP: expiry, disable, password reset and server shutdown remove waiting work', async t => {
  const database = join(directory(t), 'relay.sqlite')
  const { server, login, admin } = await start(t, database)
  const db = new DatabaseSync(database)
  try {
    const desktop = await login()
    const { client: mobile } = await login('Android')
    const { computerId, envelope } = await manual(desktop.client, mobile)
    const pending = assert.rejects(mobile.mobile.call(envelope()), offline)
    const offered = await desktop.client.mobile.poll(computerId)
    assert.ok(offered.request)
    db.prepare('UPDATE sessions SET expires=1 WHERE hash=?').run(desktop.hash)
    assert.deepEqual(await mobile.mobile.computers(), { computers: [] })
    await pending
    await assert.rejects(desktop.client.mobile.claim(correlation(offered.request.envelope)), authorize)
    for (const change of ['disable', 'password', 'shutdown']) {
      const { client: pc } = await login()
      const { client: phone } = await login('Android')
      const link = await manual(pc, phone)
      const reason = change === 'shutdown' ? { code: 'stopping' } : authorize
      const call = assert.rejects(phone.mobile.call(link.envelope()), reason)
      const offered = await pc.mobile.poll(link.computerId)
      assert.ok(offered.request)
      const poll = assert.rejects(pc.mobile.poll(link.computerId), reason)
      await once(server, 'request')
      if (change === 'disable') await admin({ enabled: false })
      if (change === 'password') await admin({ password: randomBytes(18).toString('hex') })
      if (change === 'shutdown') await server[Symbol.asyncDispose]()
      await Promise.all([poll, call])
      if (change === 'disable') await admin({ enabled: true })
      if (change !== 'shutdown') await assert.rejects(phone.mobile.computers(), authorize)
    }
  } finally { db.close() }
})

test('mobile boundaries: no default development access, insecure origins, fallback or transparent retry', async t => {
  const home = directory(t)
  const login = { handle: 'dev-test', password: randomBytes(3).toString('hex') }
  writeFileSync(join(home, '.env'), 'SPARK_DEV_HANDLE=' + login.handle + '\nSPARK_DEV_PASSWORD=' + login.password)
  const relay = await createDevelopmentRelay({ database: join(home, 'relay.sqlite') }, '127.0.0.1')
  const url = await listen(t, relay.server)
  const { token } = await new TeamClient(url).login(login)
  const dev = new TeamClient(url, token)
  await assert.rejects(dev.mobile.open({ name: '开发', publicKey: mobilePublic(mobileKey()) }), { code: 'mobile_disabled' })
  assert.throws(() => new TeamClient('http://relay.example'), { code: 'invalid_relay' })
  let requests = 0
  const server = createServer((_req, res) => {
    requests++
    if (requests === 1) res.writeHead(404).end(JSON.stringify({ code: 'not_found', message: '接口不存在' }))
    else res.writeHead(200).end(JSON.stringify({ computers: [] }) + ' '.repeat(131072))
  })
  const old = new TeamClient(await listen(t, server))
  await assert.rejects(old.mobile.computers(), { code: 'not_found' })
  assert.equal(requests, 1)
  await assert.rejects(old.mobile.computers(), { code: 'protocol' })
  await server[Symbol.asyncDispose]()
  await assert.rejects(old.mobile.computers(), { code: 'unreachable' })
})
