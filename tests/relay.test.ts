import { strict as assert } from 'node:assert'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { createRelay } from '../src/relay/index.ts'
import { TeamClient, TeamError, type TeamChannel } from '../src/shared/team.ts'

function storage(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'spark-relay-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'relay.sqlite')
}

async function start(t: TestContext, server: Server, port = 0) {
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    if (server.listening) await server[Symbol.asyncDispose]()
  })
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}

const denied = (status: number, code?: string) => (error: unknown) =>
  error instanceof TeamError && error.status === status && (!code || error.code === code)

const alice = { handle: 'alice', displayName: '小艾', password: 'local-test-password' }

test('relay shutdown: finish accepted work, bound stalled uploads and join concurrent closes', { timeout: 6500 }, async t => {
  const database = storage(t)
  const server = createRelay({ database })
  const url = await start(t, server)
  const options = { method: 'POST', headers: { 'content-type': 'application/json' } }
  const first = once(server, 'request')
  const slow = request(url + '/v1/register', options)
  const interrupted = once(slow, 'error')
  slow.write('{')
  await first

  const second = once(server, 'request')
  const normal = request(url + '/v1/register', options)
  const reply = once(normal, 'response')
  normal.write('{')
  await second
  const draining = Promise.all([server[Symbol.asyncDispose](), server[Symbol.asyncDispose]()])
  assert.equal(server.listening, false)
  normal.end(JSON.stringify(alice).slice(1))
  const [response] = await reply
  response.resume()
  assert.equal(response.statusCode, 201)
  await Promise.all([draining, interrupted])

  const reopened = new DatabaseSync(database, { readOnly: true })
  try {
    assert.equal(reopened.prepare('SELECT count(*) AS n FROM users').get()?.n, 1)
  } finally {
    reopened.close()
  }
})

test('relay: invitation, scrypt login, token expiry and revocation survive restart', async t => {
  const database = storage(t)
  const invite = 'test-team'
  const server = createRelay({ database, invite })
  const url = await start(t, server)
  const client = new TeamClient(url)
  assert.deepEqual(await (await fetch(url + '/healthz')).json(), { ok: true })
  await assert.rejects(client.register(alice), denied(403, 'invite'))
  await assert.rejects(client.register({ ...alice, handle: 'ab', invite }), denied(400))
  const { user, token } = await client.register({ ...alice, invite })
  assert.deepEqual(user, { handle: 'alice', displayName: '小艾' })
  await assert.rejects(client.register({ ...alice, invite }), denied(409, 'taken'))
  await assert.rejects(client.login({ handle: alice.handle, password: 'bad-password' }), denied(401))
  const second = await client.login({ handle: alice.handle, password: alice.password })
  assert.notEqual(second.token, token)
  await new TeamClient(url, second.token).logout()
  await server[Symbol.asyncDispose]()

  const db = new DatabaseSync(database)
  const stored = db.prepare('SELECT hash FROM sessions').all()
  assert.equal(stored.length, 1)
  assert.notEqual(Buffer.from(stored[0].hash as Uint8Array).toString('base64url'), token)
  db.exec('UPDATE sessions SET expires = 1')
  db.close()

  const next = await start(t, createRelay({ database, invite }))
  await assert.rejects(new TeamClient(next, token).logout(), denied(401, 'unauthenticated'))
  await assert.rejects(new TeamClient(next, second.token).logout(), denied(401))
  assert.deepEqual((await new TeamClient(next).login({ handle: alice.handle, password: alice.password })).user, user)
})

test('relay: reject malformed or oversized requests and throttle before expensive authentication', async t => {
  const url = await start(t, createRelay({ database: ':memory:' })) + '/v1/login'
  const post = (body: string, type = 'application/json') =>
    fetch(url, { method: 'POST', headers: { 'content-type': type }, body })
  assert.equal((await post('{')).status, 400)
  assert.equal((await post('{}', 'text/plain')).status, 415)
  assert.equal((await post('x'.repeat(131073))).status, 413)
  let status = 0
  for (let i = 0; i < 123 && status !== 429; i++) status = (await post('{}')).status
  assert.equal(status, 429)
})

