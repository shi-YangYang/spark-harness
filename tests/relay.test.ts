import { strict as assert } from 'node:assert'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import http, { createServer, request, type IncomingMessage, type RequestOptions, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import type { RelayServer } from '../src/relay/events.ts'
import { createRelay } from '../src/relay/index.ts'
import { fetchRelay } from '../src/shared/relay-http.ts'
import { TeamClient, TeamError, type SendMessage, type TeamChannel } from '../src/shared/team.ts'
import { adminAuthorization, adminPassword, createAccount, loginPhone, provision } from './team-account.ts'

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
  const server = createRelay({ database, adminPassword })
  const url = await start(t, server)
  const options = { method: 'POST', headers: { 'content-type': 'application/json', Authorization: adminAuthorization(adminPassword) } }
  const first = once(server, 'request')
  const slow = request(url + '/v1/admin/accounts', options)
  const interrupted = once(slow, 'error')
  slow.write('{')
  await first

  const second = once(server, 'request')
  const normal = request(url + '/v1/admin/accounts', options)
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

test('relay: refuse legacy registration, admin creation, scrypt login, token expiry and revocation survive restart', async t => {
  const database = storage(t)
  const server = createRelay({ database, adminPassword })
  const url = await start(t, server)
  const client = new TeamClient(url)
  assert.deepEqual(await (await fetch(url + '/healthz')).json(), { ok: true })
  for (const invite of [undefined, 'test-team', adminPassword]) {
    const blocked = await fetch(url + '/v1/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...alice, invite }),
    })
    assert.equal(blocked.status, 410)
  }
  await assert.rejects(createAccount(url, alice, 'test-team'), denied(401, 'admin_auth'))
  await assert.rejects(createAccount(url, { ...alice, handle: 'ab' }), denied(400))
  const { user, token } = await provision(url, alice)
  assert.deepEqual(user, { handle: 'alice', displayName: '小艾' })
  await assert.rejects(createAccount(url, alice), denied(409, 'taken'))
  await assert.rejects(client.login({ handle: alice.handle, password: 'bad-password' }), denied(401))
  const second = await loginPhone(url, alice)
  assert.notEqual(second.token, token)
  await new TeamClient(url, second.token).logout()
  await server[Symbol.asyncDispose]()

  const db = new DatabaseSync(database)
  const stored = db.prepare('SELECT hash FROM sessions').all()
  assert.equal(stored.length, 1)
  assert.notEqual(Buffer.from(stored[0].hash as Uint8Array).toString('base64url'), token)
  db.exec('UPDATE sessions SET expires = 1')
  db.close()

  const next = await start(t, createRelay({ database }))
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
  await assert.rejects(new TeamClient(url).login({ handle: alice.handle, password: alice.password }), denied(503))
  assert.equal(calls, 1)
})

test('local relay on 6667: JSON, conditional requests, SSE cancellation and public reads', async t => {
  const server = createRelay({ database: ':memory:', adminPassword })
  const target = await start(t, server)
  // Keep the real default port free: route only the socket destination to the isolated relay.
  const forward = http.request
  t.mock.method(http, 'request', (url: URL, options: RequestOptions, reply: (res: IncomingMessage) => void) => {
    assert.equal(url.port, '6667')
    return forward(target + url.pathname + url.search, options, reply)
  })
  const events = new EventEmitter()
  const pages: number[] = []
  server.on('request', (req, res) => {
    assert.equal(req.headers.cookie, undefined)
    if (req.url === '/v1/updates/latest') assert.equal(req.headers.authorization, undefined)
    if (req.url?.startsWith('/v1/pending?')) res.once('finish', () => pages.push(res.statusCode))
    if (req.url === '/v1/events') res.once('close', () => events.emit('closed'))
  })

  const { token } = await provision('http://127.0.0.1:6667', alice)
  const client = new TeamClient('http://localhost:6667', token)
  assert.deepEqual(await client.pending(), [])
  assert.deepEqual(await client.pending(), [])
  assert.deepEqual(pages, [200, 304])
  const signal = AbortSignal.timeout(5000)
  const stop = client.subscribe(() => events.emit('refresh'))
  try { await once(events, 'refresh', { signal }) } finally { stop() }
  await once(events, 'closed', { signal })

  const read = (path: string) => fetchRelay('http://[::1]:6667' + path, { signal, headers: {} })
  const latest = await read('/v1/updates/latest')
  assert.equal(latest.status, 204)
  assert.equal(latest.body, null)
  await assert.rejects(read('/'), /重定向/)
})

test('relay pages: fixed download redirects and a single admin entry', async t => {
  const origin = await start(t, createRelay({ database: ':memory:', adminPassword }))
  const requestPage = (path: string, method = 'GET') => fetch(origin + path, { method, redirect: 'manual' })
  for (const method of ['GET', 'HEAD']) {
    for (const path of ['/', '/?ref=test', '/download']) {
      const response = await requestPage(path, method)
      assert.equal(response.status, 308)
      assert.equal(response.headers.get('location'), '/download/')
    }
  }
  const admin = await requestPage('/myadmin/')
  assert.equal(admin.status, 308)
  assert.equal(admin.headers.get('location'), '/myadmin')
  for (const path of ['/admin', '/admin/', '/admin/admin.js', '/myadmin/unknown']) {
    assert.equal((await requestPage(path)).status, 404)
  }
  assert.equal((await requestPage('/', 'POST')).headers.get('location'), null)
  assert.equal((await requestPage('/v1/admin/bundle')).status, 401)
})

test('relay pending: validators are private to a live session and exact page, including empty pages', async t => {
  const url = await start(t, createRelay({ database: ':memory:', adminPassword }))
  const { token } = await provision(url, alice)
  const second = await loginPhone(url, alice)
  const page = (session: string, tag?: string, after = 0, limit = 2, tasks = true) =>
    fetch(url + '/v1/pending?after=' + after + '&limit=' + limit, {
      headers: { Authorization: 'Bearer ' + session, ...(tag && { 'If-None-Match': tag }),
        ...(tasks && { 'X-Spark-Task-Access': '1' }) }
    })
  const full = await page(token)
  assert.deepEqual(await full.json(), [])
  assert.equal(full.headers.get('X-Spark-Task-Access'), '1')
  const tag = full.headers.get('etag')
  assert.ok(tag)
  const matched = await page(token, tag)
  assert.equal(matched.status, 304)
  assert.equal(matched.headers.get('etag'), tag)
  assert.equal(matched.headers.get('cache-control'), 'no-store')
  assert.equal(matched.headers.get('vary'), 'Authorization, X-Spark-Task-Access')
  assert.equal(matched.headers.get('X-Spark-Task-Access'), '1')
  assert.equal(await matched.text(), '')
  for (const response of [await page(second.token, tag), await page(token, tag, 1), await page(token, tag, 0, 1),
    await page(token, tag, 0, 2, false)]) {
    assert.equal(response.status, 200)
    assert.notEqual(response.headers.get('etag'), tag)
    assert.deepEqual(await response.json(), [])
  }
  await new TeamClient(url, token).logout()
  assert.equal((await page(token, tag)).status, 401)
})

