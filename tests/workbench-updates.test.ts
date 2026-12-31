import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { createRelay } from '../src/relay/index.ts'
import { desktopReleaseId, desktopTargets, type DesktopTarget } from '../src/shared/desktop-release.ts'
import { MAX_MANIFEST_BYTES } from '../src/shared/release.ts'
import { verifyBundleManifest } from '../src/shared/release-bundle.ts'
import { startStudio } from '../src/studio/index.ts'
import { createUpdates } from '../src/updates/client.ts'
import { stagePaths, type DesktopActions } from '../src/updates/desktop.ts'
import { installerFixture, releaseFixture } from './release-fixture.ts'
import { adminAuthorization, adminPassword } from './team-account.ts'

function temporary(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'spark-updates-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}

async function relay(t: TestContext, serve: (path: string, res: ServerResponse) => void) {
  const requests: string[] = []
  const server = createServer((req, res) => {
    assert.equal(req.method, 'GET')
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    const path = req.url!.slice('/team/v1/updates/'.length)
    assert.equal(req.url, '/team/v1/updates/' + path)
    requests.push(path)
    serve(path, res)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
  })
  return { url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/team/', requests }
}

const base = { mode: 'production', version: '0.1.0' } as const
const line = (bytes: Buffer) => bytes.subarray(0, bytes.indexOf(10))
const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const actions = (target: DesktopTarget): DesktopActions => ({
  target, async authorize() {}, async confirm() { return true }, apply() { assert.fail('unexpected install') },
})

function oldSelection(home: string, signer: ReturnType<typeof releaseFixture>) {
  const file = join(home, 'updates.sqlite')
  const db = new DatabaseSync(file)
  try {
    db.exec(`
      CREATE TABLE selection (id INTEGER PRIMARY KEY, current TEXT NOT NULL, previous TEXT, pending TEXT) STRICT;
      CREATE TABLE packages (id TEXT PRIMARY KEY, bytes BLOB NOT NULL) STRICT;
    `)
    const ids = ['8.0.0', '9.0.0'].map(version => {
      const bytes = signer.pack({ version })
      const id = createHash('sha256').update(line(bytes)).digest('hex')
      db.prepare('INSERT INTO packages VALUES (?, ?)').run(id, bytes)
      return id
    })
    db.prepare("INSERT INTO selection VALUES (1, ?, 'builtin', ?)").run(...ids)
  } finally { db.close() }
  const original = readFileSync(file)
  return () => {
    assert.deepEqual(readFileSync(file), original)
    assert.ok(!readdirSync(home).some(name => name.startsWith('.spark-update-') || name.startsWith('updates.sqlite-')))
  }
}

test('source hosts never contact updates, even with a public key, and keep owner-only RPC validation',
  { timeout: 90_000 }, async t => {
    const home = temporary(t)
    const { publicKey } = releaseFixture()
    const { url, requests } = await relay(t, (_, res) => res.writeHead(204).end())
    const app = await startStudio({ home, relay: url, port: 0, env: {
      SPARK_UPDATE_PUBLIC_KEY: publicKey, SPARK_ADMIN_PASSWORD: 'private-test-admin', SPARK_MODEL: 'local-only',
    } })
    try {
      const origin = new URL(app.url).origin
      const login = await fetch(app.url, { redirect: 'manual' })
      const cookie = login.headers.get('set-cookie')!.split(';')[0]
      const post = (name: string, data = {}, headers = {}) => fetch(origin + '/spark/' + name, {
        method: 'POST', body: JSON.stringify(data),
        headers: { origin, cookie, 'content-type': 'application/json', 'x-spark-client': '1', ...headers },
      })
      const view = (await (await post('state')).json()).updates
      assert.deepEqual(view, { version, mode: 'development', status: 'disabled' })
      const id = 'a'.repeat(64)
      for (const method of ['checkUpdate', 'installUpdate', 'cancelUpdate', 'restartUpdate']) {
        assert.equal((await post(method, {}, { cookie: '' })).status, 401)
        assert.equal((await post(method, {}, { origin: 'https://other.invalid' })).status, 403)
        assert.equal((await post(method, {}, { 'x-spark-client': '' })).status, 403)
      }
      assert.equal((await post('rollbackUpdate', { id: 'builtin', confirmed: true })).status, 404)
      for (const method of ['installUpdate', 'restartUpdate']) {
        for (const input of [{ id }, { id, confirmed: false }, { id, confirmed: 1 }, { id, confirmed: true, url }]) {
          assert.equal((await post(method, input)).status, 400)
        }
        assert.equal((await post(method, { id, confirmed: true })).status, 409)
      }
      assert.equal((await post('checkUpdate')).status, 409)
      assert.equal((await post('cancelUpdate', { id })).status, 409)
      assert.deepEqual(requests, [])
      assert.equal(existsSync(join(home, 'updates.sqlite')), false)
    } finally { await app.close() }
  })

test('the compiled host loads only its bundled profile, leaving active and queued standalone releases untouched',
  { timeout: 90_000 }, async t => {
    const home = temporary(t)
    const signer = releaseFixture()
    const unchanged = oldSelection(home, signer)
    const { url, requests } = await relay(t, (_, res) => res.end(line(signer.pack())))
    const compiled = await import(new URL('../dist/src/studio/index.js', import.meta.url).href)
    const app = await compiled.startStudio({ home, relay: url, port: 0, env: {
      SPARK_UPDATE_PUBLIC_KEY: signer.publicKey, SPARK_MODEL: 'local-only',
    } })
    try {
      const login = await fetch(app.url, { redirect: 'manual' })
      const cookie = login.headers.get('set-cookie')!.split(';')[0]
      const origin = new URL(app.url).origin
      const state = await fetch(origin + '/spark/state', {
        method: 'POST', body: '{}', headers: { origin, cookie, 'content-type': 'application/json', 'x-spark-client': '1' },
      })
      assert.equal(state.status, 200)
      assert.deepEqual((await state.json()).updates, { version, mode: 'production', status: 'disabled' })
      const dir = readdirSync(home).find(name => name.startsWith('.launch-'))!
      const overlay = readFileSync(join(home, dir, 'spark.patch.yml'), 'utf8')
      for (const file of ['host', 'friend-tools']) {
        assert.ok(overlay.includes(JSON.stringify(resolve('dist/src/studio/' + file + '.js'))))
      }
      assert.ok(!overlay.includes(signer.publicKey))
      assert.doesNotMatch(overlay, /\.spark-update-|"updates":/)
      unchanged()
    } finally { await app.close() }
    unchanged()
    assert.deepEqual(requests, [])
  })

test('invalid, oversized, redirected and stalled platform checks never switch to another channel', async t => {
  const home = temporary(t)
  const { publicKey } = releaseFixture()
  const responses = [
    (res: ServerResponse) => res.writeHead(204).end(),
    (res: ServerResponse) => res.end('not JSON'),
    (res: ServerResponse) => { res.write(' '); res.end(Buffer.alloc(MAX_MANIFEST_BYTES)) },
    (res: ServerResponse) => res.writeHead(302, { location: '/third-party' }).end(),
    (_res: ServerResponse) => { /* deliberately do not reply */ },
  ]
  const { url, requests } = await relay(t, (_, res) => responses.shift()!(res))
  const launch = { ...base, publicKey }
  const bridge = actions('darwin-arm64')
  bridge.startup = '未能安装新版。'
  for (const unsafe of ['http://remote.invalid', 'https://user:pass@relay.invalid', 'https://relay.invalid?secret']) {
    assert.throws(() => createUpdates(home, unsafe, launch, () => {}, bridge), { code: 'invalid_relay' })
  }
  const updates = createUpdates(home, url, launch, () => {}, bridge)
  t.after(() => updates.close())
  assert.equal(updates.enabled, true)
  assert.equal((await updates.check()).status, 'current')
  assert.equal(updates.state().startup, bridge.startup)
  for (let i = 0; i < 4; i++) {
    assert.equal((await updates.check()).status, 'error')
    assert.equal(updates.state().startup, undefined)
    await assert.rejects(updates.install('a'.repeat(64)), { code: 'update_changed' })
  }
  assert.match(updates.state().message!, /超时/)
  assert.deepEqual(requests, Array(5).fill('desktop/darwin-arm64/latest'))
  assert.deepEqual(readdirSync(home), [])
})

test('one relay bundle serves each installed client exactly its signed application, never a workbench', async t => {
  const database = join(temporary(t), 'relay.sqlite')
  const server = createRelay({ database, adminPassword }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server[Symbol.asyncDispose]())
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const endpoint = origin + '/v1/admin/bundle'
  const admin = { Authorization: adminAuthorization(adminPassword) }
  const initial = await fetch(endpoint, { headers: admin })
  const { revision } = await initial.json()
  const signer = releaseFixture()
  const bytes = signer.bundle()
  const manifest = verifyBundleManifest(JSON.parse(line(bytes).toString()), signer.publicKey)
  const uploaded = await fetch(endpoint, {
    method: 'POST', body: new Uint8Array(bytes),
    headers: { ...admin, 'If-Match': '"' + revision + '"', 'Content-Type': 'application/octet-stream' },
  })
  assert.equal(uploaded.status, 201)
  await uploaded.json()
  const requests: string[] = []
  server.on('request', req => {
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    requests.push(req.url!)
  })
  for (const target of desktopTargets) {
    const home = temporary(t)
    const unchanged = oldSelection(home, signer)
    const release = target === 'darwin-arm64' ? manifest.macos : manifest.windows
    const id = desktopReleaseId(release)
    const bridge = actions(target)
    let applied = false
    bridge.apply = stage => {
      assert.deepEqual(stage.manifest, release)
      assert.deepEqual(readFileSync(stagePaths(home, stage).path), installerFixture(target))
      applied = true
    }
    const updates = createUpdates(home, origin, { ...base, publicKey: signer.publicKey }, () => {}, bridge)
    try {
      assert.equal((await updates.check()).available?.id, id)
      assert.equal((await updates.install(id)).status, 'installing')
      await t.waitFor(() => assert.equal(updates.state().status, 'pending'))
      assert.equal((await updates.restart(id)).status, 'restarting')
      assert.equal(applied, true)
      assert.deepEqual(requests.splice(0), ['latest', 'latest', 'packages/' + id, 'latest', 'latest']
        .map(path => '/v1/updates/desktop/' + target + '/' + path))
    } finally { updates.close() }
    unchanged()
  }
})