test('team client: reject insecure remote origins and do not follow redirects carrying secrets', async t => {
  assert.throws(() => new TeamClient('http://relay.example'), denied(400))
  assert.throws(() => new TeamClient('https://user:secret@relay.example'), denied(400))
  let calls = 0
  const url = await start(t, createServer((_req, res) => {
    calls++
    res.writeHead(307, { Location: '/redirected' }).end()
  }))
  await assert.rejects(new TeamClient(url).register(alice), denied(503))
  assert.equal(calls, 1)
})

test('relay pending: validators are private to a live session and exact page, including empty pages', async t => {
  const url = await start(t, createRelay({ database: ':memory:' }))
  const guest = new TeamClient(url)
  const { token } = await guest.register(alice)
  const second = await guest.login({ handle: alice.handle, password: alice.password })
  const page = (session: string, tag?: string, after = 0, limit = 2) =>
    fetch(url + '/v1/pending?after=' + after + '&limit=' + limit, {
      headers: { Authorization: 'Bearer ' + session, ...(tag && { 'If-None-Match': tag }) }
    })
  const full = await page(token)
  assert.deepEqual(await full.json(), [])
  const tag = full.headers.get('etag')
  assert.ok(tag)
  const matched = await page(token, tag)
  assert.equal(matched.status, 304)
  assert.equal(matched.headers.get('etag'), tag)
  assert.equal(matched.headers.get('cache-control'), 'no-store')
  assert.equal(matched.headers.get('vary'), 'Authorization')
  assert.equal(await matched.text(), '')
  for (const response of [await page(second.token, tag), await page(token, tag, 1), await page(token, tag, 0, 1)]) {
    assert.equal(response.status, 200)
    assert.notEqual(response.headers.get('etag'), tag)
    assert.deepEqual(await response.json(), [])
  }
  await new TeamClient(url, token).logout()
  assert.equal((await page(token, tag)).status, 401)
})

test('team pending: revalidate every cursor, isolate caller edits and notice an earlier reply on another device', async t => {
  const server = createRelay({ database: ':memory:' })
  const transfers: number[] = []
  server.on('request', (req, res) => {
    if (req.url?.startsWith('/v1/pending?')) res.once('finish', () => transfers.push(res.statusCode))
  })
  const url = await start(t, server)
  const guest = new TeamClient(url)
  const sender = new TeamClient(url, (await guest.register(alice)).token)
  const bob = { ...alice, handle: 'bob' }
  const reader = new TeamClient(url, (await guest.register(bob)).token)
  const other = new TeamClient(url, (await guest.login({ handle: bob.handle, password: bob.password })).token)
  await sender.friend('request', 'bob')
  await reader.friend('accept', 'alice')
  const ask = (clientId: string) => sender.send({ to: 'bob', kind: 'ask', clientId, text: '提问' + clientId })
  const first = await ask('a')
  const second = await ask('b')
  const head = await reader.pending(0, 2)
  head[0].text = 'caller edit'
  assert.deepEqual(await reader.pending(second.id, 2), [])
  const last = await ask('c')
  const again = await reader.pending(0, 2)
  assert.equal(again[0].text, first.text)
  again.splice(0)
  assert.deepEqual((await reader.pending(second.id, 2)).map(row => row.id), [last.id])
  await reader.read('alice', last.id)
  assert.equal((await reader.pending(0, 2)).length, 2)
  assert.equal((await reader.pending(second.id, 2)).length, 1)
  assert.deepEqual(transfers, [200, 200, 304, 200, 304, 304])
  await other.send({ to: 'alice', kind: 'reply', clientId: 'reply', text: '已答', replyTo: first.id })
  assert.deepEqual((await reader.pending(0, 2)).map(row => row.id), [second.id, last.id])
  await sender.friend('remove', 'bob')
  assert.deepEqual(await reader.pending(0, 2), [])
})

