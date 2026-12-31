import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { maxHeaderSize, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { AdminAudit, type AuditPage } from '../src/relay/audit.ts'
import { createRelay, type RelayOptions } from '../src/relay/index.ts'
import type { ReleaseDetail, ReleaseMetadata, ReleaseState } from '../src/relay/releases.ts'
import {
  type DesktopManifest, desktopReleaseId, MAX_DESKTOP_BYTES, verifyDesktopManifest,
} from '../src/shared/desktop-release.ts'
import { releaseFixture } from './release-fixture.ts'
import { adminAuthorization, adminPassword, provision } from './team-account.ts'

const admin = { Authorization: adminAuthorization(adminPassword) }
const target = 'win32-x64'
const channel = '/v1/admin/desktop/' + target + '/'
const endpoint = channel + 'releases'
const latest = '/v1/updates/desktop/' + target + '/latest'
const packages = '/v1/updates/desktop/' + target + '/packages/'

function publisher() {
  const { publicKey, desktop } = releaseFixture()
  const pack = (fields?: Partial<DesktopManifest>) => desktop(target, fields)
  return { publicKey, pack }
}

function header(bytes: Buffer) {
  return JSON.parse(bytes.subarray(0, bytes.indexOf(10)).toString())
}
function payload(bytes: Buffer) {
  return bytes.subarray(bytes.indexOf(10) + 1)
}

async function start(t: TestContext, config: Partial<RelayOptions>) {
  const server = createRelay({ database: ':memory:', ...config })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    if (server.listening) await server[Symbol.asyncDispose]()
  })
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const get = (path: string) => fetch(url + path)
  return {
    server, url, get,
    async status() {
      const response = await fetch(url + endpoint, { headers: admin })
      assert.equal(response.status, 200)
      const state = await response.json() as ReleaseState
      assert.equal(response.headers.get('etag'), '"' + state.revision + '"')
      return state
    },
    publish(bytes: Buffer, revision = 'none') {
      return fetch(url + endpoint, {
        method: 'POST', body: new Uint8Array(bytes),
        headers: { ...admin, 'If-Match': '"' + revision + '"', 'Content-Type': 'application/octet-stream' },
      })
    },
    withdraw(id: string, revision = id) {
      return fetch(url + channel + 'withdraw', {
        method: 'POST', body: JSON.stringify({ id }),
        headers: { ...admin, 'If-Match': '"' + revision + '"', 'Content-Type': 'application/json' },
      })
    },
  }
}

test('admin password: accepts single characters, mixed punctuation and more than 256 code points', async t => {
  for (const password of ['7', 'Z', '!', 'a:4#$', '密', '🔐', '🔐'.repeat(257)]) {
    const { url } = await start(t, { adminPassword: password })
    const headers = { Authorization: adminAuthorization(password) }
    assert.equal((await fetch(url + endpoint, { headers })).status, 200)
  }
})

test('admin password: only a long configured credential expands the relay header budget', async t => {
  const normal = await start(t, { adminPassword })
  const prefix = '🔐'.repeat(Math.ceil(maxHeaderSize / 4))
  const long = await start(t, { adminPassword: prefix + '1' })
  const request = (url: string, password: string) => fetch(url + endpoint, {
    headers: { Authorization: adminAuthorization(password) },
  })
  assert.equal((await request(normal.url, prefix + '1')).status, 431)
  assert.equal((await request(long.url, prefix + '2')).status, 401)
  assert.equal((await request(long.url, prefix + '1')).status, 200)
  assert.equal((await request(long.url, prefix.repeat(2))).status, 431)
})

