import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { createRelay } from '../src/relay/index.ts'
import { GO_BASE_URL, GO_DEFAULT_MODEL } from '../src/shared/model-endpoint.ts'
import { TeamClient } from '../src/shared/team.ts'
import { adminAuthorization, adminPassword, createAccount, loginPhone, provision } from './team-account.ts'

const local = globalThis.fetch
const alice = { handle: 'alice', displayName: '小艾', password: 'fixture-password' }
const key = () => 'go-test-' + randomBytes(24).toString('hex')
const dingtalkKey = randomBytes(32).toString('hex')
const auth = (token: string) => ({ authorization: 'Bearer ' + token })
const adminHeaders = { authorization: adminAuthorization(adminPassword) }
const chat = { model: GO_DEFAULT_MODEL, messages: [{ role: 'user', content: 'request-private-text' }] }
const reply = { choices: [{ message: { role: 'assistant', content: 'response-private-text' } }] }
const result = () => Response.json(reply, { headers: { 'x-private': 'hidden', 'set-cookie': 'sensitive' } })
const stream = (text: string | ReadableStream<Uint8Array>) =>
  new Response(text, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })

// No test can reach a real upstream. Leave only the isolated loopback client intact.
function intercept(t: TestContext) {
  const calls: { url: string; init: RequestInit }[] = []
  const peer = { reply: (_init: RequestInit): Response | Promise<Response> => result() }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (String(url).startsWith('http://127.0.0.1:')) return local(url, init)
    calls.push({ url: String(url), init })
    return peer.reply(init)
  })
  return { calls, peer }
}