test('team pending: revalidate every cursor, isolate caller edits and notice an earlier reply on this login', async t => {
  const server = createRelay({ database: ':memory:', adminPassword })
  const transfers: number[] = []
  server.on('request', (req, res) => {
    if (req.url?.startsWith('/v1/pending?')) res.once('finish', () => transfers.push(res.statusCode))
  })
  const url = await start(t, server)
  const sender = new TeamClient(url, (await provision(url, alice)).token)
  const bob = { ...alice, handle: 'bob' }
  const { token } = await provision(url, bob)
  const reader = new TeamClient(url, token)
  const other = new TeamClient(url, (await loginPhone(url, bob)).token)
  await sender.friend('request', 'bob')
  await reader.friend('accept', 'alice')
  const { friendshipId } = (await reader.snapshot()).friends[0]
  const { revision: taskRevision } = await reader.taskAccess('alice', friendshipId, true, 0)
  const ask = (clientId: string) => sender.send({ to: 'bob', friendshipId, taskRevision, kind: 'ask', clientId, text: '提问' + clientId })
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
  const reply = { to: 'alice', kind: 'reply', clientId: 'reply', text: '已答', replyTo: first.id } as const
  await assert.rejects(other.send(reply), denied(409, 'agent_request_revoked'))
  await new TeamClient(url, token).send(reply)
  await assert.rejects(other.send(reply), denied(409, 'agent_request_revoked'))
  assert.deepEqual((await reader.pending(0, 2)).map(row => row.id), [second.id, last.id])
  await sender.friend('remove', 'bob')
  assert.deepEqual(await reader.pending(0, 2), [])
})

test('relay upgrade: isolate stored private messages from Agent history, previews, grants and read receipts', async t => {
  const database = storage(t)
  const server = createRelay({ database, adminPassword })
  const url = await start(t, server)
  const owner = new TeamClient(url, (await provision(url, alice)).token)
  const { token } = await provision(url, { ...alice, handle: 'bob' })
  const peer = new TeamClient(url, token)
  const carol = new TeamClient(url, (await provision(url, { ...alice, handle: 'carol' })).token)
  await owner.friend('request', 'bob')
  await peer.friend('accept', 'alice')
  await carol.friend('request', 'bob')
  await peer.friend('accept', 'carol')
  const inbox = async (reader = peer) => (await reader.snapshot({ agentAccess: true })).friends
  const [{ friendshipId }, other] = await inbox()
  const db = new DatabaseSync(database)
  t.after(() => db.close())
  const legacy = db.prepare(`
    INSERT INTO messages (friendshipId, sender, recipient, text, kind, clientId, createdAt)
    VALUES (?, ?, 'bob', '旧私信', 'text', ?, 1)
  `)
  legacy.run(friendshipId, 'alice', 'first')
  const grant = await peer.taskAccess('alice', friendshipId, true, 0)
  assert.deepEqual(grant, { revision: 1, through: 0 })
  const send = (clientId: string) => owner.send({
    to: 'bob', friendshipId, kind: 'ask', clientId, text: clientId, taskRevision: grant.revision,
  })
  const ask = await send('ask')
  db.prepare('UPDATE friendships SET readHi = ? WHERE id = ?').run(ask.id, friendshipId)
  const middle = Number(legacy.run(friendshipId, 'alice', 'middle').lastInsertRowid)
  const reply = await peer.send({ to: 'alice', kind: 'reply', clientId: 'reply', text: '回答', replyTo: ask.id })
  const next = await send('next')
  legacy.run(friendshipId, 'alice', 'later')
  const latest = await send('latest')
  const last = Number(legacy.run(friendshipId, 'alice', 'last').lastInsertRowid)
  legacy.run(other.friendshipId, 'carol', 'only-private')
  db.prepare("INSERT INTO channel_reads VALUES (?, 'bob', 'chat', ?)").run(friendshipId, last)
  const headers = { Authorization: 'Bearer ' + token }
  const get = (path: string) => fetch(url + '/v1/' + path, { headers })
  const read = (through: number, channel?: string) => fetch(url + '/v1/read', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ peer: 'alice', friendshipId, through, channel }),
  })
  const summary = { unread: 2, last: latest }
  const [active, silent] = await inbox()
  assert.deepEqual(active.channels, { agent: summary })
  assert.equal(silent.handle, 'carol')
  assert.equal(silent.last, null)
  assert.equal(silent.unread, 0)
  for (const query of ['', '?agentAccess=1&askRevision=1', '?taskAccess=1&channels=1']) {
    const data = await (await get('snapshot' + query)).json()
    assert.doesNotMatch(JSON.stringify(data), /旧私信|only-private|"chat"/)
    assert.deepEqual(data.friends.map((f: { handle: string }) => f.handle), ['alice', 'carol'])
    assert.equal(data.friends[0].unread, 2)
    assert.deepEqual(data.friends[0].last, latest)
    assert.equal('channels' in data.friends[0], query.includes('channels=1'))
    assert.equal(data.friends[1].unread, 0)
    assert.equal(data.friends[1].last, null)
  }

  const path = 'history?peer=alice&limit=2'
  assert.deepEqual(await (await get(path)).json(), { messages: [next, latest], hasMore: true })
  assert.deepEqual(await peer.history('alice', undefined, 2, friendshipId), { messages: [next, latest], hasMore: true })
  assert.deepEqual(await peer.history('alice', next.id, 2, friendshipId, undefined, 'agent'),
    { messages: [ask, reply], hasMore: false })
  assert.deepEqual(await peer.history('carol'), { messages: [], hasMore: false })
  assert.deepEqual((await peer.pending()).map(m => m.id), [next.id, latest.id])
  await assert.rejects(owner.agentReply('bob', friendshipId, 'last'), denied(404, 'unknown_request'))
  await assert.rejects(peer.send({ to: 'alice', kind: 'reply', clientId: 'old', text: '回答', replyTo: last }),
    denied(404, 'unknown_request'))
  await assert.rejects(send('middle'), denied(409, 'id_conflict'))
  assert.equal((await get(path + '&channel=chat')).status, 400)
  assert.equal((await get(path + '&channel=chat&channel=agent')).status, 400)
  assert.equal((await read(latest.id, 'chat')).status, 400)
  assert.equal((await read(last)).status, 404)
  await assert.rejects(peer.read('alice', middle, friendshipId), denied(404, 'unknown_message'))
  await assert.rejects(peer.read('alice', last, friendshipId, 'agent'), denied(404, 'unknown_message'))
  assert.equal((await peer.snapshot()).friends[0].unread, 2)
  assert.equal((await read(next.id)).status, 200)
  await peer.read('alice', ask.id, friendshipId, 'agent')
  assert.equal((await peer.snapshot()).friends[0].unread, 1)
  assert.equal((await owner.snapshot()).friends[0].unread, 1)
  await server[Symbol.asyncDispose]()
  const reopened = new TeamClient(await start(t, createRelay({ database })), token)
  assert.deepEqual((await inbox(reopened))[0].channels, { agent: { unread: 1, last: latest } })
  await reopened.read('alice', latest.id, friendshipId)
  assert.equal((await inbox(reopened))[0].unread, 0)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE kind = 'text'").get()?.n, 5)
  assert.equal(db.prepare("SELECT through FROM channel_reads WHERE channel = 'chat'").get()?.through, last)
  assert.equal(db.prepare('SELECT readHi FROM friendships WHERE id = ?').get(friendshipId)?.readHi, ask.id)
})