test('admin password: reject invalid configuration and accept only exact UTF-8 Basic credentials', async t => {
  for (const password of [' \u3000 ', 'x\n', 'x\u0085', 'x\ud800']) {
    assert.throws(() => createRelay({ database: ':memory:', adminPassword: password }), /SPARK_ADMIN_PASSWORD/)
  }
  const password = ' 密码@:#🔐 ' // Both edge spaces are significant.
  const { url } = await start(t, { adminPassword: password })
  const request = (authorization: string) => fetch(url + endpoint, { headers: { authorization } })
  const valid = adminAuthorization(password)
  for (const invalid of [
    adminAuthorization(password.trim()), adminAuthorization('wrong-password'),
    'Basic ' + Buffer.from('member:' + password).toString('base64'),
    valid + '!', valid.slice(0, -1), valid.replace('Basic ', 'Basic  '), 'Bearer ' + valid.slice(6),
  ]) {
    const denied = await request(invalid)
    assert.equal(denied.status, 401)
    assert.equal(denied.headers.get('www-authenticate'), null)
    assert.equal(denied.headers.get('set-cookie'), null)
    const body = await denied.text()
    assert.equal(JSON.parse(body).code, 'admin_auth')
    for (const secret of [password, valid.slice(6), invalid.slice(6)]) assert.ok(!body.includes(secret))
  }
  const accepted = await request(valid)
  assert.equal(accepted.status, 200)
  assert.equal(accepted.headers.get('set-cookie'), null)
  assert.equal(accepted.headers.get('cache-control'), 'no-store')
  assert.equal('token' in await accepted.json(), false)
})

test('admin password: stop comparing after 12 failures per peer, reset after one minute', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { url } = await start(t, { adminPassword })
  const request = (password: string, peer: number) => fetch(url + endpoint, {
    headers: { Authorization: adminAuthorization(password), 'X-Forwarded-For': '192.0.2.' + peer },
  })
  for (let attempt = 1; attempt <= 12; attempt++) {
    assert.equal((await request(adminPassword, attempt)).status, 200)
    assert.equal((await request('wrong-password-' + attempt, attempt)).status, 401)
  }
  assert.equal((await request(adminPassword, 13)).status, 429)
  now += 60_000
  assert.equal((await request(adminPassword, 13)).status, 200)
})

test('admin: independent credentials, closed by default, no team privileges or unbounded guesses', async t => {
  const { publicKey, pack } = publisher()
  const options = { database: ':memory:', adminPassword }
  assert.throws(() => createRelay({ ...options, dingtalkKey: adminPassword }), /SPARK_ADMIN_PASSWORD/)
  assert.throws(() => createRelay({ ...options, updatePublicKey: adminPassword }), /SPARK_ADMIN_PASSWORD/)
  const disabled = await start(t, {})
  assert.equal((await disabled.get(latest)).status, 204)
  assert.equal((await disabled.publish(pack())).status, 401)
  const unconfigured = await start(t, options)
  assert.equal((await unconfigured.status()).configured, true)
  assert.equal((await unconfigured.publish(pack())).status, 201)
  const stale = await start(t, { ...options, updatePublicKey: 'retired' })
  const other = publisher().pack()
  assert.equal((await stale.publish(other)).status, 201)
  const served = Buffer.from(await (await stale.get(packages + (await stale.status()).active!.id)).arrayBuffer())
  assert.deepEqual(served, payload(other))
  const wrongKey = await (await stale.get(latest)).json()
  assert.deepEqual(wrongKey, header(other))
  assert.throws(() => verifyDesktopManifest(wrongKey, publicKey, target), /签名/)
  const instance = await start(t, { ...options, updatePublicKey: publicKey })
  const { url } = instance
  const session = await provision(url, { handle: 'alice', displayName: '测试', password: 'test-password' })
  assert.equal((await fetch(url + endpoint, { headers: { Authorization: 'Bearer ' + session.token } })).status, 401)
  assert.equal((await fetch(url + endpoint, { headers: { Authorization: 'Bearer ' + adminPassword } })).status, 401)
  assert.equal((await fetch(url + '/v1/snapshot', { headers: admin })).status, 401)
  assert.equal((await fetch(url + endpoint, { method: 'POST', body: 'not json' })).status, 401)
  assert.equal((await fetch(url + endpoint, { method: 'POST', headers: admin, body: 'not a package' })).status, 412)
  const ready = { ...admin, 'If-Match': '"none"' }
  assert.equal((await fetch(url + endpoint, { method: 'POST', headers: ready, body: 'not a package' })).status, 415)
  assert.equal((await instance.get(endpoint)).status, 401)
  let result = 401
  for (let count = 0; count < 61 && result === 401; count++) result = (await instance.get(endpoint)).status
  assert.equal(result, 429)
  assert.equal((await instance.status()).configured, true)
})