async function start(t: TestContext, database = ':memory:', password = adminPassword) {
  const server = createRelay({ database, adminPassword: password, dingtalkKey })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { if (server.listening) await server[Symbol.asyncDispose]() })
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const admin = origin + '/v1/admin/official'
  const official = origin + '/v1/official'
  const completions = official + '/chat/completions'
  const get = (token: string) => local(official, { headers: auth(token) })
  const put = (value: string, revision = 'initial', headers = adminHeaders) => local(admin, {
    method: 'PUT', headers: { ...headers, 'if-match': '"' + revision + '"', 'content-type': 'application/json' },
    body: JSON.stringify({ key: value }),
  })
  const post = (token: string, body: unknown = chat, headers?: Record<string, string>) => local(completions, {
    method: 'POST', headers: { ...auth(token), 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  return { server, origin, admin, official, completions, get, put, post }
}

test('official subscription: admin-only rotation, version checks, sealed storage and restart', async t => {
  const { calls } = intercept(t)
  const dir = mkdtempSync(join(tmpdir(), 'spark-official-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const database = join(dir, 'relay.sqlite')
  const protection = database + '.official.key'
  const relay = await start(t, database)
  const { token } = await provision(relay.origin, alice)
  const events = await local(relay.origin + '/v1/events', { headers: auth(token) })
  const previous = key()
  const next = key()
  assert.equal((await local(relay.admin)).status, 401)
  assert.equal((await local(relay.admin, { headers: auth(token) })).status, 401)
  assert.equal((await relay.put(previous, 'initial', auth(token))).status, 401)
  const state = await local(relay.admin, { headers: adminHeaders })
  assert.equal(state.headers.get('etag'), '"initial"')
  assert.deepEqual(await state.json(), { model: GO_DEFAULT_MODEL, configured: false, available: false, revision: 'initial' })
  assert.deepEqual(await (await relay.get(token)).json(), { available: false })
  assert.equal((await relay.post(token)).status, 503)
  for (const rejected of ['', 'key with space', adminPassword, adminHeaders.authorization.slice(6), dingtalkKey, token]) {
    assert.equal((await relay.put(rejected)).status, 400)
  }
  assert.equal((await relay.put(previous, 'stale')).status, 412)
  assert.equal(existsSync(protection), false)
  assert.equal(calls.length, 0)

  const first = await relay.put(previous)
  assert.equal(first.status, 200)
  const saved = await first.json()
  assert.deepEqual(saved, { configured: true, available: true, revision: saved.revision, model: GO_DEFAULT_MODEL })
  assert.equal(first.headers.get('etag'), '"' + saved.revision + '"')
  assert.equal(statSync(protection).mode & 0o777, 0o600)
  assert.equal(statSync(protection).size, 32)
  assert.deepEqual(await (await relay.get(token)).json(), { available: true })
  assert.equal((await relay.post(token)).status, 200)
  const db = new DatabaseSync(database, { readOnly: true })
  const sealed = () => Buffer.from(db.prepare('SELECT secret FROM official_subscription').get()!.secret as Uint8Array)
  const before = sealed()
  const rotated = await relay.put(next, saved.revision)
  const revision = (await rotated.json()).revision
  assert.notEqual(revision, saved.revision)
  assert.notDeepEqual(before.subarray(0, 12), sealed().subarray(0, 12))
  db.close()
  assert.equal((await relay.put(previous, saved.revision)).status, 412)
  assert.equal((await relay.post(token)).status, 200)
  const log = await local(relay.origin + '/v1/admin/audit?category=official', { headers: adminHeaders })
  const audit = await log.json()
  assert.deepEqual(audit.items.map((row: { action: string }) => row.action), ['rotate', 'configure'])
  for (const secret of [previous, next, token, adminPassword, adminHeaders.authorization.slice(6),
    chat.messages[0].content, reply.choices[0].message.content]) {
    assert.ok(!JSON.stringify(audit).includes(secret))
    for (const file of [database, database + '-wal']) assert.ok(!readFileSync(file).includes(secret))
  }
  await relay.server[Symbol.asyncDispose]()
  // Neither rejected writes nor reads emit a change, and even rotation sends no admin metadata.
  const updates = (await events.text()).split('\n\n').filter(frame => frame.startsWith('event: official'))
  assert.deepEqual(updates, ['event: official\ndata: refresh', 'event: official\ndata: refresh'])

  const reopened = await start(t, database)
  assert.equal((await reopened.post(token)).status, 200)
  assert.deepEqual(calls.map(({ init }) => new Headers(init.headers).get('authorization')),
    [previous, next, next].map(item => 'Bearer ' + item))
  const blocked = async () => {
    assert.deepEqual(await (await reopened.get(token)).json(), { available: false })
    assert.equal((await reopened.post(token)).status, 503)
    assert.equal((await reopened.put(previous, revision)).status, 503)
    assert.equal(calls.length, 3)
  }
  chmodSync(protection, 0o644)
  await blocked()
  chmodSync(protection, 0o600)
  renameSync(protection, protection + '.original')
  await blocked()
  assert.equal(existsSync(protection), false)
  symlinkSync(protection + '.original', protection)
  await blocked()
  rmSync(protection)
  writeFileSync(protection, randomBytes(32), { mode: 0o600 })
  await blocked()
  await reopened.server[Symbol.asyncDispose]()
})

test('official subscription: a space-padded admin password blocks matching new and stored keys', async t => {
  const { calls } = intercept(t)
  const dir = mkdtempSync(join(tmpdir(), 'spark-official-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const database = join(dir, 'relay.sqlite')
  const relay = await start(t, database)
  const { token } = await provision(relay.origin, alice)
  const credential = key()
  const saved = await relay.put(credential)
  assert.equal(saved.status, 200)
  const { revision } = await saved.json()
  await relay.server[Symbol.asyncDispose]()

  const password = ' ' + credential + ' '
  const reopened = await start(t, database, password)
  const headers = { authorization: adminAuthorization(password) }
  assert.equal((await reopened.put(credential, revision, { authorization: adminAuthorization(credential) })).status, 401)
  for (const rejected of [credential, password, headers.authorization.slice(6)]) {
    assert.equal((await reopened.put(rejected, revision, headers)).status, 400)
  }
  assert.deepEqual(await (await reopened.get(token)).json(), { available: false })
  assert.equal((await reopened.post(token)).status, 503)
  assert.equal(calls.length, 0)
})

test('official relay: strict member, model, route, private headers, multimodal inputs and streamed tools', { timeout: 15_000 }, async t => {
  const { calls, peer } = intercept(t)
  const relay = await start(t)
  const { token } = await provision(relay.origin, alice)
  const other = await provision(relay.origin, { ...alice, handle: 'bob' })
  const credential = key()
  assert.equal((await relay.put(credential)).status, 200)
  assert.equal((await relay.get(adminPassword)).status, 401)
  assert.equal((await local(relay.official, { headers: adminHeaders })).status, 401)
  assert.equal((await relay.post('unauthorized', 'bad-json')).status, 401)
  assert.equal((await relay.post(token, '{')).status, 400)
  assert.equal((await relay.post(token, chat, { 'x-opencode-session': 'raw-session' })).status, 400)
  assert.equal((await relay.post(token, chat, { 'content-type': 'text/plain' })).status, 415)
  for (const patch of [
    { model: 'other' }, { models: [GO_DEFAULT_MODEL] }, { messages: [] }, { headers: {} }, { provider: {} },
    { baseURL: 'https://untrusted.invalid' }, { apiKey: 'foreign' }, { user: 'identifying' }, { store: true },
  ]) assert.equal((await relay.post(token, { ...chat, ...patch })).status, 400)
  for (const url of [relay.official + '/models', relay.completions + '?model=other']) {
    const response = await local(url, { method: 'POST', headers: auth(token) })
    assert.equal(response.status, 400)
  }
  assert.equal(calls.length, 0)

  const session = randomBytes(32).toString('base64url')
  const headers = {
    'x-opencode-session': session, 'user-agent': 'client-identity', 'x-api-key': 'foreign',
    'x-forwarded-for': '127.0.0.1', cookie: 'personal',
  }
  const response = await relay.post(token, '{"model":"other",' + JSON.stringify(chat).slice(1), headers)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), reply)
  assert.equal(response.headers.get('x-private'), null)
  assert.equal(response.headers.get('set-cookie'), null)
  assert.equal(response.headers.get('cache-control')?.includes('no-store'), true)
  assert.equal(calls[0].url, GO_BASE_URL + '/chat/completions')
  const init = calls[0].init
  assert.equal(init.redirect, 'error')
  assert.equal(init.method, 'POST')
  assert.equal(init.body, JSON.stringify(chat))
  const opaque = new Headers(init.headers).get('x-opencode-session')
  assert.ok(opaque && opaque !== session)
  assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
    authorization: 'Bearer ' + credential, 'content-type': 'application/json',
    'user-agent': 'spark-harness', 'x-opencode-session': opaque,
  })
  await relay.post(other.token, chat, headers)
  assert.notEqual(new Headers(calls[1].init.headers).get('x-opencode-session'), opaque)

  const tool = { type: 'function', function: { name: 'read', parameters: { type: 'object' } } }
  const input = {
    model: GO_DEFAULT_MODEL, stream: true, stream_options: { include_usage: true },
    messages: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(150_000) },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }],
    thinking: { type: 'enabled' }, reasoning_effort: 'max', tools: [tool], tool_choice: 'auto', max_tokens: 4096,
  }
  const packet = 'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [tool], reasoning_content: '分析' } }] })
  const pending = Promise.withResolvers<void>()
  const source = new ReadableStream<Uint8Array>({ async start(controller) {
    const bytes = Buffer.from(packet + '\r\n\r\n')
    const split = bytes.indexOf('分') + 1
    controller.enqueue(bytes.subarray(0, split))
    controller.enqueue(bytes.subarray(split))
    await pending.promise
    controller.enqueue(Buffer.from('data: [DONE]\n\n'))
    controller.close()
  } })
  peer.reply = () => stream(source)
  const streamed = await relay.post(token, input, headers)
  assert.deepEqual(JSON.parse(String(calls[2].init.body)), input)
  assert.equal(new Headers(calls[2].init.headers).get('x-opencode-session'), opaque)
  const reader = streamed.body!.getReader()
  assert.equal(Buffer.from((await reader.read()).value!).toString(), packet + '\n\n')
  pending.resolve()
  assert.equal(Buffer.from((await reader.read()).value!).toString(), 'data: [DONE]\n\n')
  assert.equal((await reader.read()).done, true)
})

