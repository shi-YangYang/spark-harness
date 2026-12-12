import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { createRelay } from '../src/relay/index.ts'
import { TeamClient, TeamError } from '../src/shared/team.ts'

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