test('access requests: one notification per direction, no chat or grant, and only desktop decisions', async t => {
  const server = createRelay({ database: ':memory:', adminPassword })
  const url = await start(t, server)
  const sender = new TeamClient(url, (await provision(url, alice)).token)
  const bob = { ...alice, handle: 'bob' }
  const { token } = await provision(url, bob)
  const reader = new TeamClient(url, token)
  const phone = new TeamClient(url, (await loginPhone(url, bob)).token)
  const friend = async (client: TeamClient) => (await client.snapshot({ agentAccess: true })).friends[0]
  await sender.friend('request', 'bob')
  await reader.friend('accept', 'alice')
  const { friendshipId, accessRequest } = await friend(reader)
  assert.deepEqual(accessRequest, {})
  const toBob = { action: 'request', peer: 'bob', friendshipId, revision: 0 } as const
  const toAlice = { ...toBob, peer: 'alice' }
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  for (const invalid of [{ ...toAlice, text: 'no message' }, { ...toAlice, requestId: friendshipId },
    { ...toAlice, recipient: 'bob' }, { ...toAlice, revision: undefined }, { ...toAlice, action: 'decline' },
    { ...toAlice, action: 'allow' }, { ...toAlice, friendshipId: undefined }]) {
    const response = await fetch(url + '/v1/access-request', { method: 'POST', headers, body: JSON.stringify(invalid) })
    assert.equal(response.status, 400)
  }
  await assert.rejects(new TeamClient(url).accessRequest(toBob), denied(401))
  await assert.rejects(reader.accessRequest({ ...toAlice, peer: 'carol' }), denied(403, 'not_friends'))
  await assert.rejects(reader.accessRequest({ ...toAlice, revision: 1 }), denied(409, 'agent_access_changed'))
  const notify = t.mock.method(server as RelayServer, 'refresh')
  await Promise.all([sender.accessRequest(toBob), sender.accessRequest(toBob)])
  assert.deepEqual(notify.mock.calls.map(call => call.arguments), [['alice', 'bob']])
  const requestId = (await friend(reader)).accessRequest!.incoming!
  assert.ok(requestId)
  assert.deepEqual((await friend(sender)).accessRequest, { outgoing: 'pending' })
  assert.deepEqual((await friend(phone)).accessRequest, {})
  const old = await (await fetch(url + '/v1/snapshot?channels=1&taskAccess=1', { headers })).json()
  assert.ok(!('accessRequest' in old.friends[0]))
  assert.ok(!JSON.stringify(old).includes(requestId))
  assert.deepEqual(await reader.pending(), [])
  assert.deepEqual(await reader.history('alice'), { messages: [], hasMore: false })
  assert.deepEqual((await friend(reader)).channels?.agent, { unread: 0, last: null })
  await assert.rejects(sender.send({ to: 'bob', friendshipId, kind: 'ask', taskRevision: 0, text: '任务', clientId: 'a' }),
    denied(403, 'agent_access_denied'))

  await phone.accessRequest(toAlice)
  const reverse = (await friend(sender)).accessRequest!.incoming!
  assert.ok(reverse && reverse !== requestId)
  assert.deepEqual((await friend(reader)).accessRequest, { incoming: requestId, outgoing: 'pending' })
  assert.deepEqual((await friend(phone)).accessRequest, { outgoing: 'pending' })
  const decline = { ...toAlice, action: 'decline', requestId } as const
  await assert.rejects(phone.accessRequest(decline), denied(403, 'desktop_only'))
  await assert.rejects(phone.taskAccess('alice', friendshipId, true, 0, requestId), denied(403, 'desktop_only'))
  await assert.rejects(phone.taskAccess('alice', friendshipId, true, 0), denied(403, 'desktop_only'))
  await assert.rejects(reader.taskAccess('alice', friendshipId, false, 0, requestId), denied(400))
  await assert.rejects(reader.taskAccess('alice', friendshipId, true, 0, reverse), denied(409))
  await assert.rejects(sender.accessRequest({ ...decline, peer: 'bob' }), denied(409))
  await reader.accessRequest(decline)
  await assert.rejects(sender.accessRequest(toBob), denied(409, 'access_request_declined'))
  await assert.rejects(reader.taskAccess('alice', friendshipId, true, 0, requestId), denied(409))
  assert.equal(notify.mock.callCount(), 3)
  assert.deepEqual((await friend(reader)).accessRequest, { outgoing: 'pending' })
  assert.deepEqual((await friend(sender)).accessRequest, { incoming: reverse, outgoing: 'declined' })
  assert.equal((await friend(sender)).agentAccess!.canAsk, false)

  await reader.taskAccess('alice', friendshipId, true, 0)
  assert.deepEqual((await friend(sender)).accessRequest, { incoming: reverse })
  await assert.rejects(sender.accessRequest({ ...toBob, revision: 1 }), denied(409))
  await reader.taskAccess('alice', friendshipId, false, 1)
  await assert.rejects(sender.accessRequest(toBob), denied(409))
  await sender.accessRequest({ ...toBob, revision: 2 })
  const nextId = (await friend(reader)).accessRequest!.incoming!
  assert.ok(nextId && nextId !== requestId)
  await assert.rejects(reader.accessRequest({ ...decline, revision: 2 }), denied(409))
  assert.deepEqual(await reader.taskAccess('alice', friendshipId, true, 2, nextId), { revision: 3, through: 0 })
  assert.deepEqual((await friend(sender)).accessRequest, { incoming: reverse })
  assert.equal((await friend(sender)).agentAccess!.canAsk, true)
  assert.equal((await friend(reader)).agentAccess!.canAsk, false)
})

