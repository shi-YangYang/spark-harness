import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { AuditPage } from '../src/relay/audit.ts'
import { createRelay } from '../src/relay/index.ts'
import type { ReleaseDetail, ReleaseMetadata, ReleaseState } from '../src/relay/releases.ts'
import {
  desktopReleaseId, type DesktopTarget, MAX_DESKTOP_BYTES, verifyDesktopManifest,
} from '../src/shared/desktop-release.ts'
import { MAX_MANIFEST_BYTES, MAX_RELEASE_BYTES } from '../src/shared/release.ts'
import { installerFixture, releaseFixture } from './release-fixture.ts'

const token = randomBytes(32).toString('hex')
const admin = { Authorization: 'Bearer ' + token }
const mac = 'darwin-arm64'
const win = 'win32-x64'

function directory(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'spark-desktop-relay-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return join(root, 'relay.sqlite')
}

async function start(t: TestContext, updatePublicKey?: string, database = ':memory:') {
  const relay = createRelay({ database, adminToken: token, updatePublicKey })
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  const stop = () => relay[Symbol.asyncDispose]()
  t.after(async () => { if (relay.listening) await stop() })
  const origin = 'http://127.0.0.1:' + (relay.address() as AddressInfo).port
  const get = (path: string) => fetch(origin + path)
  function channel(target: DesktopTarget) {
    const root = origin + '/v1/admin/desktop/' + target + '/'
    const publicRoot = '/v1/updates/desktop/' + target + '/'
    const api = (path: string, method = 'GET', revision?: string, value?: unknown, fields?: ReleaseMetadata) => {
      const headers = new Headers(admin)
      if (revision) headers.set('If-Match', '"' + revision + '"')
      if (fields) headers.set('X-Spark-Release-Metadata', encodeURIComponent(JSON.stringify(fields)))
      if (value !== undefined) headers.set('Content-Type', Buffer.isBuffer(value) ? 'application/octet-stream' : 'application/json')
      const body = Buffer.isBuffer(value) ? new Uint8Array(value) : JSON.stringify(value)
      return fetch(root + path, { headers, method, body })
    }
    return {
      api, root, latest: () => get(publicRoot + 'latest'), download: (id: string) => get(publicRoot + 'packages/' + id),
      post: (body: Buffer, revision = 'none') => api('releases', 'POST', revision, body),
      async status() {
        const response = await api('releases')
        assert.equal(response.status, 200)
        const state = await response.json() as ReleaseState
        assert.equal(response.headers.get('etag'), '"' + state.revision + '"')
        return state
      },
    }
  }
  return { get, origin, apple: channel(mac), windows: channel(win), stop }
}