test('official relay: isolate upstream failures, error packets and reflected credentials', async t => {
  const { peer } = intercept(t)
  const relay = await start(t)
  const { token } = await provision(relay.origin, alice)
  const credential = key()
  await relay.put(credential)
  const failure = { error: { message: 'private-error ' + credential } }
  for (const status of [302, 401, 403, 402, 429, 500, 200]) {
    peer.reply = () => Response.json(failure, { status, headers: { location: 'https://foreign.invalid', 'x-private': credential } })
    const response = await relay.post(token)
    assert.equal(response.status, [402, 429].includes(status) ? status : 502)
    assert.equal(response.headers.get('x-private'), null)
    assert.equal(response.headers.get('location'), null)
    assert.doesNotMatch(await response.text(), /go-test-|private-error/)
  }
  for (const rejected of [
    () => stream('data: ' + JSON.stringify(failure) + '\n\n'),
    () => Response.json({ choices: [{ message: { content: credential } }] }),
    () => Promise.reject(new Error('private-error ' + credential)),
  ]) {
    peer.reply = rejected
    const response = await relay.post(token)
    assert.equal(response.status, 502)
    assert.doesNotMatch(await response.text(), /go-test-|private-error/)
  }
})

const deltaEvent = (delta: unknown, index = 0, finish_reason: string | null = null) =>
  'data: ' + JSON.stringify({ choices: [{ index, delta, finish_reason }] }) + '\n\n'