test('access requests: persist across restart and login, not across removal and re-add', async t => {
  const database = storage(t)
  const server = createRelay({ database, adminPassword })
  const url = await start(t, server)
  const { token } = await provision(url, alice)
  const sender = new TeamClient(url, token)
  const bob = { handle: 'bob', password: alice.password }
  const reader = new TeamClient(url, (await provision(url, { ...bob, displayName: 'Bob' })).token)
  await sender.friend('request', 'bob')
  await reader.friend('accept', 'alice')
  const { friendshipId } = (await reader.snapshot()).friends[0]
  await reader.logout()
  const input = { peer: 'bob', friendshipId, revision: 0, action: 'request' } as const
  await sender.accessRequest(input)
  await server[Symbol.asyncDispose]()
  const reopened = await start(t, createRelay({ database }))
  const owner = new TeamClient(reopened, token)
  const peer = new TeamClient(reopened, (await new TeamClient(reopened).login(bob)).token)
  const friend = async () => (await peer.snapshot({ agentAccess: true })).friends[0]
  const requestId = (await friend()).accessRequest!.incoming!
  assert.ok(requestId)
  await owner.friend('remove', 'bob', friendshipId)
  await owner.friend('request', 'bob')
  await peer.friend('accept', 'alice')
  const replacement = await friend()
  assert.deepEqual(replacement.accessRequest, {})
  await assert.rejects(owner.accessRequest(input), denied(409, 'friendship_changed'))
  await assert.rejects(peer.taskAccess('alice', friendshipId, true, 0, requestId), denied(409, 'friendship_changed'))
  await owner.accessRequest({ ...input, friendshipId: replacement.friendshipId })
  await assert.rejects(peer.taskAccess('alice', replacement.friendshipId, true, 0, requestId), denied(409))
})