test('desktop channels: raw installers, independent version floors and strict upload and download boundaries', async t => {
  const { desktop, pack, publicKey } = releaseFixture()
  const withoutKey = await start(t)
  assert.equal((await withoutKey.apple.post(desktop(mac))).status, 201)
  const stale = await start(t, publicKey)
  assert.equal((await stale.apple.post(releaseFixture().desktop(mac))).status, 201)
  const served = await (await stale.apple.latest()).json()
  assert.throws(() => verifyDesktopManifest(served, publicKey, mac), /签名/)
  const { get, apple, windows, origin } = await start(t, publicKey)
  assert.equal((await get('/v1/admin/desktop/' + mac + '/releases')).status, 401)
  assert.equal((await get('/v1/updates/desktop/linux-x64/latest')).status, 404)
  assert.equal((await apple.latest()).status, 204)
  assert.equal((await apple.api('drafts', 'POST', 'none', {})).status, 415)
  assert.equal((await apple.api('drafts', 'POST', undefined, desktop(mac))).status, 412)
  const wrong = desktop(mac)
  wrong[wrong.length - 1] ^= 1
  for (const bytes of [wrong, desktop(mac, { sha256: 'f'.repeat(64) }), pack(), desktop(win), desktop(mac, {}, installerFixture(win)),
    desktop(mac, { size: 1024 }), Buffer.alloc(MAX_MANIFEST_BYTES + 1), Buffer.concat([desktop(mac), Buffer.from('!')]),
    Buffer.concat([Buffer.from('{"format":2,'), desktop(mac).subarray(1)])]) {
    assert.equal((await apple.post(bytes)).status, 422)
  }
  const large = installerFixture(mac, MAX_RELEASE_BYTES + 5000)
  const bytes = desktop(mac, { notes: '新桌面' }, large)
  assert.equal((await apple.status()).maxBytes, MAX_DESKTOP_BYTES)
  assert.equal((await apple.post(bytes)).status, 201)
  const current = (await apple.status()).active!
  assert.equal(current.size, bytes.length)
  const manifest = verifyDesktopManifest(await (await apple.latest()).json(), publicKey, mac)
  assert.equal(current.id, desktopReleaseId(manifest))
  const download = await apple.download(current.id)
  assert.equal(download.headers.get('content-length'), String(large.length))
  assert.match(download.headers.get('content-disposition')!, /darwin-arm64\.dmg/)
  assert.equal(download.headers.get('cache-control'), 'no-store')
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), large)
  assert.equal((await windows.latest()).status, 204)
  assert.equal((await windows.post(desktop(win))).status, 201)
  const other = (await windows.status()).active!
  assert.equal(other.version, current.version)
  assert.notEqual(other.id, current.id)
  assert.equal((await windows.download(current.id)).status, 404)
  assert.equal((await apple.download(other.id)).status, 404)
  assert.equal((await apple.download('..%2Frelay.sqlite')).status, 404)
  assert.deepEqual(Buffer.from(await (await windows.download(other.id)).arrayBuffer()), installerFixture(win))
  assert.equal((await get('/v1/updates/latest')).status, 204)
  const old = await fetch(origin + '/v1/admin/releases', { headers: admin })
  assert.equal((await old.json() as ReleaseState).maxBytes, MAX_RELEASE_BYTES)
  assert.equal((await apple.post(desktop(mac, { version: '0.3.0' }), current.id)).status, 201)
  assert.equal((await apple.download(current.id)).status, 404)
  assert.equal((await apple.api('releases/' + current.id, 'DELETE', (await apple.status()).revision)).status, 200)
  assert.equal((await windows.status()).revision, other.id)
})