const toolDelta = (text: string, index = 0) => ({ tool_calls: [{ index, function: { arguments: text } }] })

function controlledStream() {
  let writer!: ReadableStreamDefaultController<Uint8Array>
  const response = stream(new ReadableStream<Uint8Array>({ start(controller) { writer = controller } }))
  return { response, send: (data: string) => writer.enqueue(Buffer.from(data)) }
}

test('official relay: block credentials split across interleaved SSE deltas before exposing their prefix', { timeout: 15_000 }, async t => {
  const { peer } = intercept(t)
  const relay = await start(t)
  const { token } = await provision(relay.origin, alice)
  const credential = key().padEnd(510, '_/+.~0aZ-') + '=='
  assert.equal((await relay.put(credential)).status, 200)
  for (const [delta, other] of [
    [(text: string) => ({ content: text }), { reasoning_content: 'other!' }],
    [(text: string) => ({ reasoning_content: text }), { content: 'other!' }],
    [(text: string) => ({ reasoning: text }), { content: 'other!' }],
    [toolDelta, toolDelta('other!', 1)],
    [(text: string) => ({ function_call: { arguments: text } }), { content: 'other!' }],
  ] as const) {
    const { send, response } = controlledStream()
    peer.reply = () => response
    send(deltaEvent(delta('safe:' + credential.slice(0, 13))))
    const reader = (await relay.post(token, { ...chat, stream: true })).body!.getReader()
    const read = async () => Buffer.from((await reader.read()).value!).toString()
    assert.equal(await read(), deltaEvent(delta('safe:')))
    for (const unrelated of [deltaEvent(delta('other!'), 1), deltaEvent(other)]) {
      send(unrelated)
      assert.equal(await read(), unrelated)
    }
    send(deltaEvent(delta(credential.slice(13, -1))))
    assert.equal(await read(), deltaEvent(delta('')))
    send(deltaEvent(delta(credential.slice(-1)), 0, 'stop') + 'data: [DONE]\n\n')
    await assert.rejects(reader.read(), TypeError)
  }
})

test('official relay: rotating credentials preserves ordinary SSE boundaries and only delays a bounded suffix', async t => {
  const { peer } = intercept(t)
  const relay = await start(t)
  const { token } = await provision(relay.origin, alice)
  const long = 'abc'.repeat(24_000)
  const input = deltaEvent({ content: 'go-test-', reasoning_content: '分析:' }) +
    deltaEvent(toolDelta('go-test-', 2)) + deltaEvent({ content: long }) +
    deltaEvent({ content: '中文', reasoning_content: 'go-test-' }) +
    deltaEvent(toolDelta('!', 2)) + 'data: [DONE]\n\n'
  const expected = deltaEvent({ content: '', reasoning_content: '分析:' }) +
    deltaEvent(toolDelta('', 2)) + deltaEvent({ content: 'go-test-' + long.slice(0, -511) }) +
    deltaEvent({ content: long.slice(-511) + '中文', reasoning_content: '' }) +
    deltaEvent(toolDelta('go-test-!', 2)) + deltaEvent({ reasoning_content: 'go-test-' }) + 'data: [DONE]\n\n'
  peer.reply = () => stream(input)
  let revision = 'initial'
  for (const credential of [key(), 'different-' + 'Z'.repeat(502)]) {
    const saved = await relay.put(credential, revision)
    assert.equal(saved.status, 200)
    revision = (await saved.json()).revision
    const response = await relay.post(token, { ...chat, stream: true })
    assert.equal(await response.text(), expected)
  }
})