test('task access: require personal consent, a new version and a current friendship in the correct direction', async t => {
  const url = await start(t, createRelay({ database: ':memory:', adminPassword }))
  const guest = new TeamClient(url)
  const senderToken = (await provision(url, alice)).token
  const sender = new TeamClient(url, senderToken)
  const { token } = await provision(url, { ...alice, handle: 'bob' })
  const reader = new TeamClient(url, token)
  const third = new TeamClient(url, (await provision(url, { ...alice, handle: 'carol' })).token)
  const access = async (client: TeamClient) => (await client.snapshot({ agentAccess: true })).friends[0].agentAccess
  const headers = { Authorization: 'Bearer ' + token }
  const post = async (path: string, body: unknown, status: number, bearer = token) => {
    const res = await fetch(url + '/v1/' + path, {
      method: 'POST', body: JSON.stringify(body),
      headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
    })
    assert.equal(res.status, status)
    return res.json()
  }
  await sender.friend('request', 'bob')
  await reader.friend('accept', 'alice')
  const { friendshipId } = (await sender.snapshot()).friends[0]
  const initial = { allowed: false, canAsk: false, onThisDevice: false, revision: 0, through: 0, canAskRevision: 0 }
  assert.deepEqual(await access(reader), initial)
  assert.deepEqual(await access(sender), initial)
  assert.equal('agentAccess' in (await reader.snapshot()).friends[0], false)
  const grant = { peer: 'alice', friendshipId, allowed: true, revision: 0 }
  await post('task-access', grant, 401, '')
  await post('task-access', { ...grant, recipient: 'bob' }, 400, senderToken)
  await post('task-access', { ...grant, revision: undefined }, 400)
  await post('task-access', { ...grant, friendshipId: undefined }, 400)
  await post('task-access', { ...grant, allowed: 1 }, 400)
  await post('agent-access', grant, 426)
  await assert.rejects(reader.agentAccess('alice', friendshipId, true, 0), denied(426, 'task_upgrade_required'))
  await assert.rejects(third.taskAccess('alice', friendshipId, true, 0), denied(403, 'not_friends'))
  const ask = { to: 'bob', kind: 'ask', clientId: 'a', text: '任务', friendshipId, taskRevision: 1 } as const
  await assert.rejects(sender.send(ask), denied(403, 'agent_access_denied'))
  assert.deepEqual(await post('task-access', grant, 200), { revision: 1, through: 0 })
  assert.deepEqual(await reader.taskAccess('alice', friendshipId, true, 1), { revision: 1, through: 0 })
  assert.deepEqual(await access(reader), { ...initial, allowed: true, revision: 1, onThisDevice: true })
  assert.deepEqual(await access(sender), { ...initial, canAsk: true, canAskRevision: 1 })
  await assert.rejects(reader.send({ ...ask, to: 'alice' }), denied(403, 'agent_access_denied'))
  const legacy = await fetch(url + '/v1/snapshot?agentAccess=1', { headers })
  const old = await legacy.json() as { friends: { agentAccess: object }[] }
  assert.deepEqual(old.friends[0].agentAccess, { allowed: false, canAsk: false, revision: 0, through: 0 })
  const oldAsk = { ...ask, taskRevision: undefined }
  await post('send', oldAsk, 426, senderToken)
  await post('send', { ...oldAsk, askRevision: 1 }, 426, senderToken)
  await post('send', { ...ask, askRevision: 1 }, 426, senderToken)
  await post('send', { ...ask, friendshipId: undefined }, 400, senderToken)
  for (const kind of ['text', undefined, null, 'unknown', 1]) {
    await post('send', { ...ask, kind }, 400, senderToken)
    await post('send', { ...oldAsk, kind }, 400, senderToken)
  }
  await post('send', { ...ask, channel: 'chat' }, 400, senderToken)
  await post('send', { ...ask, kind: 'reply', replyTo: 1 }, 400, senderToken)
  await assert.rejects(sender.send(oldAsk), denied(426, 'task_upgrade_required'))
  await assert.rejects(sender.send({ ...oldAsk, askRevision: 1, kind: 'reply', replyTo: 1 }), denied(400, 'invalid_revision'))
  assert.deepEqual(await reader.pending(), [])
  assert.deepEqual(await reader.history('alice'), { messages: [], hasMore: false })
  const first = await sender.send(ask)
  assert.deepEqual(await sender.send(ask), first)
  await assert.rejects(sender.send({ ...ask, text: '另一个任务' }), denied(409, 'id_conflict'))
  const check = (clientId: string) => sender.agentReply('bob', friendshipId, clientId)
  await assert.rejects(guest.agentReply('bob', friendshipId, first.clientId), denied(401))
  await assert.rejects(third.agentReply('bob', friendshipId, first.clientId), denied(403))
  await assert.rejects(reader.agentReply('alice', friendshipId, first.clientId), denied(404, 'unknown_request'))
  await assert.rejects(check(''), denied(400))
  const missingId = await fetch(url + '/v1/agent-reply?peer=alice&clientId=a', { headers })
  assert.equal(missingId.status, 400)
  assert.deepEqual(await check(first.clientId), { id: first.id, status: 'pending' })
  const reply = { to: 'alice', kind: 'reply', clientId: 'b', text: '答复', replyTo: first.id } as const
  for (const oldHeaders of [headers, { ...headers, 'X-Spark-Agent-Access': '1' }]) {
    const page = await fetch(url + '/v1/pending', { headers: oldHeaders })
    assert.deepEqual(await page.json(), [])
  }
  assert.deepEqual(await reader.pending(), [{ ...first, friendshipId, taskRevision: 1 }])
  assert.deepEqual(await reader.taskAccess('alice', friendshipId, false, 1), { revision: 2, through: first.id })
  assert.deepEqual(await reader.taskAccess('alice', friendshipId, false, 2), { revision: 2, through: first.id })
  assert.deepEqual(await check(first.clientId), { id: first.id, status: 'revoked' })
  assert.deepEqual(await access(reader), { ...initial, revision: 2, through: first.id })
  assert.deepEqual(await access(sender), { ...initial, canAskRevision: 2 })
  await assert.rejects(reader.taskAccess('alice', friendshipId, true, 1), denied(409, 'agent_access_changed'))
  assert.deepEqual(await reader.pending(), [])
  assert.deepEqual(await sender.send(ask), first)
  await assert.rejects(sender.send({ ...ask, clientId: 'next' }), denied(403, 'agent_access_denied'))
  await assert.rejects(reader.send(reply), denied(409, 'agent_request_revoked'))
  await post('send', { ...oldAsk, kind: 'text', clientId: 'dm' }, 400, senderToken)
  await sender.taskAccess('bob', friendshipId, true, 0)
  const reverse = await reader.send({ ...ask, to: 'alice' })
  await assert.rejects(check('dm'), denied(404, 'unknown_request'))
  assert.deepEqual(await reader.agentReply('alice', friendshipId, reverse.clientId), { id: reverse.id, status: 'pending' })
  assert.deepEqual((await reader.history('alice')).messages, [first, reverse])
  assert.deepEqual(await sender.pending(), [{ ...reverse, friendshipId, taskRevision: 1 }])
  assert.deepEqual(await reader.taskAccess('alice', friendshipId, true, 2), { revision: 3, through: first.id })
  assert.deepEqual(await check(first.clientId), { id: first.id, status: 'revoked' })
  const preview = { ...ask, clientId: 'next' }
  await assert.rejects(sender.send(preview), denied(409, 'agent_access_changed'))
  await assert.rejects(sender.send({ ...ask, taskRevision: 3 }), denied(409, 'id_conflict'))
  const next = await sender.send({ ...preview, taskRevision: (await access(sender))?.canAskRevision })
  assert.equal('taskRevision' in next, false)
  await assert.rejects(reader.send(reply), denied(409, 'agent_request_revoked'))
  assert.deepEqual(await reader.pending(), [{ ...next, friendshipId, taskRevision: 3 }])
  await reader.send({ ...reply, replyTo: next.id })
  await reader.taskAccess('alice', friendshipId, false, 3)
  await assert.rejects(reader.send({ ...reply, replyTo: next.id }), denied(409, 'agent_request_revoked'))
  assert.deepEqual(await check(next.clientId), { id: next.id, status: 'answered', text: reply.text })
  await assert.rejects(reader.agentReply('alice', friendshipId, reply.clientId), denied(404, 'unknown_request'))
  await reader.friend('remove', 'alice', friendshipId)
  await reader.friend('request', 'alice')
  await sender.friend('accept', 'bob')
  await assert.rejects(reader.taskAccess('alice', friendshipId, true, 0), denied(409, 'friendship_changed'))
  await assert.rejects(check(next.clientId), denied(409, 'friendship_changed'))
  const newId = (await sender.snapshot()).friends[0].friendshipId
  await assert.rejects(sender.agentReply('bob', newId, next.clientId), denied(404, 'unknown_request'))
  assert.deepEqual(await access(reader), initial)
  await reader.taskAccess('alice', newId, true, 0)
  await assert.rejects(sender.send(ask), denied(409, 'friendship_changed'))
  await assert.rejects(sender.send({ ...ask, friendshipId: newId }), denied(409, 'id_conflict'))
  assert.deepEqual(await reader.pending(), [])
})

