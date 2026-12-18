import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { AuditPage } from '../src/relay/audit.ts'
import { createRelay } from '../src/relay/index.ts'
import type { BundleState } from '../src/relay/release-bundle.ts'
import { desktopReleaseId, verifyDesktopManifest } from '../src/shared/desktop-release.ts'
import { MAX_RELEASE_BYTES, releaseId, verifyReleaseManifest } from '../src/shared/release.ts'
import { MAX_BUNDLE_BYTES, MAX_BUNDLE_MANIFEST_BYTES } from '../src/shared/release-bundle.ts'
import { installerFixture, releaseFixture } from './release-fixture.ts'

const adminToken = randomBytes(32).toString('hex')
const admin = { Authorization: 'Bearer ' + adminToken }
const upload = (revision: string) => ({
  ...admin, 'If-Match': '"' + revision + '"', 'Content-Type': 'application/octet-stream',
})
const mac = 'darwin-arm64'
const win = 'win32-x64'

function temporary(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'spark-relay-bundle-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  return join(root, 'relay.sqlite')
}

async function start(t: TestContext, updatePublicKey?: string, database = temporary(t)) {
  const relay = createRelay({ database, adminToken, updatePublicKey })
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  const stop = () => relay[Symbol.asyncDispose]()
  t.after(async () => { if (relay.listening) await stop() })
  const origin = 'http://127.0.0.1:' + (relay.address() as AddressInfo).port
  const endpoint = origin + '/v1/admin/bundle'
  const get = (path: string) => fetch(origin + path)
  const files = () => existsSync(database + '.desktop') ? readdirSync(database + '.desktop').sort() : []
  const post = (revision: string, bytes: Buffer, url = endpoint) =>
    fetch(url, { method: 'POST', headers: upload(revision), body: new Uint8Array(bytes) })
  async function status() {
    const res = await fetch(endpoint, { headers: admin })
    assert.equal(res.status, 200)
    const state = await res.json() as BundleState
    assert.equal(res.headers.get('etag'), '"' + state.revision + '"')
    return state
  }
  async function audit() {
    return await (await fetch(origin + '/v1/admin/audit', { headers: admin })).json() as AuditPage
  }
  return { origin, endpoint, files, get, post, status, stop, audit }
}

test('one signed upload serves the original format 1 and both raw installers, including after relay restart', async t => {
  const database = temporary(t)
  const publisher = releaseFixture()
  const { publicKey, joinBundle, desktop, pack } = publisher
  const first = await start(t, publicKey, database)
  const empty = await first.status()
  assert.equal(empty.configured, true)
  assert.equal(empty.maxBytes, MAX_BUNDLE_BYTES)
  assert.equal(empty.maxManifestBytes, MAX_BUNDLE_MANIFEST_BYTES)
  assert.deepEqual(empty.installers, [])
  const info = { version: '1.2.3', notes: '桌面更新\n工作台更新' }
  const installers = { [mac]: installerFixture(mac, MAX_RELEASE_BYTES + 1001), [win]: installerFixture(win) }
  const bytes = joinBundle(pack(info), desktop(mac, info, installers[mac]), desktop(win, info, installers[win]))
  const res = await first.post(empty.revision, bytes)
  assert.equal(res.status, 201)
  const state = await res.json() as BundleState
  assert.equal(res.headers.get('etag'), '"' + state.revision + '"')
  assert.notEqual(state.revision, empty.revision)
  assert.equal(state.floor, info.version)
  assert.deepEqual(state.workbench, info)
  assert.deepEqual(state.installers.map(i => i.target), [mac, win])
  assert.equal(first.files().length, 2)
  const audit = await first.audit()
  assert.deepEqual(audit.items.map(i => [i.action, i.platform]), [['publish', win], ['publish', mac], ['publish', null]])
  await first.stop()

  const next = await start(t, publicKey, database)
  assert.deepEqual(await next.status(), state)
  const current = verifyReleaseManifest(await (await next.get('/v1/updates/latest')).json(), publicKey)
  const packageFile = await next.get('/v1/updates/packages/' + releaseId(current))
  assert.deepEqual(Buffer.from(await packageFile.arrayBuffer()), pack(info))
  for (const { target, name, size, url } of state.installers) {
    const root = '/v1/updates/desktop/' + target
    const manifest = verifyDesktopManifest(await (await next.get(root + '/latest')).json(), publicKey, target)
    assert.equal(manifest.version, info.version)
    assert.equal(url, root + '/packages/' + desktopReleaseId(manifest))
    const response = await next.get(url)
    assert.equal(response.headers.get('content-disposition'), 'attachment; filename="' + name + '"')
    assert.equal(size, installers[target].length)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), installers[target])
  }
  assert.equal((await next.post(state.revision, bytes)).status, 409)
  const newer = publisher.bundle({ version: '1.2.4' })
  assert.equal((await next.post(state.revision, newer)).status, 201)
  assert.equal(next.files().length, 2)
  for (const old of state.installers) assert.equal((await next.get(old.url)).status, 404)
})