test('desktop drafts: replacement, private edits, stale publish, withdrawal, audit and durable floor after deletion', async t => {
  const db = directory(t)
  const legacy = new DatabaseSync(db)
  legacy.exec(`CREATE TABLE admin_audit (seq INTEGER PRIMARY KEY, at INTEGER, category TEXT, action TEXT,
    target TEXT, version TEXT, previousId TEXT) STRICT;
    INSERT INTO admin_audit (seq, at, category, action, target) VALUES (1,1,'account','create','legacy')`)
  legacy.close()
  const { desktop, publicKey } = releaseFixture()
  const { apple, windows, origin, stop } = await start(t, publicKey, db)
  const { api } = apple
  const fields = { title: '小组内测', remark: '仅限内部' }
  const created = await api('drafts', 'POST', 'none', desktop(mac), fields)
  assert.equal(created.status, 201)
  const first = await created.json() as ReleaseDetail
  assert.equal(first.item.title, fields.title)
  assert.equal((await apple.download(first.item.id)).status, 404)
  assert.equal((await apple.latest()).status, 204)
  const path = 'drafts/' + first.item.id
  assert.equal((await api('drafts', 'POST', first.revision, desktop(mac))).status, 409)
  assert.equal((await api(path, 'PATCH', 'none', fields)).status, 412)
  assert.equal((await api(path, 'PATCH', first.revision, { ...fields, notes: '改写' })).status, 400)
  const edited = await (await api(path, 'PATCH', first.revision, { ...fields, title: '已编辑' })).json() as ReleaseDetail
  assert.equal((await api(path, 'PUT', edited.revision, desktop(win))).status, 422)
  const replacement = desktop(mac, { notes: '新说明' })
  const saved = await (await api(path, 'PUT', edited.revision, replacement)).json() as ReleaseDetail
  assert.equal(saved.item.title, '已编辑')
  assert.equal(saved.item.notes, '新说明')
  assert.equal((await api('releases/' + first.item.id)).status, 404)
  assert.equal((await windows.api('releases/' + saved.item.id)).status, 404)
  assert.equal((await apple.post(desktop(mac), saved.revision)).status, 409)
  const filtered = await (await api('releases?status=draft&q=' + encodeURIComponent('内部'))).json() as ReleaseState
  assert.deepEqual(filtered.items, [saved.item])
  assert.equal(readdirSync(db + '.desktop').length, 1)
  const id = saved.item.id
  const publish = () => api('drafts/' + id + '/publish', 'POST', saved.revision)
  assert.deepEqual((await Promise.all([publish(), publish()])).map(r => r.status).sort(), [200, 412])
  assert.equal((await apple.status()).revision, id)
  assert.equal((await api('releases/' + id, 'DELETE', id)).status, 409)
  assert.equal((await api('withdraw', 'POST', saved.revision, { id })).status, 412)
  const withdrawn = await (await api('withdraw', 'POST', id, { id })).json() as ReleaseState
  assert.equal(withdrawn.revision, 'withdrawn-' + id)
  assert.equal((await apple.download(id)).status, 404)
  assert.deepEqual(readdirSync(db + '.desktop'), [])
  assert.equal((await api('releases/' + id, 'DELETE', withdrawn.revision)).status, 200)
  const page = await (await fetch(origin + '/v1/admin/audit', { headers: admin })).json() as AuditPage
  assert.deepEqual(page.items.map(item => item.action),
    ['delete', 'withdraw', 'publish', 'draft-replace', 'draft-edit', 'draft-create', 'create'])
  assert.equal(page.items[0].platform, mac)
  assert.equal(page.items[3].previousId, first.item.id)
  assert.equal(page.items.at(-1)?.platform, null)
  assert.ok(!JSON.stringify(page).includes(fields.remark))
  await stop()
  const restored = await start(t, publicKey, db)
  const state = await restored.apple.status()
  assert.equal(state.floor, '0.2.0')
  assert.equal(state.total, 0)
  assert.equal((await restored.apple.post(desktop(mac), state.revision)).status, 409)
  assert.equal((await restored.windows.post(desktop(win))).status, 201)
})