test('relay channels: filter before pagination and preserve independent read cursors above the legacy floor', async t => {
  const database = storage(t)
  const server = createRelay({ database })
  const url = await start(t, server)
  const guest = new TeamClient(url)
  const owner = new TeamClient(url, (await guest.register(alice)).token)
  const { token } = await guest.register({ ...alice, handle: 'bob' })
  const peer = new TeamClient(url, token)
  await owner.friend('request', 'bob')
  await peer.friend('accept', 'alice')
  const inbox = async (reader = peer) => (await reader.snapshot({ agentAccess: true })).friends[0]
  const { friendshipId, channels } = await inbox()
  assert.deepEqual(channels, { chat: { unread: 0, last: null }, agent: { unread: 0, last: null } })
  const send = (kind: 'text' | 'ask', clientId: string) => owner.send({ to: 'bob', friendshipId, kind, clientId, text: clientId })
  const first = await send('text', 'first')
  const ask = await send('ask', 'ask')
  await peer.read('alice', ask.id, friendshipId)
  const middle = await send('text', 'middle')
  const reply = await peer.send({ to: 'alice', kind: 'reply', clientId: 'reply', text: '回答', replyTo: ask.id })
  const next = await send('ask', 'next')
  const last = await send('text', 'last')
  const latest = await send('ask', 'latest')
  const page = (channel: TeamChannel, before?: number) => peer.history('alice', before, 2, friendshipId, undefined, channel)
  assert.deepEqual(await page('chat'), { messages: [middle, last], hasMore: true })
  assert.deepEqual(await page('chat', middle.id), { messages: [first], hasMore: false })
  assert.deepEqual(await page('agent'), { messages: [next, latest], hasMore: true })
  assert.deepEqual(await page('agent', next.id), { messages: [ask, reply], hasMore: false })
  assert.deepEqual((await inbox()).channels, { chat: { unread: 2, last }, agent: { unread: 2, last: latest } })
  const old = await fetch(url + '/v1/snapshot?agentAccess=1&askRevision=1', { headers: { Authorization: 'Bearer ' + token } })
  const legacy = (await old.json() as { friends: { unread: number; last: unknown }[] }).friends[0]
  assert.equal('channels' in legacy, false)
  assert.equal(legacy.unread, 4)
  assert.deepEqual(legacy.last, latest)
  await assert.rejects(peer.read('alice', latest.id, friendshipId, 'chat'), denied(404, 'unknown_message'))
  await assert.rejects(peer.read('alice', last.id, friendshipId, 'agent'), denied(404, 'unknown_message'))
  await peer.read('alice', latest.id, friendshipId, 'agent')
  await peer.read('alice', next.id, friendshipId, 'agent')
  assert.equal((await peer.snapshot()).friends[0].unread, 2)
  await peer.read('alice', middle.id, friendshipId)
  assert.equal((await owner.snapshot({ agentAccess: true })).friends[0].channels?.agent.unread, 1)
  await server[Symbol.asyncDispose]()
  const reopened = new TeamClient(await start(t, createRelay({ database })), token)
  assert.deepEqual((await inbox(reopened)).channels, { chat: { unread: 1, last }, agent: { unread: 0, last: latest } })
  await reopened.read('alice', last.id, friendshipId, 'chat')
  assert.equal((await inbox(reopened)).unread, 0)
})