test('releases: signed, bounded uploads, compare-and-swap, current package only, withdrawal and version floor', async t => {
  const { publicKey, pack } = publisher()
  const { url, status, publish, get, withdraw } = await start(t, { adminPassword, updatePublicKey: publicKey })
  const first = pack()
  const second = pack({ version: '0.3.0' })
  const broken = Buffer.from(first)
  broken[broken.length - 1] ^= 1
  for (const invalid of [pack({ size: 1 }), broken, Buffer.from('not a release')]) {
    assert.equal((await publish(invalid)).status, 422)
  }
  const oversized = request(url + endpoint, {
    method: 'POST',
    headers: { ...admin, 'If-Match': '"none"', 'Content-Type': 'application/octet-stream', 'Content-Length': MAX_DESKTOP_BYTES + 1 },
  })
  oversized.flushHeaders()
  const [limit] = await once(oversized, 'response')
  limit.resume()
  oversized.destroy()
  assert.equal(limit.statusCode, 413)
  assert.deepEqual((await status()).history, [])
  const race = await Promise.all([publish(first), publish(first)])
  assert.deepEqual(race.map(response => response.status).sort(), [201, 412])
  const current = (await status()).active!
  assert.equal(current.size, first.length)
  const summary = await get(latest)
  assert.equal(summary.headers.get('cache-control'), 'no-store')
  const manifest = verifyDesktopManifest(header(first), publicKey, target)
  assert.deepEqual(await summary.json(), manifest)
  assert.equal(current.id, desktopReleaseId(manifest))
  const response = await get(packages + current.id)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('content-type'), 'application/octet-stream')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), payload(first))
  assert.equal((await publish(second, current.id)).status, 201)
  assert.equal((await get(packages + current.id)).status, 404)
  const active = (await status()).active!
  assert.notEqual(active.id, current.id)
  assert.equal((await withdraw(current.id)).status, 412)
  assert.equal((await withdraw(current.id, active.id)).status, 409)
  assert.equal((await publish(first, active.id)).status, 409)
  assert.equal((await withdraw(active.id)).status, 200)
  assert.equal((await get(packages + active.id)).status, 404)
  assert.equal((await get(latest)).status, 204)
  const withdrawn = await status()
  assert.equal(withdrawn.active, null)
  assert.ok(withdrawn.history[0].withdrawnAt)
  assert.equal((await publish(second, withdrawn.revision)).status, 409)
  const next = pack({ version: '0.4.0' })
  assert.equal((await publish(next)).status, 412)
  assert.equal((await publish(next, withdrawn.revision)).status, 201)
})

test('releases: bounded metadata, ignore legacy key changes but recheck persisted content and retain withdrawals', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-releases-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { publicKey, pack } = publisher()
  const config = { database: join(dir, 'relay.sqlite'), adminPassword, updatePublicKey: publicKey }
  const first = await start(t, config)
  let revision = 'none'
  for (let i = 0; i < 21; i++) {
    const posted = await first.publish(pack({ version: '1.0.' + i }), revision)
    assert.equal(posted.status, 201)
    revision = (await posted.json() as ReleaseState).revision
  }
  await first.server[Symbol.asyncDispose]()
  const rotated = await start(t, { ...config, updatePublicKey: releaseFixture().publicKey })
  assert.equal((await rotated.get(latest)).status, 200)
  assert.equal((await rotated.get(packages + revision)).status, 200)
  assert.equal((await rotated.status()).items.find(item => item.id === revision)?.status, 'active')
  await rotated.server[Symbol.asyncDispose]()
  const restored = await start(t, config)
  const state = await restored.status()
  assert.equal(state.history.length, 20)
  assert.equal(state.total, 21)
  const page = await fetch(restored.url + endpoint + '?page=2', { headers: admin })
  assert.equal((await page.json() as ReleaseState).items.length, 1)
  assert.equal(state.active?.id, revision)
  assert.equal((await restored.get(latest)).status, 200)
  await restored.server[Symbol.asyncDispose]()
  const db = new DatabaseSync(config.database)
  try {
    const stored = db.prepare('SELECT file FROM desktop_releases WHERE file IS NOT NULL').all()
    assert.equal(stored.length, 1)
    writeFileSync(join(config.database + '.desktop', String(stored[0].file)), Buffer.alloc(64))
  } finally { db.close() }
  const damaged = await start(t, config)
  assert.equal((await damaged.get(latest)).status, 204)
  assert.equal((await damaged.status()).items.find(item => item.id === revision)?.status, 'paused')
  assert.equal((await damaged.get(packages + revision)).status, 404)
  const repaired = await damaged.publish(pack({ version: '1.1.0' }), revision)
  const id = (await repaired.json() as ReleaseState).revision
  assert.equal((await damaged.withdraw(id)).status, 200)
  await damaged.server[Symbol.asyncDispose]()
  const reopened = await start(t, config)
  assert.equal((await reopened.get(latest)).status, 204)
  assert.ok((await reopened.status()).history[0].withdrawnAt)
})