test('desktop files: ignore key changes, fail closed on failed transactions and damaged files', async t => {
  const db = directory(t)
  const { desktop, publicKey } = releaseFixture()
  const first = await start(t, publicKey, db)
  assert.equal((await first.apple.post(desktop(mac))).status, 201)
  const state = await first.apple.status()
  const id = state.active!.id
  const dir = db + '.desktop'
  const initial = readdirSync(dir)
  const file = join(dir, initial[0])
  if (process.platform !== 'win32') {
    assert.equal(statSync(dir).mode & 0o777, 0o700)
    assert.equal(statSync(file).mode & 0o777, 0o600)
  }
  const sql = new DatabaseSync(db)
  try {
    assert.equal(sql.prepare('SELECT typeof(file) AS kind FROM desktop_releases').get()?.kind, 'text')
    sql.exec("CREATE TRIGGER deny_audit BEFORE INSERT ON admin_audit BEGIN SELECT raise(ABORT, 'no audit'); END")
    assert.equal((await first.apple.post(desktop(mac, { version: '0.4.0' }), id)).status, 500)
    assert.deepEqual(await first.apple.status(), state)
    assert.deepEqual(readdirSync(dir), initial)
    sql.exec('DROP TRIGGER deny_audit')
  } finally { sql.close() }
  const draft = await (await first.apple.api('drafts', 'POST', id, desktop(mac, { version: '0.3.0' }))).json() as ReleaseDetail
  await first.stop()
  const rotated = await start(t, releaseFixture().publicKey, db)
  assert.equal((await rotated.apple.latest()).status, 200)
  assert.equal((await rotated.apple.download(id)).status, 200)
  assert.equal((await rotated.apple.status()).items.find(item => item.id === id)?.status, 'active')
  const publish = 'drafts/' + draft.item.id + '/publish'
  await rotated.stop()
  const restored = await start(t, publicKey, db)
  assert.equal((await restored.apple.latest()).status, 200)
  const damaged = installerFixture(mac)
  damaged[0] ^= 1
  writeFileSync(join(dir, readdirSync(dir).find(name => name !== initial[0])!), damaged)
  assert.equal((await restored.apple.api(publish, 'POST', draft.revision)).status, 422)
  assert.equal((await restored.apple.status()).active?.id, id)
  writeFileSync(file, damaged)
  assert.equal((await restored.apple.latest()).status, 204)
  assert.equal((await restored.apple.status()).items.find(item => item.id === id)?.status, 'paused')
  assert.equal((await restored.apple.download(id)).status, 404)
  const deleted = await restored.apple.api('drafts/' + draft.item.id, 'DELETE', draft.revision)
  assert.equal(deleted.status, 200)
  const repaired = await restored.apple.post(desktop(mac, { version: '0.3.0' }), (await restored.apple.status()).revision)
  assert.equal(repaired.status, 201)
  assert.equal((await restored.apple.latest()).status, 200)
  assert.equal(readdirSync(dir).length, 1)
})

test('streaming uploads: split header, concurrency limits, abort cleanup and commit-time ETag', async t => {
  const db = directory(t)
  const { desktop, publicKey } = releaseFixture()
  const { apple, get } = await start(t, publicKey, db)
  const bytes = desktop(mac)
  const dir = db + '.desktop'
  const headers = { ...admin, 'If-Match': '"none"', 'Content-Type': 'application/octet-stream' }
  const tooLarge = request(apple.root + 'drafts', {
    method: 'POST', headers: { ...headers, 'Content-Length': MAX_DESKTOP_BYTES + 1 },
  })
  tooLarge.flushHeaders()
  const [limit] = await once(tooLarge, 'response')
  limit.resume()
  tooLarge.destroy()
  assert.equal(limit.statusCode, 413)
  const draft = await (await apple.api('drafts', 'POST', 'none', bytes)).json() as ReleaseDetail
  const publish = () => apple.api('drafts/' + draft.item.id + '/publish', 'POST', draft.revision)
  function slow() {
    const req = request(apple.root + 'drafts', {
      method: 'POST', headers: { ...headers, 'If-Match': '"' + draft.revision + '"' },
    })
    req.on('error', () => {})
    req.write(bytes.subarray(0, 15))
    t.after(() => { req.destroy() })
    return req
  }
  async function waitFor(count: number) {
    for (let i = 0; i < 100; i++) {
      try { if (readdirSync(dir).length === count) return }
      catch { /* The directory is created on the first upload. */ }
      await delay(10)
    }
    assert.fail('Unexpected number of staged installers: ' + count)
  }
  const pending = slow()
  const aborted = slow()
  await waitFor(3)
  assert.equal((await get('/healthz')).status, 200)
  assert.equal((await apple.latest()).status, 204)
  assert.equal((await apple.post(bytes, draft.revision)).status, 429)
  assert.equal((await publish()).status, 429)
  aborted.destroy()
  await waitFor(2)
  assert.equal((await publish()).status, 200)
  const result = once(pending, 'response')
  pending.end(bytes.subarray(15))
  const [response] = await result
  response.resume()
  assert.equal(response.statusCode, 412)
  await waitFor(1)
  assert.equal((await apple.status()).draftCount, 0)
})