test('agent access: only the recipient controls one direction; a revoked question never becomes eligible again', async t => {
  const url = await start(t, createRelay({ database: ':memory:' }))
  const guest = new TeamClient(url)
  const sender = new TeamClient(url, (await guest.register(alice)).token)
  const { token } = await guest.register({ ...alice, handle: 'bob' })
  const reader = new TeamClient(url, token)
  const third = new TeamClient(url, (await guest.register({ ...alice, handle: 'carol' })).token)
  const access = async (client: TeamClient) => (await client.snapshot({ agentAccess: true })).friends[0].agentAccess
  const legacyPending = async () => (await fetch(url + '/v1/pending', { headers: { Authorization: 'Bearer ' + token } })).json()
  await sender.friend('request', 'bob')
  await reader.friend('accept', 'alice')
  const { friendshipId } = (await sender.snapshot()).friends[0]
  const initial = { allowed: true, canAsk: true, revision: 0, through: 0, canAskRevision: 0 }
  assert.deepEqual(await access(reader), initial)
  // Earlier permission-aware clients used a strict schema without the peer revision.
  const legacy = await fetch(url + '/v1/snapshot?agentAccess=1', { headers: { Authorization: 'Bearer ' + token } })
  const old = await legacy.json() as { friends: { agentAccess: object }[] }
  assert.deepEqual(old.friends[0].agentAccess, { allowed: true, canAsk: true, revision: 0, through: 0 })
  await assert.rejects(third.agentAccess('alice', friendshipId, false), denied(403, 'not_friends'))
  const ask = { to: 'bob', kind: 'ask', clientId: 'a', text: '提问' } as const
  const first = await sender.send(ask)
  const check = (clientId: string) => sender.agentReply('bob', friendshipId, clientId)
  await assert.rejects(guest.agentReply('bob', friendshipId, first.clientId), denied(401))
  await assert.rejects(third.agentReply('bob', friendshipId, first.clientId), denied(403))
  await assert.rejects(reader.agentReply('alice', friendshipId, first.clientId), denied(404, 'unknown_request'))
  await assert.rejects(check(''), denied(400))
  const missingId = await fetch(url + '/v1/agent-reply?peer=alice&clientId=a', {
    headers: { Authorization: 'Bearer ' + token },
  })
  assert.equal(missingId.status, 400)
  assert.deepEqual(await check(first.clientId), { id: first.id, status: 'pending' })
  const reply = { to: 'alice', kind: 'reply', clientId: 'b', text: '答复', replyTo: first.id } as const
  assert.deepEqual(await legacyPending(), [{ ...first, friendshipId }])
  assert.deepEqual(await reader.pending(), [{ ...first, friendshipId }])
  await reader.agentAccess('alice', friendshipId, false, 0)
  await reader.agentAccess('alice', friendshipId, false)
  assert.deepEqual(await check(first.clientId), { id: first.id, status: 'revoked' })
  assert.deepEqual(await access(reader), { ...initial, allowed: false, revision: 1, through: first.id })
  assert.deepEqual(await access(sender), { ...initial, canAsk: false, canAskRevision: 1 })
  assert.equal('agentAccess' in (await reader.snapshot()).friends[0], false)
  await assert.rejects(reader.agentAccess('alice', friendshipId, true, 0), denied(409, 'agent_access_changed'))
  assert.deepEqual(await reader.pending(), [])
  assert.deepEqual(await sender.send(ask), first)
  await assert.rejects(sender.send({ ...ask, clientId: 'next' }), denied(403, 'agent_access_denied'))
  await assert.rejects(reader.send(reply), denied(409, 'agent_request_revoked'))
  const dm = await sender.send({ ...ask, kind: 'text', clientId: 'dm' })
  const reverse = await reader.send({ ...ask, to: 'alice' })
  await assert.rejects(check(dm.clientId), denied(404, 'unknown_request'))
  assert.deepEqual(await reader.agentReply('alice', friendshipId, reverse.clientId), { id: reverse.id, status: 'pending' })
  assert.deepEqual((await reader.history('alice')).messages, [first, dm, reverse])
  assert.deepEqual(await sender.pending(), [{ ...reverse, friendshipId }])
  await reader.agentAccess('alice', friendshipId, true, 1)
  assert.deepEqual(await check(first.clientId), { id: first.id, status: 'revoked' })
  const preview = { ...ask, friendshipId, askRevision: 0, clientId: 'next' }
  await assert.rejects(sender.send(preview), denied(409, 'agent_access_changed'))
  await assert.rejects(sender.send({ ...preview, kind: 'text' }), denied(400, 'invalid_revision'))
  const next = await sender.send({ ...preview, askRevision: (await access(sender))?.canAskRevision })
  assert.equal('askRevision' in next, false)
  await assert.rejects(reader.send(reply), denied(409, 'agent_request_revoked'))
  assert.deepEqual(await reader.pending(), [{ ...next, friendshipId }])
  assert.deepEqual(await legacyPending(), [])
  await reader.send({ ...reply, replyTo: next.id })
  await reader.agentAccess('alice', friendshipId, false, 2)
  assert.deepEqual(await check(next.clientId), { id: next.id, status: 'answered', text: reply.text })
  await assert.rejects(reader.agentReply('alice', friendshipId, reply.clientId), denied(404, 'unknown_request'))
  await reader.friend('remove', 'alice', friendshipId)
  await reader.friend('request', 'alice')
  await sender.friend('accept', 'bob')
  await assert.rejects(reader.agentAccess('alice', friendshipId, false), denied(409, 'friendship_changed'))
  await assert.rejects(check(next.clientId), denied(409, 'friendship_changed'))
  const newId = (await sender.snapshot()).friends[0].friendshipId
  await assert.rejects(sender.agentReply('bob', newId, next.clientId), denied(404, 'unknown_request'))
  assert.deepEqual(await access(reader), initial)
})