function management(url: string) {
  return (path: string, method = 'GET', revision?: string, data?: unknown, fields?: ReleaseMetadata) => {
    const headers = new Headers(admin)
    if (revision) headers.set('If-Match', '"' + revision + '"')
    if (fields) headers.set('X-Spark-Release-Metadata', encodeURIComponent(JSON.stringify(fields)))
    if (data !== undefined) headers.set('Content-Type', Buffer.isBuffer(data) ? 'application/octet-stream' : 'application/json')
    const body = Buffer.isBuffer(data) ? new Uint8Array(data) : JSON.stringify(data)
    return fetch(url + channel + path, { method, headers, body })
  }
}

test('drafts: signed replacement, private metadata, publication, deletion and redacted audit', async t => {
  const { publicKey, pack } = publisher()
  const { url, get, status, withdraw } = await start(t, { adminPassword, updatePublicKey: publicKey })
  const api = management(url)
  const fields = { title: '内部 Beta', remark: '小组评审\n第二轮' }
  assert.equal((await get('/v1/admin/audit')).status, 401)
  assert.equal((await api('drafts', 'POST', undefined, pack())).status, 412)
  assert.equal((await api('drafts', 'POST', 'none', pack(), { ...fields, title: 'a\nb' })).status, 400)
  const created = await api('drafts', 'POST', 'none', pack(), fields)
  assert.equal(created.status, 201)
  const draft = await created.json() as ReleaseDetail
  assert.equal(created.headers.get('etag'), '"' + draft.revision + '"')
  assert.equal(draft.item.status, 'draft')
  assert.equal(draft.item.remark, fields.remark)
  assert.equal((await get(latest)).status, 204)
  assert.equal((await get(packages + draft.item.id)).status, 404)
  const path = 'drafts/' + draft.item.id
  assert.equal((await api(path, 'PATCH', 'none', fields)).status, 412)
  assert.equal((await api(path, 'PATCH', draft.revision, { ...fields, notes: '改写' })).status, 400)
  assert.equal((await api('drafts', 'POST', draft.revision, pack())).status, 409)
  assert.equal((await api('releases', 'POST', draft.revision, pack({ notes: '同版本不同签名' }))).status, 409)
  assert.equal((await api(path, 'PUT', draft.revision, pack({ sha256: '0'.repeat(64) }))).status, 422)
  const edited = await api(path, 'PATCH', draft.revision, { ...fields, title: '待发布' })
  const saved = await edited.json() as ReleaseDetail
  assert.equal(saved.item.title, '待发布')
  assert.equal(saved.item.id, draft.item.id)
  const signed = pack({ notes: '新签名说明' })
  const replacement = await api(path, 'PUT', saved.revision, signed)
  assert.equal(replacement.status, 200)
  const next = await replacement.json() as ReleaseDetail
  assert.notEqual(next.item.id, draft.item.id)
  assert.equal(next.item.title, '待发布')
  assert.equal(next.item.notes, '新签名说明')
  assert.equal((await api('releases/' + draft.item.id)).status, 404)
  const filtered = await api('releases?q=' + encodeURIComponent('小组') + '&status=draft&limit=1')
  const state = await filtered.json() as ReleaseState
  assert.deepEqual(state.items, [next.item])
  assert.equal(state.draftCount, 1)
  assert.equal(state.floor, null)
  assert.equal((await api('releases?limit=101')).status, 400)
  const id = next.item.id
  const publish = 'drafts/' + id + '/publish'
  const results = await Promise.all([api(publish, 'POST', next.revision), api(publish, 'POST', next.revision)])
  assert.deepEqual(results.map(r => r.status).sort(), [200, 412])
  const active = await status()
  assert.equal(active.active?.id, id)
  assert.equal(active.draftCount, 0)
  assert.equal(active.items[0].status, 'active')
  assert.equal(active.items[0].remark, fields.remark)
  const record = 'releases/' + id
  assert.equal((await api(record, 'DELETE', active.revision)).status, 409)
  const changed = await api(record, 'PATCH', active.revision, fields)
  const internal = await changed.json() as ReleaseDetail
  assert.equal(internal.item.title, fields.title)
  assert.deepEqual(await (await get(latest)).json(), verifyDesktopManifest(header(signed), publicKey, target))
  assert.deepEqual(Buffer.from(await (await get(packages + id)).arrayBuffer()), payload(signed))
  assert.equal((await withdraw(id, active.revision)).status, 412)
  assert.equal((await withdraw(id, internal.revision)).status, 200)
  const detail = await (await api(record)).json() as ReleaseDetail
  assert.equal(detail.item.status, 'withdrawn')
  assert.equal((await api(record, 'DELETE', detail.revision)).status, 200)
  assert.equal((await status()).total, 0)
  const audit = await fetch(url + '/v1/admin/audit?category=release&limit=10', { headers: admin })
  assert.equal(audit.headers.get('cache-control'), 'no-store')
  const page = await audit.json() as AuditPage
  assert.deepEqual(page.items.map(item => item.action),
    ['delete', 'withdraw', 'edit', 'publish', 'draft-replace', 'draft-edit', 'draft-create'])
  assert.equal(page.items[4].previousId, draft.item.id)
  assert.equal(page.items[0].target, id)
  assert.ok(page.items.every(item => item.platform === target))
  for (const secret of [adminPassword, admin.Authorization, '小组', '新签名说明', fields.title]) {
    assert.ok(!JSON.stringify(page).includes(secret))
  }
})