test('task login: survive restart, prevent takeover, revoke on logout and expire without replay', async t => {
  const database = storage(t)
  const server = createRelay({ database, adminPassword })
  const url = await start(t, server)
  const aliceToken = (await provision(url, alice)).token
  const bob = { handle: 'bob', password: alice.password }
  const firstToken = (await provision(url, { ...bob, displayName: '阿布' })).token
  const secondToken = (await loginPhone(url, bob)).token
  const owner = new TeamClient(url, firstToken)
  const sender = new TeamClient(url, aliceToken)
  await sender.friend('request', 'bob')
  await owner.friend('accept', 'alice')
  const { friendshipId } = (await owner.snapshot()).friends[0]
  await owner.taskAccess('alice', friendshipId, true, 0)
  const ask = { to: 'bob', kind: 'ask', clientId: 'first', text: '任务', friendshipId, taskRevision: 1 } as const
  const first = await sender.send(ask)
  await server[Symbol.asyncDispose]()
  const reopened = await start(t, createRelay({ database }))
  const client = new TeamClient(reopened, aliceToken)
  const bound = new TeamClient(reopened, firstToken)
  const other = new TeamClient(reopened, secondToken)
  const access = async (user: TeamClient) => (await user.snapshot({ agentAccess: true })).friends[0].agentAccess!
  const check = (clientId: string) => client.agentReply('bob', friendshipId, clientId)
  assert.equal((await access(bound)).onThisDevice, true)
  assert.deepEqual(await access(other), { ...await access(bound), onThisDevice: false })
  assert.deepEqual(await bound.pending(), [{ ...first, friendshipId, taskRevision: 1 }])
  assert.deepEqual(await other.pending(), [])
  await assert.rejects(other.taskAccess('alice', friendshipId, true, 1), denied(409, 'agent_access_elsewhere'))
  assert.deepEqual(await other.taskAccess('alice', friendshipId, false, 1), { revision: 2, through: first.id })
  await other.taskAccess('alice', friendshipId, true, 2)
  const second = await client.send({ ...ask, clientId: 'second', taskRevision: 3 })
  assert.deepEqual(await bound.pending(), [])
  assert.deepEqual(await other.pending(), [{ ...second, friendshipId, taskRevision: 3 }])
  assert.deepEqual(await check(first.clientId), { id: first.id, status: 'revoked' })
  const reply = { to: 'alice', kind: 'reply', clientId: 'late', text: '结果', replyTo: first.id } as const
  await assert.rejects(bound.send(reply), denied(409, 'agent_request_revoked'))
  await assert.rejects(other.send(reply), denied(409, 'agent_request_revoked'))
  await assert.rejects(bound.send({ ...reply, replyTo: second.id }), denied(409, 'agent_request_revoked'))

  const events = new EventEmitter()
  const notifications = () => Promise.all(['sender', 'owner'].map(name => once(events, name, { signal: AbortSignal.timeout(5000) })))
  const ready = notifications()
  const stopClient = client.subscribe(() => events.emit('sender'))
  const stopOwner = bound.subscribe(() => events.emit('owner'))
  try {
    await ready
    const updated = notifications()
    await other.logout()
    await updated
  } finally {
    stopClient()
    stopOwner()
  }
  await assert.rejects(other.pending(), denied(401))
  assert.equal((await access(client)).canAsk, false)
  assert.equal((await access(bound)).revision, 4)
  assert.deepEqual(await check(second.clientId), { id: second.id, status: 'revoked' })
  await assert.rejects(bound.taskAccess('alice', friendshipId, true, 3), denied(409, 'agent_access_changed'))
  assert.deepEqual(await bound.taskAccess('alice', friendshipId, true, 4), { revision: 5, through: second.id })
  assert.deepEqual(await bound.pending(), [])
  const third = await client.send({ ...ask, clientId: 'third', taskRevision: 5 })
  const db = new DatabaseSync(database)
  try {
    db.exec("UPDATE sessions SET expires = 1 WHERE handle = 'bob'")
  } finally { db.close() }
  await assert.rejects(bound.pending(), denied(401))
  await assert.rejects(client.send({ ...ask, clientId: 'fourth', taskRevision: 5 }), denied(403, 'agent_access_denied'))
  assert.deepEqual(await check(third.clientId), { id: third.id, status: 'revoked' })
  assert.equal((await access(client)).canAskRevision, 6)
  const fresh = new TeamClient(reopened, (await new TeamClient(reopened).login(bob)).token)
  assert.equal((await access(fresh)).revision, 6)
  assert.deepEqual(await fresh.taskAccess('alice', friendshipId, true, 6), { revision: 7, through: third.id })
  assert.deepEqual(await fresh.pending(), [])
  await assert.rejects(fresh.send({ ...reply, replyTo: third.id }), denied(409, 'agent_request_revoked'))

  const waiting = await client.send({ ...ask, clientId: 'waiting', taskRevision: 7 })
  const phone = new TeamClient(reopened, (await loginPhone(reopened, bob)).token)
  const subscribed = notifications()
  t.after(client.subscribe(() => events.emit('sender')))
  t.after(phone.subscribe(() => events.emit('owner')))
  await subscribed
  const revoked = notifications()
  const replacement = new TeamClient(reopened, (await new TeamClient(reopened).login(bob)).token)
  await revoked
  await assert.rejects(fresh.pending(), denied(401))
  assert.equal((await access(client)).canAsk, false)
  assert.deepEqual(await check(waiting.clientId), { id: waiting.id, status: 'revoked' })
  for (const current of [phone, replacement]) {
    assert.equal((await access(current)).allowed, false)
    assert.deepEqual(await current.pending(), [])
    await assert.rejects(current.send({ ...reply, replyTo: waiting.id }), denied(409, 'agent_request_revoked'))
  }
})

test('upgrade: keep old answers and history without promoting question rights or queued questions to tasks', async t => {
  const database = storage(t)
  const server = createRelay({ database, adminPassword })
  const url = await start(t, server)
  const a = await provision(url, alice)
  const b = await provision(url, { ...alice, handle: 'bob' })
  await new TeamClient(url, a.token).friend('request', 'bob')
  const owner = new TeamClient(url, b.token)
  await owner.friend('accept', 'alice')
  const { friendshipId } = (await owner.snapshot()).friends[0]
  await server[Symbol.asyncDispose]()
  const db = new DatabaseSync(database)
  t.after(() => db.close())
  db.exec(`
    DROP VIEW active_tasks;
    DROP TABLE agent_tasks;
    DROP VIEW task_permissions;
    DROP TABLE task_access;
    CREATE TABLE agent_access (
      friendshipId TEXT NOT NULL REFERENCES friendships, recipient TEXT NOT NULL REFERENCES users,
      allowed INTEGER NOT NULL CHECK(allowed IN (0, 1)), revision INTEGER NOT NULL, through INTEGER NOT NULL,
      PRIMARY KEY (friendshipId, recipient)
    ) STRICT;
  `)
  db.prepare('INSERT INTO agent_access VALUES (?, ?, 1, 2, 0)').run(friendshipId, 'bob')
  const insert = db.prepare(`
    INSERT INTO messages (friendshipId, sender, recipient, text, kind, replyTo, clientId, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `)
  insert.run(friendshipId, 'alice', 'bob', '旧问题', 'ask', null, 'open')
  insert.run(friendshipId, 'alice', 'bob', '旧问答', 'ask', null, 'answered')
  insert.run(friendshipId, 'bob', 'alice', '已发送的答复', 'reply', 2, 'reply')
  const next = await start(t, createRelay({ database }))
  const sender = new TeamClient(next, a.token)
  const reader = new TeamClient(next, b.token)
  const check = (clientId: string) => sender.agentReply('bob', friendshipId, clientId)
  assert.equal((await sender.snapshot({ agentAccess: true })).friends[0].agentAccess?.canAsk, false)
  assert.deepEqual(await reader.pending(), [])
  assert.deepEqual(await reader.taskAccess('alice', friendshipId, true, 0), { revision: 1, through: 2 })
  // A row from an old writer even above the cut lacks a task record.
  insert.run(friendshipId, 'alice', 'bob', '未升级的问题', 'ask', null, 'legacy')
  assert.deepEqual(await check('open'), { id: 1, status: 'revoked' })
  assert.deepEqual(await check('answered'), { id: 2, status: 'answered', text: '已发送的答复' })
  assert.deepEqual(await check('legacy'), { id: 4, status: 'revoked' })
  assert.deepEqual(await reader.pending(), [])
  await assert.rejects(reader.send({ to: 'alice', kind: 'reply', replyTo: 4, clientId: 'late', text: '结果' }),
    denied(409, 'agent_request_revoked'))
  await assert.rejects(sender.send({ to: 'bob', kind: 'ask', text: '旧问题', clientId: 'open', friendshipId, taskRevision: 1 }),
    denied(409, 'id_conflict'))
  const history = await reader.history('alice', undefined, 50, friendshipId, undefined, 'agent')
  assert.deepEqual(history.messages.map(m => m.clientId), ['open', 'answered', 'reply', 'legacy'])
  assert.equal(db.prepare('SELECT revision FROM agent_access').get()?.revision, 2)
})