test('agent reply: distinguish an old relay and cancellation from missing or malformed replies', async t => {
  const url = await start(t, createServer((req, res) => {
    if (req.url?.includes('clientId=old')) return res.writeHead(404).end('{"code":"not_found","message":"接口不存在"}')
    res.end('{"id":1,"status":"pending","text":"not an answer"}')
  }))
  const client = new TeamClient(url)
  const id = '578637f4-aea7-4589-86a5-d4ce949a1aca'
  await assert.rejects(client.agentReply('bob', id, 'old'), denied(501, 'agent_reply_unsupported'))
  await assert.rejects(client.agentReply('bob', id, 'bad'), denied(502, 'protocol'))
  await assert.rejects(client.agentReply('bob', id, 'old', AbortSignal.abort()), { name: 'AbortError' })
})

test('team pending: retry an unproven 304, reject corrupt pages and downgrade to a relay without validators', async t => {
  const tag = '"spark-' + 'a'.repeat(64) + '"'
  const other = '"spark-' + 'b'.repeat(64) + '"'
  const requests: (string | undefined)[] = []
  const url = await start(t, createServer((req, res) => {
    requests.push(req.headers['if-none-match'])
    switch (requests.length) {
      case 1: return res.writeHead(200, { ETag: tag }).end('[]')
      case 2: return res.writeHead(304, { ETag: other }).end()
      case 3: return res.writeHead(200, { ETag: tag }).end('[]')
      case 4: return res.writeHead(200, { ETag: other }).end('[{}]')
      case 5: return res.writeHead(304, { ETag: tag }).end()
      default: return res.end('[]')
    }
  }))
  const client = new TeamClient(url, 'test')
  assert.deepEqual(await client.pending(), [])
  assert.deepEqual(await client.pending(), [])
  await assert.rejects(client.pending(), denied(502, 'protocol'))
  assert.deepEqual(await client.pending(), [])
  assert.deepEqual(await client.pending(), [])
  assert.deepEqual(await client.pending(), [])
  assert.deepEqual(requests, [undefined, tag, undefined, tag, tag, tag, undefined])
})

test('team client: refresh only on complete message frames across stream chunks', async t => {
  const chunks = [
    ': heartbeat\r\n\r\n', 'data: refresh\r', '\nevent: other\r\n\r\n',
    'data:refresh\ndata\n\n', 'data:  refresh\n\n',
    'id: 1\r\nevent: message\r\ndata:ref', 'resh\r', '\n\r', '\n',
    'data: refresh\r\r',
    'event:\ndata: refresh\n\r\ndata:refresh\n\n',
    ':'.repeat(4083) + '\ndata:refresh\n', '\n',
    'data: refresh\n',
  ]
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(Buffer.from(chunk))
      controller.close()
    },
  })
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }))
  const events = new EventEmitter()
  const offline = once(events, 'offline', { signal: AbortSignal.timeout(3000) })
  let refreshes = 0
  t.after(new TeamClient('http://127.0.0.1').subscribe(() => refreshes++, state => events.emit(state)))
  await offline
  assert.equal(refreshes, 4)
})