test('drafts: capacity, stale draft, revalidation and failure to audit all preserve state', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-drafts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const database = join(dir, 'relay.sqlite')
  const { pack } = publisher()
  const { url, status, publish } = await start(t, { adminPassword, database })
  const api = management(url)
  const { maxDrafts } = await status()
  const ids: string[] = []
  for (let i = 0; i < maxDrafts; i++) {
    const created = await api('drafts', 'POST', (await status()).revision, pack({ version: '1.0.' + i }))
    assert.equal(created.status, 201)
    ids.push((await created.json() as ReleaseDetail).item.id)
  }
  const full = await status()
  const denied = await api('drafts', 'POST', full.revision, pack())
  assert.equal(denied.status, 409)
  assert.equal((await denied.json()).code, 'draft_limit')
  assert.equal((await api('drafts/' + ids[0], 'DELETE', full.revision)).status, 200)
  const current = await status()
  assert.equal(current.draftCount, maxDrafts - 1)
  const db = new DatabaseSync(database)
  try {
    const row = db.prepare('SELECT file FROM desktop_releases WHERE id = ?').get(ids[1])!
    writeFileSync(join(database + '.desktop', String(row.file)), Buffer.alloc(64))
    assert.equal((await api('drafts/' + ids[1] + '/publish', 'POST', current.revision)).status, 422)
    assert.deepEqual(await status(), current)
    assert.equal((await publish(pack({ version: '2.0.0' }), current.revision)).status, 201)
    const before = await status()
    const stale = await api('drafts/' + ids[2] + '/publish', 'POST', before.revision)
    assert.equal(stale.status, 409)
    assert.equal((await stale.json()).code, 'release_version')
    db.exec("CREATE TRIGGER deny_audit BEFORE INSERT ON admin_audit BEGIN SELECT raise(ABORT, 'no audit'); END")
    assert.equal((await publish(pack({ version: '3.0.0' }), before.revision)).status, 500)
    assert.deepEqual(await status(), before)
    assert.equal((await status()).active?.id, before.active?.id)
  } finally { db.close() }
})