test('official relay: similar text streams on mismatch and remaining suffixes precede finish and DONE', { timeout: 15_000 }, async t => {
  const { peer } = intercept(t)
  const relay = await start(t)
  const { token } = await provision(relay.origin, alice)
  const credential = key()
  await relay.put(credential)
  const prefix = credential.slice(0, 8)
  const { send, response } = controlledStream()
  peer.reply = () => response
  send(deltaEvent({ content: 'start:' + prefix }))
  const reader = (await relay.post(token, { ...chat, stream: true })).body!.getReader()
  const read = async () => Buffer.from((await reader.read()).value!).toString()
  assert.equal(await read(), deltaEvent({ content: 'start:' }))
  send(deltaEvent({ content: '!', reasoning_content: 'reason:' + prefix }))
  assert.equal(await read(), deltaEvent({ content: prefix + '!', reasoning_content: 'reason:' }))
  send(deltaEvent(toolDelta('args:' + prefix, 2), 1))
  assert.equal(await read(), deltaEvent(toolDelta('args:', 2), 1))
  const finish = deltaEvent({ content: 'end:' + prefix }, 0, 'stop')
  send(finish + 'data: [DONE]\n\n')
  let rest = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    rest += Buffer.from(value).toString()
  }
  assert.equal(rest, deltaEvent({ reasoning_content: prefix }) + finish +
    deltaEvent(toolDelta(prefix, 2), 1) + 'data: [DONE]\n\n')
})

test('official relay: cancel on disconnect, logout, same-slot replacement, disable and shutdown', { timeout: 15_000 }, async t => {
  const { calls, peer } = intercept(t)
  const { origin, post, put, server, completions } = await start(t)
  const account = await createAccount(origin, alice)
  const { token } = await new TeamClient(origin).login({ handle: alice.handle, password: alice.password })
  const phone = await loginPhone(origin, alice)
  await put(key())

  const uploading = request(completions, { method: 'POST', headers: { ...auth(token), 'content-type': 'application/json' } })
  const received = once(server, 'request')
  const denied = once(uploading, 'response')
  uploading.write('{')
  await received
  await new TeamClient(origin, token).logout()
  const [response] = await denied
  assert.equal(response.statusCode, 401)
  response.resume()
  uploading.destroy()
  assert.equal(calls.length, 0)

  const cancelled = Promise.withResolvers<void>()
  peer.reply = () => stream(new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from('data: ' + JSON.stringify(reply) + '\n\n')) },
    cancel() { cancelled.resolve() },
  }))
  const active = await post(phone.token)
  await active.body?.cancel()
  await cancelled.promise
  assert.ok(calls.at(-1)!.init.signal?.aborted)

  const hold = async (member: string) => {
    const started = Promise.withResolvers<AbortSignal>()
    peer.reply = ({ signal }) => new Promise<Response>((_resolve, reject) => {
      started.resolve(signal!)
      signal!.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
    })
    const request = post(member)
    const signal = await started.promise
    return async (expected: number) => {
      assert.equal((await request).status, expected)
      assert.ok(signal.aborted)
    }
  }
  const phoneRequest = await hold(phone.token)
  const login = () => new TeamClient(origin).login({ handle: alice.handle, password: alice.password })
  const desktop = await login()
  const replaced = await hold(desktop.token)
  const next = await login()
  await replaced(401)
  assert.equal((await post(desktop.token)).status, 401)
  const loggedOut = await hold(next.token)
  await new TeamClient(origin, next.token).logout()
  await loggedOut(401)
  const disabled = await local(origin + '/v1/admin/accounts/alice', {
    method: 'PATCH', body: JSON.stringify({ enabled: false }),
    headers: { ...adminHeaders, 'if-match': '"' + account.revision + '"', 'content-type': 'application/json' },
  })
  assert.equal(disabled.status, 200)
  await phoneRequest(401)
  const other = await provision(origin, { ...alice, handle: 'bob' })
  const pending = await hold(other.token)
  const closing = server[Symbol.asyncDispose]()
  await pending(503)
  await closing
})

test('official relay: bound concurrency and chat rate separately from status and logout', { timeout: 10_000 }, async t => {
  const { peer } = intercept(t)
  const relay = await start(t)
  const { token } = await provision(relay.origin, alice)
  await relay.put(key())
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let count = 0
  peer.reply = async () => {
    if (++count === 3) started.resolve()
    await release.promise
    return result()
  }
  const calls = Promise.all([relay.post(token), relay.post(token), relay.post(token)])
  await started.promise
  assert.equal((await relay.post(token)).status, 429)
  release.resolve()
  assert.deepEqual((await calls).map(response => response.status), [200, 200, 200])
  for (let i = 0; i < 56; i++) assert.equal((await relay.post(token, '{}')).status, 400)
  assert.equal((await relay.post(token)).status, 429)
  assert.deepEqual(await (await relay.get(token)).json(), { available: true })
  await new TeamClient(relay.origin, token).logout()
})