test('team client: oversized notifications close the stream before dispatch even within one chunk', async t => {
  const url = await start(t, createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(':'.repeat(4084) + '\ndata:refresh\n\n')
  }))
  const events = new EventEmitter()
  const offline = once(events, 'offline', { signal: AbortSignal.timeout(3000) })
  let refreshes = 0
  const unsubscribe = new TeamClient(url).subscribe(() => refreshes++, state => events.emit(state))
  try {
    await offline
    assert.equal(refreshes, 0)
  } finally { unsubscribe() }
})

test('relay social: consent, private conversations, assistant replies and reconnect', { timeout: 25000 }, async t => {
  const database = storage(t)
  const server = createRelay({ database })
  const url = await start(t, server)
  const guest = new TeamClient(url)
  const [a, b, c] = await Promise.all([alice, { ...alice, handle: 'bob', displayName: '阿布' },
    { ...alice, handle: 'chris', displayName: '小陈' }].map(user => guest.register(user)))
  const owner = new TeamClient(url, a.token)
  const peer = new TeamClient(url, b.token)
  const third = new TeamClient(url, c.token)
  const events = new EventEmitter()
  const wait = (name: string) => once(events, name, { signal: AbortSignal.timeout(5000) })
  const initial = wait('refresh')
  const unsubscribe = peer.subscribe(() => events.emit('refresh'), state => events.emit(state))
  t.after(unsubscribe)
  await initial

  const send = { to: 'bob', text: '你好！', kind: 'text' as const, clientId: 'client:1' }
  await assert.rejects(guest.snapshot(), denied(401))
  await assert.rejects(owner.friend('request', 'alice'), denied(400, 'self'))
  await assert.rejects(owner.friend('request', 'missing'), denied(404))
  const changed = wait('refresh')
  await owner.friend('request', 'bob')
  await changed
  assert.deepEqual((await peer.snapshot()).incoming, [a.user])
  assert.deepEqual((await owner.snapshot()).outgoing, [b.user])
  await assert.rejects(peer.friend('request', 'alice'), denied(409))
  await assert.rejects(owner.friend('accept', 'bob'), denied(403))
  await assert.rejects(peer.friend('cancel', 'alice'), denied(403))
  await assert.rejects(owner.send(send), denied(403, 'not_friends'))
  await peer.friend('reject', 'alice')
  await owner.friend('request', 'bob')
  await owner.friend('cancel', 'bob')
  assert.deepEqual((await peer.snapshot()).incoming, [])
  await owner.friend('request', 'bob')
  await peer.friend('accept', 'alice')
  const { friendshipId } = (await owner.snapshot()).friends[0]
  assert.deepEqual((await peer.snapshot()).friends, [{ ...a.user, friendshipId, last: null, unread: 0 }])

  const spoofed = { ...send, from: 'chris' }
  await assert.rejects(owner.send(spoofed), denied(400))
  await assert.rejects(third.history('alice'), denied(403))
  await assert.rejects(owner.send({ ...send, text: '   ' }), denied(400))
  const [first, repeated] = await Promise.all([owner.send(send), owner.send(send)])
  assert.deepEqual(first, repeated)
  await assert.rejects(owner.send({ ...send, text: '新内容' }), denied(409, 'id_conflict'))
  const ask = await owner.send({ ...send, friendshipId, kind: 'ask', clientId: 'client:2' })
  assert.deepEqual(await peer.pending(), [{ ...ask, friendshipId }])
  assert.deepEqual(await peer.pending(ask.id), [])
  assert.deepEqual(await third.pending(), [])
  const latest = await peer.history('alice', undefined, 1)
  assert.deepEqual(latest, { messages: [ask], hasMore: true })
  assert.deepEqual(await peer.history('alice', ask.id, 1), { messages: [first], hasMore: false })
  assert.equal((await peer.snapshot()).friends[0].unread, 2)
  await peer.read('alice', ask.id)
  await peer.read('alice', first.id)
  assert.deepEqual((await peer.snapshot()).friends[0], { ...a.user, friendshipId, last: ask, unread: 0 })

  const reply = { to: 'alice', text: '助手收到', kind: 'reply' as const, clientId: 'r1', replyTo: ask.id }
  await assert.rejects(peer.send({ ...reply, replyTo: first.id }), denied(404))
  await assert.rejects(owner.send({ ...reply, to: 'bob' }), denied(404))
  await third.friend('request', 'alice')
  await owner.friend('accept', 'chris')
  await assert.rejects(third.send(reply), denied(404))
  await assert.rejects(third.read('alice', ask.id), denied(404))
  const outcomes = await Promise.allSettled([peer.send(reply), peer.send({ ...reply, clientId: 'r2' })])
  const winner = outcomes.find(result => result.status === 'fulfilled')
  const loser = outcomes.find(result => result.status === 'rejected')
  assert.ok(winner && loser && denied(409, 'answered')(loser.reason))
  assert.deepEqual(await peer.send({ ...reply, clientId: winner.value.clientId }), winner.value)
  assert.deepEqual(await peer.pending(), [])
  assert.deepEqual(await owner.pending(), [])
  await assert.rejects(owner.send({ ...reply, to: 'bob', replyTo: winner.value.id }), denied(404))

  const offline = wait('offline')
  await server[Symbol.asyncDispose]()
  await offline
  const back = wait('refresh')
  await start(t, createRelay({ database }), Number(new URL(url).port))
  await back
  assert.deepEqual((await owner.history('bob')).messages, [first, ask, winner.value])
  const old = await owner.send({ ...send, kind: 'ask', clientId: 'old' })
  await owner.friend('remove', 'bob')
  await assert.rejects(peer.history('alice'), denied(403))
  await assert.rejects(owner.send(send), denied(403))
  await peer.friend('request', 'alice')
  await owner.friend('accept', 'bob')
  assert.deepEqual((await peer.history('alice')).messages, [])
  assert.deepEqual(await peer.pending(), [])
  await assert.rejects(peer.send({ ...reply, clientId: 'late', replyTo: old.id }), denied(404))
  await assert.rejects(owner.send({ ...send, clientId: 'late', friendshipId }), denied(409, 'friendship_changed'))
  const current = (await owner.snapshot()).friends.find(f => f.handle === 'bob')!.friendshipId
  const fresh = await owner.send({ ...send, clientId: 'fresh', friendshipId: current })
  await assert.rejects(peer.history('alice', undefined, 1, friendshipId), denied(409, 'friendship_changed'))
  await assert.rejects(peer.read('alice', fresh.id, friendshipId), denied(409, 'friendship_changed'))
  await assert.rejects(peer.history('alice', undefined, 1, friendshipId, undefined, 'chat'), denied(409, 'friendship_changed'))
  await assert.rejects(peer.read('alice', fresh.id, friendshipId, 'chat'), denied(409, 'friendship_changed'))
  await assert.rejects(peer.read('alice', first.id, current, 'chat'), denied(404, 'unknown_message'))
  await assert.rejects(peer.friend('remove', 'alice', friendshipId), denied(409, 'friendship_changed'))
  assert.equal((await peer.snapshot()).friends[0].unread, 1)
  assert.deepEqual((await peer.history('alice', undefined, 1, current)).messages, [fresh])
  await peer.read('alice', fresh.id, current)
  assert.equal((await peer.snapshot()).friends[0].unread, 0)
  await peer.friend('remove', 'alice', current)
  assert.deepEqual((await peer.snapshot()).friends, [])
  const expired = wait('expired')
  await peer.logout()
  await expired
})