test('team client: reject old JavaScript sends and private channels before contacting the relay', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected request') })
  const client = new TeamClient('http://127.0.0.1')
  const friendshipId = '578637f4-aea7-4589-86a5-d4ce949a1aca'
  const draft = { to: 'bob', friendshipId, clientId: 'old', text: '旧私信' }
  for (const kind of ['text', null, undefined, 'unknown', 1]) {
    await assert.rejects(client.send({ ...draft, kind } as SendMessage), denied(400, 'invalid_input'))
    await assert.rejects(client.send({ ...draft, kind, taskRevision: 1 } as SendMessage), denied(400, 'invalid_input'))
  }
  await assert.rejects(client.send({ ...draft, kind: 'reply' }), denied(400, 'invalid_reply'))
  await assert.rejects(client.send({ ...draft, kind: 'ask', taskRevision: 1, channel: 'chat' } as SendMessage), denied(400))
  await assert.rejects(client.history('bob', undefined, 50, friendshipId, undefined, 'chat' as TeamChannel), denied(400))
  await assert.rejects(client.read('bob', 3, friendshipId, 'chat' as TeamChannel), denied(400))
  assert.equal(fetch.mock.callCount(), 0)
})

test('team client: project only negotiated Agent data from older relays and never retry mixed history or reads', async t => {
  const friendshipId = '578637f4-aea7-4589-86a5-d4ce949a1aca'
  const dm = { id: 9, from: 'bob', to: 'alice', kind: 'text', text: '旧私信', createdAt: 1, clientId: 'dm', replyTo: null }
  const ask = { ...dm, id: 3, from: 'carol', kind: 'ask', text: '新提问', clientId: 'ask' }
  const empty = { last: null, unread: 0 }
  const privateSummary = { last: dm, unread: 4 }
  const agent = { last: ask, unread: 1 }
  const requests: string[] = []
  let mixedOnly = false
  const url = await start(t, createServer(async (req, res) => {
    const path = new URL(req.url!, 'http://relay')
    if (path.pathname === '/v1/snapshot') {
      const channels = !mixedOnly && path.searchParams.get('channels') === '1'
      return res.end(JSON.stringify({
        me: { handle: 'alice', displayName: '小艾' }, incoming: [], outgoing: [], friends: [
          { handle: 'bob', displayName: '阿布', friendshipId, ...privateSummary,
            ...(channels && { channels: { chat: privateSummary, agent: empty } }) },
          { handle: 'carol', displayName: '卡萝', friendshipId: '78e1cc2c-1be2-4b5b-bdb9-0fee0f866aa1', ...agent,
            ...(channels && { channels: { chat: empty, agent } }) },
        ],
      }))
    }
    if (path.pathname === '/v1/history') {
      requests.push('history:' + path.searchParams.get('channel'))
      return res.end(JSON.stringify({ messages: [dm], hasMore: false }))
    }
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push('read:' + JSON.parse(body).channel)
    res.writeHead(400).end('{"code":"invalid_input","message":"请求参数有误"}')
  }))
  const client = new TeamClient(url)
  for (const options of [undefined, { agentAccess: true }]) {
    const { friends } = await client.snapshot(options)
    assert.deepEqual(friends.map(f => [f.handle, f.last, f.unread]), [['carol', ask, 1], ['bob', null, 0]])
    assert.doesNotMatch(JSON.stringify(friends), /旧私信|"chat"/)
  }
  mixedOnly = true
  await assert.rejects(client.snapshot(), denied(501, 'agent_access_unsupported'))
  await assert.rejects(client.history('bob'), { code: 'protocol', message: /升级/ })
  await assert.rejects(client.read('bob', 3), { code: 'invalid_input', message: /升级/ })
  assert.deepEqual(requests, ['history:agent', 'read:agent'])
})