test('combined packages require the admin, configured key, composite validator and every signed member', async t => {
  const { publicKey, bundle, pack, desktop, joinBundle } = releaseFixture()
  const signed = bundle()
  const disabled = await start(t)
  assert.equal((await disabled.post((await disabled.status()).revision, signed)).status, 409)
  const { endpoint, post, status, files } = await start(t, publicKey)
  const before = await status()
  assert.equal((await fetch(endpoint)).status, 401)
  assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401)
  assert.equal((await fetch(endpoint, { method: 'POST', headers: admin })).status, 412)
  const info = { notes: '一致的版本说明' }
  const a = desktop(mac, info)
  const b = desktop(win, info)
  const small = pack(info)
  const outer = JSON.parse(signed.subarray(0, signed.indexOf(10)).toString())
  outer.signature = outer.macos.signature
  for (const bytes of [
    Buffer.concat([Buffer.from(JSON.stringify(outer)), signed.subarray(signed.indexOf(10))]),
    releaseFixture().bundle(), small, a, Buffer.alloc(MAX_BUNDLE_MANIFEST_BYTES + 1),
    joinBundle(pack({ ...info, version: '0.3.0' }), a, b), joinBundle(pack(), a, b),
    joinBundle(small, b, a), joinBundle(small, a, releaseFixture().desktop(win, info)),
    joinBundle(small, a, desktop(win, info, installerFixture(mac))),
    signed.subarray(0, signed.length - 1), Buffer.concat([signed, Buffer.from('!')]),
  ]) assert.equal((await post(before.revision, bytes)).status, 422)
  for (const position of [signed.indexOf(10) + 1, signed.length - 3000, signed.length - 1]) {
    const altered = Buffer.from(signed)
    altered[position] ^= 1
    assert.equal((await post(before.revision, altered)).status, 422)
  }
  assert.deepEqual(await status(), before)
  assert.deepEqual(files(), [])
})

test('a conflict in the last channel rolls back earlier writes, audit, in-memory activation and staged files', async t => {
  const { publicKey, bundle, desktop } = releaseFixture()
  const { origin, post, status, files, audit, get } = await start(t, publicKey)
  const init = await post((await status()).revision, bundle())
  const original = await init.json() as BundleState
  const next = bundle({ version: '0.3.0' })
  const previousId = original.installers[1].url.split('/').at(-1)!
  const conflict = desktop(win, { version: '0.3.0', notes: '另一个已签名草稿' })
  const draft = await post(previousId, conflict, origin + '/v1/admin/desktop/' + win + '/drafts')
  assert.equal(draft.status, 201)
  const before = await status()
  const names = files()
  const log = await audit()
  assert.equal((await post(original.revision, next)).status, 412)
  const failed = await post(before.revision, next)
  assert.equal(failed.status, 409)
  assert.equal((await failed.json()).code, 'draft_conflict')
  assert.deepEqual(await status(), before)
  assert.deepEqual(files(), names)
  assert.deepEqual(await audit(), log)
  for (const file of before.installers) assert.equal((await get(file.url)).status, 200)
})

test('combined upload cancellation and a concurrent single-channel publish leave no half-published version', async t => {
  const { publicKey, bundle, desktop } = releaseFixture()
  const { origin, endpoint, files, post, status } = await start(t, publicKey)
  const initial = await status()
  const signed = bundle({ version: '2.0.0' })
  function pauseBeforeEnd() {
    const req = request(endpoint, { method: 'POST', headers: upload(initial.revision) })
    req.on('error', () => {})
    req.write(signed.subarray(0, 15))
    req.write(signed.subarray(15, -1))
    t.after(() => { req.destroy() })
    return req
  }
  async function waitForFiles(count: number) {
    for (let i = 0; i < 100 && files().length !== count; i++) await delay(10)
    assert.equal(files().length, count)
  }
  const aborted = pauseBeforeEnd()
  await waitForFiles(2)
  aborted.destroy()
  await waitForFiles(0)
  assert.deepEqual(await status(), initial)
  const pending = pauseBeforeEnd()
  await waitForFiles(2)
  const changed = await post('none', desktop(mac), origin + '/v1/admin/desktop/' + mac + '/releases')
  assert.equal(changed.status, 201)
  const result = once(pending, 'response')
  pending.end(signed.subarray(-1))
  const [response] = await result
  response.resume()
  assert.equal(response.statusCode, 412)
  assert.equal(files().length, 1)
  const current = await status()
  assert.equal(current.workbench, null)
  assert.deepEqual(current.installers.map(file => file.target), [mac])
  assert.equal(current.floor, '0.2.0')
})