test('legacy workbench data stays intact but cannot be served, changed or used as a desktop floor', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-legacy-releases-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { publicKey, pack } = releaseFixture()
  const config = { database: join(dir, 'relay.sqlite'), adminPassword, updatePublicKey: publicKey }
  const bytes = pack({ version: '8.2.10' })
  const manifest = header(bytes)
  const id = createHash('sha256').update(bytes.subarray(0, bytes.indexOf(10))).digest('hex')
  const legacy = new DatabaseSync(config.database)
  try {
    legacy.exec(`
      CREATE TABLE releases (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, version TEXT NOT NULL, notes TEXT NOT NULL,
        size INTEGER NOT NULL, publishedAt INTEGER NOT NULL, withdrawnAt INTEGER, package BLOB
      ) STRICT
    `)
    legacy.prepare('INSERT INTO releases (id, version, notes, size, publishedAt, package) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, manifest.version, manifest.notes, bytes.length, Date.now(), bytes)
    new AdminAudit(legacy).release('publish', id, manifest.version)
  } finally { legacy.close() }
  const first = await start(t, config)
  assert.equal((await first.get('/v1/updates/latest')).status, 204)
  assert.equal((await first.get('/v1/updates/packages/' + id)).status, 404)
  for (const [method, path] of [
    ['GET', 'releases'], ['POST', 'releases'], ['POST', 'drafts'], ['POST', 'drafts/' + id + '/publish'],
    ['PATCH', 'releases/' + id], ['DELETE', 'releases/' + id], ['POST', 'withdraw'],
  ]) {
    const response = await fetch(first.url + '/v1/admin/' + path, {
      method, headers: { ...admin, 'If-Match': '"' + id + '"', 'Content-Type': 'application/octet-stream' },
      body: method === 'POST' ? new Uint8Array(bytes) : undefined,
    })
    assert.equal(response.status, 404)
  }
  assert.equal((await first.status()).floor, null)
  const updates = await fetch(first.url + '/v1/admin/bundle', { headers: admin })
  assert.equal((await updates.json()).floor, null)
  const audit = await fetch(first.url + '/v1/admin/audit', { headers: admin })
  const log = await audit.json() as AuditPage
  assert.equal(log.total, 1)
  assert.equal(log.items[0].target, id)
  assert.equal(log.items[0].platform, null)
  await first.server[Symbol.asyncDispose]()
  const db = new DatabaseSync(config.database)
  try {
    const stored = db.prepare('SELECT package FROM releases WHERE id = ?').get(id)
    assert.deepEqual(Buffer.from(stored!.package as Uint8Array), bytes)
  } finally { db.close() }
})

test('desktop publications: deleting newest withdrawn history cannot lower the version floor on restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-floor-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { publicKey, pack } = publisher()
  const config = { database: join(dir, 'relay.sqlite'), adminPassword, updatePublicKey: publicKey }
  const bytes = pack({ version: '1.2.10' })
  const first = await start(t, config)
  assert.equal((await first.publish(bytes)).status, 201)
  const id = desktopReleaseId(verifyDesktopManifest(header(bytes), publicKey, target))
  assert.equal((await first.status()).active?.id, id)
  const withdrawn = await (await first.withdraw(id)).json() as ReleaseState
  const remove = await management(first.url)('releases/' + id, 'DELETE', withdrawn.revision)
  assert.equal(remove.status, 200)
  await first.server[Symbol.asyncDispose]()
  const reopened = await start(t, config)
  const state = await reopened.status()
  assert.equal(state.floor, '1.2.10')
  assert.equal(state.active, null)
  assert.equal(state.total, 0)
  assert.notEqual(state.revision, 'none')
  assert.equal((await reopened.publish(bytes, state.revision)).status, 409)
  assert.equal((await reopened.publish(pack({ version: '1.2.9' }), state.revision)).status, 409)
  assert.equal((await reopened.publish(pack({ version: '1.2.11' }), state.revision)).status, 201)
})