test('team client: old relay question settings and unnegotiated pending lists never enable tasks', async t => {
  const friendshipId = '578637f4-aea7-4589-86a5-d4ce949a1aca'
  const url = await start(t, createServer((req, res) => {
    if (req.url?.startsWith('/v1/snapshot?')) return res.end(JSON.stringify({
      me: { handle: 'alice', displayName: '小艾' }, incoming: [], outgoing: [], friends: [{
        handle: 'bob', displayName: '阿布', friendshipId, unread: 0, last: null,
        channels: { agent: { unread: 0, last: null } },
        agentAccess: { allowed: true, canAsk: true, through: 0, revision: 2, canAskRevision: 1 },
      }],
    }))
    if (req.url?.startsWith('/v1/pending?')) return res.end('[]')
    res.writeHead(404).end('{"code":"not_found","message":"接口不存在"}')
  }))
  const client = new TeamClient(url)
  assert.deepEqual((await client.snapshot({ agentAccess: true })).friends[0].agentAccess,
    { allowed: false, canAsk: false, revision: 0, through: 0 })
  await assert.rejects(client.pending(), denied(501, 'agent_access_unsupported'))
  await assert.rejects(client.taskAccess('bob', friendshipId, true, 0), denied(501, 'agent_access_unsupported'))
  assert.equal((await client.snapshot({ agentAccess: true })).friends[0].accessRequest, undefined)
  await assert.rejects(client.accessRequest({ peer: 'bob', action: 'request', revision: 0, friendshipId }),
    denied(501, 'access_request_unsupported'))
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
    res.setHeader('X-Spark-Task-Access', '1')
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

test('team client: a checkpoint catches up once after lost refreshes, not on idle heartbeats', { timeout: 3000 }, async t => {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const writer = writable.getWriter()
  t.mock.method(globalThis, 'fetch', async () => new Response(readable, { headers: { 'Content-Type': 'text/event-stream' } }))
  let refreshes = 0
  let official = 0
  t.after(new TeamClient('http://127.0.0.1').subscribe(() => refreshes++, undefined, () => official++))
  async function read(chunk: string) {
    await writer.write(Buffer.from(chunk))
    await new Promise<void>(resolve => setImmediate(resolve))
    return refreshes
  }
  assert.equal(await read('id: 1\ndata: refresh\n\nid: 2\ndata: refresh\n\n'), 1)
  assert.equal(await read('event: checkpoint\ndata: 2\n\n'), 1)
  assert.equal(await read('event: checkpoint\ndata: 9007199254740992\n\n'), 1)
  assert.equal(await read('event: check'), 1)
  assert.equal(await read('point\r\ndata: 4\r'), 1)
  assert.equal(await read('\n\r'), 2)
  assert.equal(await read('\nevent: checkpoint\ndata: 4\n\nid: 3\ndata: refresh\n\n'), 2)
  assert.equal(await read('id: 5\ndata: refresh\n\n'), 3)
  assert.equal(official, 0)
  assert.equal(await read('event: official\ndata: ref'), 3)
  assert.equal(official, 0)
  assert.equal(await read('resh\n\nevent: official\ndata: refresh\n\nevent: checkpoint\ndata: 5\n\n'), 3)
  assert.equal(official, 1)
  await writer.close()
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

test('relay social: consent, Agent conversations, assistant replies and reconnect', { timeout: 25000 }, async t => {
  const database = storage(t)
  const server = createRelay({ database, adminPassword })
  const url = await start(t, server)
  const guest = new TeamClient(url)
  const [a, b, c] = await Promise.all([alice, { ...alice, handle: 'bob', displayName: '阿布' },
    { ...alice, handle: 'chris', displayName: '小陈' }].map(user => provision(url, user)))
  const owner = new TeamClient(url, a.token)
  const peer = new TeamClient(url, b.token)
  const third = new TeamClient(url, c.token)
  const events = new EventEmitter()
  const wait = (name: string) => once(events, name, { signal: AbortSignal.timeout(5000) })
  const initial = wait('refresh')
  const unsubscribe = peer.subscribe(() => events.emit('refresh'), state => events.emit(state))
  t.after(unsubscribe)
  await initial

  const draft = { to: 'bob', text: '你好！', kind: 'ask' as const, clientId: 'client:1' }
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
  await assert.rejects(owner.send({ ...draft, friendshipId: '578637f4-aea7-4589-86a5-d4ce949a1aca', taskRevision: 1 }),
    denied(403, 'not_friends'))
  await peer.friend('reject', 'alice')
  await owner.friend('request', 'bob')
  await owner.friend('cancel', 'bob')
  assert.deepEqual((await peer.snapshot()).incoming, [])
  await owner.friend('request', 'bob')
  await peer.friend('accept', 'alice')
  const { friendshipId } = (await owner.snapshot()).friends[0]
  assert.deepEqual((await peer.snapshot()).friends, [{ ...a.user, friendshipId, last: null, unread: 0 }])

  const { revision: taskRevision } = await peer.taskAccess('alice', friendshipId, true, 0)
  const send = { ...draft, friendshipId, taskRevision }
  const spoofed = { ...send, from: 'chris' }
  await assert.rejects(owner.send(spoofed), denied(400))
  await assert.rejects(third.history('alice'), denied(403))
  await assert.rejects(owner.send({ ...send, text: '   ' }), denied(400))
  const [first, repeated] = await Promise.all([owner.send(send), owner.send(send)])
  assert.deepEqual(first, repeated)
  await assert.rejects(owner.send({ ...send, text: '新内容' }), denied(409, 'id_conflict'))
  const ask = await owner.send({ ...send, clientId: 'client:2' })
  assert.deepEqual(await peer.pending(), [first, ask].map(m => ({ ...m, friendshipId, taskRevision })))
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
  await assert.rejects(peer.send({ ...reply, replyTo: ask.id + 1 }), denied(404))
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
  assert.deepEqual(await peer.pending(), [{ ...first, friendshipId, taskRevision }])
  const another = await peer.send({ ...reply, clientId: 'r3', replyTo: first.id })
  assert.deepEqual(await peer.pending(), [])
  assert.deepEqual(await owner.pending(), [])
  await assert.rejects(owner.send({ ...reply, to: 'bob', replyTo: winner.value.id }), denied(404))

  const offline = wait('offline')
  await server[Symbol.asyncDispose]()
  await offline
  const back = wait('refresh')
  await start(t, createRelay({ database }), Number(new URL(url).port))
  await back
  assert.deepEqual((await owner.history('bob')).messages, [first, ask, winner.value, another])
  const old = await owner.send({ ...send, clientId: 'old' })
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
  await assert.rejects(owner.send({ ...send, clientId: 'fresh', friendshipId: current }), denied(403, 'agent_access_denied'))
  await peer.taskAccess('alice', current, true, 0)
  const fresh = await owner.send({ ...send, clientId: 'fresh', friendshipId: current })
  await assert.rejects(peer.history('alice', undefined, 1, friendshipId), denied(409, 'friendship_changed'))
  await assert.rejects(peer.read('alice', fresh.id, friendshipId), denied(409, 'friendship_changed'))
  await assert.rejects(peer.history('alice', undefined, 1, friendshipId, undefined, 'agent'), denied(409, 'friendship_changed'))
  await assert.rejects(peer.read('alice', fresh.id, friendshipId, 'agent'), denied(409, 'friendship_changed'))
  await assert.rejects(peer.read('alice', first.id, current, 'agent'), denied(404, 'unknown_message'))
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
