import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { request, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { AuditPage } from '../src/relay/audit.ts'
import { DesktopFiles } from '../src/relay/desktop-files.ts'
import { createRelay } from '../src/relay/index.ts'
import type { Download } from '../src/relay/installers.ts'
import type { BundleState } from '../src/relay/release-bundle.ts'
import { androidVersionCode } from '../src/shared/android-version.ts'
import { desktopReleaseId, installerName, type DesktopTarget, verifyDesktopManifest } from '../src/shared/desktop-release.ts'
import { MAX_BUNDLE_BYTES, MAX_BUNDLE_MANIFEST_BYTES, verifyBundleManifest } from '../src/shared/release-bundle.ts'
import { apkFixture } from './apk-fixture.ts'
import { installerFixture, releaseFixture } from './release-fixture.ts'
import { adminAuthorization, adminPassword } from './team-account.ts'

const admin = { Authorization: adminAuthorization(adminPassword) }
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
  const relay = createRelay({ database, adminPassword, updatePublicKey })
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
  async function downloads() {
    const response = await get('/v1/downloads')
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const result = await response.json() as { installers: Download[] }
    assert.deepEqual(Object.keys(result), ['installers'])
    return result.installers
  }
  const installer = (target: string, version: string) => origin + '/v1/admin/installers/' + target + '/' + version
  const put = (revision: string, target: DesktopTarget, version: string, bytes = installerFixture(target)) =>
    post(revision, bytes, installer(target, version))
  const withdraw = (revision: string, target: Download['target'], version: string) =>
    fetch(installer(target, version), { method: 'DELETE', headers: upload(revision) })
  return { origin, endpoint, files, get, post, status, stop, audit, downloads, installer, put, withdraw }
}

test('one signed upload without a relay key serves only both complete raw installers after restart', async t => {
  const database = temporary(t)
  const publisher = releaseFixture()
  const { publicKey, joinBundle, desktop } = publisher
  const first = await start(t, undefined, database)
  const empty = await first.status()
  assert.equal(empty.configured, true)
  assert.equal(empty.maxBytes, MAX_BUNDLE_BYTES)
  assert.equal(empty.maxManifestBytes, MAX_BUNDLE_MANIFEST_BYTES)
  assert.deepEqual(empty.installers, [])
  const info = { version: '1.2.3', notes: '桌面更新\n修复问题' }
  const installers = { [mac]: installerFixture(mac, 9 * 1024 * 1024), [win]: installerFixture(win) }
  const bytes = joinBundle(desktop(mac, info, installers[mac]), desktop(win, info, installers[win]))
  const res = await first.post(empty.revision, bytes)
  assert.equal(res.status, 201)
  const state = await res.json() as BundleState
  assert.equal(res.headers.get('etag'), '"' + state.revision + '"')
  assert.notEqual(state.revision, empty.revision)
  assert.equal(state.floor, info.version)
  assert.equal('workbench' in state, false)
  assert.deepEqual(state.installers.map(i => i.target), [mac, win])
  assert.equal(first.files().length, 2)
  const audit = await first.audit()
  assert.deepEqual(audit.items.map(i => [i.action, i.platform]), [['publish', win], ['publish', mac]])
  await first.stop()

  const next = await start(t, releaseFixture().publicKey, database)
  assert.deepEqual(await next.status(), state)
  assert.equal((await next.get('/v1/updates/latest')).status, 204)
  assert.equal((await next.get('/v1/updates/packages/' + '0'.repeat(64))).status, 404)
  for (const { target, name, size, url } of state.installers) {
    assert.ok(target !== 'android')
    const root = '/v1/updates/desktop/' + target
    const manifest = verifyDesktopManifest(await (await next.get(root + '/latest')).json(), publicKey, target)
    assert.equal(manifest.version, info.version)
    assert.equal(manifest.notes, info.notes)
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

test('combined packages require the admin, composite validator and intact contents; signature trust stays with clients', async t => {
  const { publicKey, bundle, legacyBundle, pack, desktop, joinBundle } = releaseFixture()
  const signed = bundle()
  const { endpoint, post, status, files } = await start(t, publicKey)
  const before = await status()
  assert.equal((await fetch(endpoint)).status, 401)
  assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401)
  assert.equal((await fetch(endpoint, { method: 'POST', headers: admin })).status, 412)
  const info = { notes: '一致的版本说明' }
  const a = desktop(mac, info)
  const b = desktop(win, info)
  const small = pack(info)
  const legacy = legacyBundle()
  const outer = JSON.parse(signed.subarray(0, signed.indexOf(10)).toString())
  assert.equal(verifyBundleManifest(outer, publicKey).format, 4)
  const hybrid = { ...outer, workbench: JSON.parse(small.subarray(0, small.indexOf(10)).toString()) }
  const raw = signed.subarray(signed.indexOf(10))
  outer.signature = outer.macos.signature
  assert.throws(() => verifyBundleManifest(outer, publicKey), /签名/)
  const differentKey = await start(t, publicKey)
  const mixed = joinBundle(a, releaseFixture().desktop(win, info))
  assert.throws(() => verifyBundleManifest(JSON.parse(mixed.subarray(0, mixed.indexOf(10)).toString()), publicKey), /签名/)
  assert.equal((await differentKey.post((await differentKey.status()).revision, mixed)).status, 201)
  const served = await (await differentKey.get('/v1/updates/desktop/' + win + '/latest')).json()
  assert.throws(() => verifyDesktopManifest(served, publicKey, win), /签名/)
  const outerOnly = await start(t, publicKey)
  const changed = Buffer.concat([Buffer.from(JSON.stringify(outer)), raw])
  assert.equal((await outerOnly.post((await outerOnly.status()).revision, changed)).status, 201)
  for (const bytes of [
    legacy, small, a, Buffer.alloc(MAX_BUNDLE_MANIFEST_BYTES + 1),
    Buffer.concat([Buffer.from(JSON.stringify(hybrid)), raw]),
    Buffer.concat([Buffer.from(JSON.stringify({ ...outer, format: 3 })), raw]),
    joinBundle(desktop(mac, { ...info, version: '0.3.0' }), b), joinBundle(desktop(mac), b),
    joinBundle(b, a), joinBundle(a, desktop(win, { ...info, size: 42 })),
    joinBundle(a, desktop(win, info, installerFixture(mac))),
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

test('a conflict in the last channel rolls back earlier writes, audit and staged files', async t => {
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
  assert.equal('workbench' in current, false)
  assert.deepEqual(current.installers.map(file => file.target), [mac])
  assert.equal(current.floor, '0.2.0')
})

test('direct installers: admin-only writes, exact public downloads, restart cleanup, repair and withdrawal', async t => {
  const database = temporary(t)
  const first = await start(t, undefined, database)
  assert.deepEqual(await first.downloads(), [])
  const version = '1.2.3'
  const bytes = installerFixture(mac)
  const path = first.installer(mac, version)
  const empty = await first.status()
  assert.equal((await fetch(path, { method: 'POST', body: new Uint8Array(bytes) })).status, 401)
  assert.equal((await fetch(path, { method: 'DELETE' })).status, 401)
  assert.equal((await fetch(path, { method: 'POST', headers: admin })).status, 412)
  assert.equal((await first.post(empty.revision, bytes, first.installer('linux-x64', version))).status, 404)
  assert.equal((await first.put(empty.revision, mac, '1.2.65536')).status, 400)
  assert.equal((await first.put(empty.revision, mac, version, installerFixture(win))).status, 422)
  assert.equal((await first.put(empty.revision, mac, version, Buffer.alloc(0))).status, 422)
  assert.deepEqual(first.files(), [])
  const race = await Promise.all([first.put(empty.revision, mac, version), first.put(empty.revision, mac, version)])
  assert.deepEqual(race.map(r => r.status).sort(), [201, 412])
  const current = await first.status()
  assert.equal(current.installers[0].source, 'upload')
  assert.equal(current.floor, null)
  assert.equal('workbench' in current, false)
  assert.equal((await first.get('/v1/updates/desktop/' + mac + '/latest')).status, 204)
  const [item] = await first.downloads()
  assert.deepEqual(item, {
    name: installerName(version, mac), target: mac, version, size: bytes.length, url: current.installers[0].url,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  })
  assert.match(item.url, new RegExp('^/v1/downloads/' + mac + '/[0-9a-f]{64}$'))
  assert.equal((await first.get(item.url.replace(mac, win))).status, 404)
  assert.equal((await first.get('/v1/downloads/' + mac + '/..%2Frelay.sqlite')).status, 404)
  assert.equal(first.files().length, 1)
  const file = join(database + '.desktop', first.files()[0])
  await first.stop()
  utimesSync(file, 1, 1)
  const next = await start(t, undefined, database)
  assert.deepEqual(await next.status(), current)
  const body = await next.get(item.url)
  assert.equal(body.headers.get('content-disposition'), 'attachment; filename="' + item.name + '"')
  assert.deepEqual(Buffer.from(await body.arrayBuffer()), bytes)
  const damaged = Buffer.from(bytes)
  damaged[0] ^= 1
  writeFileSync(file, damaged)
  assert.deepEqual(await next.downloads(), [])
  assert.equal((await next.get(item.url)).status, 404)
  assert.equal((await next.put(current.revision, mac, version, damaged)).status, 409)
  assert.equal((await next.put(current.revision, mac, version)).status, 201)
  assert.deepEqual(await next.downloads(), [item])
  assert.equal((await next.withdraw(empty.revision, mac, version)).status, 412)
  assert.equal((await next.withdraw((await next.status()).revision, mac, version)).status, 200)
  assert.deepEqual(await next.downloads(), [])
  assert.equal((await next.get(item.url)).status, 404)
  assert.deepEqual(next.files(), [])
  assert.deepEqual((await next.audit()).items.map(row => [row.action, row.platform]), [
    ['installer-withdraw', mac], ['installer-publish', mac], ['installer-publish', mac],
  ])
})

test('one GitHub version works in either upload order without duplicate files or silent changes', async t => {
  const relay = await start(t)
  const { bundle } = releaseFixture()
  const version = '1.2.3'
  assert.equal((await relay.put((await relay.status()).revision, mac, version)).status, 201)
  const [direct] = await relay.downloads()
  const withMac = await relay.status()
  assert.equal((await relay.post(withMac.revision, bundle({ version, notes: '不在前台显示' }))).status, 201)
  const state = await relay.status()
  assert.equal(relay.files().length, 2)
  assert.deepEqual(state.installers.map(item => item.source), ['update', 'update'])
  assert.equal((await relay.put(state.revision, win, version)).status, 201)
  assert.deepEqual(await relay.status(), state)
  assert.equal(relay.files().length, 2)
  const listed = await relay.downloads()
  assert.deepEqual(listed[0], direct)
  assert.equal(listed[1].name, installerName(version, win))
  assert.ok(!JSON.stringify(listed).includes('不在前台显示'))
  const alternate = installerFixture(win, 6000)
  assert.equal((await relay.put(state.revision, win, version, alternate)).status, 409)
  assert.equal((await relay.put(state.revision, win, '1.2.4', alternate)).status, 201)
  const fresh = await relay.status()
  assert.equal((await relay.get(listed[1].url)).status, 404)
  assert.equal((await relay.get(state.installers[1].url)).status, 200)
  const before = relay.files()
  const audit = await relay.audit()
  assert.equal((await relay.post(fresh.revision, bundle({ version: '1.2.4' }))).status, 409)
  assert.deepEqual(relay.files(), before)
  assert.deepEqual(await relay.audit(), audit)
  assert.deepEqual(await relay.status(), fresh)
  assert.equal((await relay.withdraw(fresh.revision, win, '1.2.4')).status, 200)
  assert.deepEqual(await relay.downloads(), [direct])
  const removed = await relay.status()
  assert.equal((await relay.put(removed.revision, win, version)).status, 409)
  assert.equal((await relay.post(removed.revision, bundle({ version: '1.2.4' }))).status, 409)
  assert.equal((await relay.post(removed.revision, bundle({ version: '1.2.5' }))).status, 201)
  assert.deepEqual((await relay.downloads()).map(item => item.version), ['1.2.5', '1.2.5'])
  assert.equal((await relay.get(direct.url)).status, 404)
  assert.equal(relay.files().length, 2)
})

test('same-file promotion preserves in-flight public downloads and still honors subsequent withdrawal', async t => {
  const relay = await start(t)
  const { desktop, joinBundle } = releaseFixture()
  const info = { version: '1.2.3', notes: '更新' }
  const bytes = installerFixture(mac, 12 * 1024 * 1024)
  const bundle = joinBundle(desktop(mac, info, bytes), desktop(win, info))
  const post = await relay.put((await relay.status()).revision, mac, info.version, bytes)
  assert.equal(post.status, 201)
  const state = await post.json() as BundleState
  const url = state.installers[0].url
  const [finish, cancel] = await Promise.all([relay.get(url), relay.get(url)])
  assert.equal(finish.status, 200)
  assert.equal(cancel.status, 200)
  const published = await relay.post(state.revision, bundle)
  assert.equal(published.status, 201)
  assert.equal(relay.files().length, 2)
  assert.equal((await relay.downloads())[0].url, url)
  const body = Buffer.from(await finish.arrayBuffer())
  assert.equal(body.length, bytes.length)
  assert.ok(body.equals(bytes))
  const active = await published.json() as BundleState
  const id = active.installers[0].url.split('/').at(-1)!
  const withdrawal = await fetch(relay.origin + '/v1/admin/desktop/' + mac + '/withdraw', {
    method: 'POST', headers: { ...admin, 'If-Match': '"' + id + '"', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  })
  assert.equal(withdrawal.status, 200)
  await assert.rejects(cancel.arrayBuffer())
  assert.equal((await relay.get(url)).status, 404)
})

test('a slow public listing ignores admin drafts and resolves concurrent installer changes', async t => {
  const relay = await start(t)
  const { desktop, bundle } = releaseFixture()
  const initial = await relay.post((await relay.status()).revision, bundle())
  assert.equal(initial.status, 201)
  const state = await initial.json() as BundleState
  const original = await relay.downloads()

  async function overlap(change: () => Promise<void>) {
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const verify = DesktopFiles.prototype.verify
    const gated = t.mock.method(DesktopFiles.prototype, 'verify',
      async function (this: DesktopFiles, ...args: Parameters<typeof verify>) {
        entered.resolve()
        await resume.promise
        return verify.apply(this, args)
      }, { times: 1 })
    const pending = relay.downloads()
    try {
      await Promise.race([entered.promise, pending.then(() => assert.fail('Expected a file check'))])
      await change()
    } finally {
      resume.resolve()
      gated.mock.restore()
    }
    return pending
  }

  const afterDraft = await overlap(async () => {
    const channel = relay.origin + '/v1/admin/desktop/' + mac
    const releases = await fetch(channel + '/releases', { headers: admin })
    const draft = await relay.post(releases.headers.get('etag')!.slice(1, -1),
      desktop(mac, { version: '1.0.0', notes: '仅草稿' }), channel + '/drafts')
    assert.equal(draft.status, 201)
  })
  assert.deepEqual(afterDraft, original)
  assert.equal((await relay.put(state.revision, mac, '0.3.0')).status, 412)

  const afterPublish = await overlap(async () => {
    const next = await relay.post((await relay.status()).revision, bundle({ version: '0.3.0' }))
    assert.equal(next.status, 201)
  })
  assert.deepEqual(afterPublish.map(item => item.version), ['0.3.0', '0.3.0'])
  const next = await relay.put((await relay.status()).revision, win, '0.4.0')
  assert.equal(next.status, 201)
  const afterWithdrawal = await overlap(async () => {
    assert.equal((await relay.withdraw((await next.json()).revision, win, '0.4.0')).status, 200)
  })
  assert.deepEqual(afterWithdrawal, [afterPublish[0]])
})

test('only fresh installs support HEAD and resuming one byte range of the current representation', async t => {
  const relay = await start(t)
  const idle = t.mock.method(ServerResponse.prototype, 'setTimeout')
  const bytes = installerFixture(mac, 4096)
  for (let i = 0; i < bytes.length - 512; i++) bytes[i] = i % 251
  const initial = await relay.put((await relay.status()).revision, mac, '1.2.3', bytes)
  assert.equal(initial.status, 201)
  const [download] = await relay.downloads()
  const url = relay.origin + download.url
  const head = await fetch(url, { method: 'HEAD', headers: { Range: 'bytes=7-' } })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('accept-ranges'), 'bytes')
  assert.equal(head.headers.get('content-length'), String(bytes.length))
  assert.equal(head.headers.get('content-range'), null)
  assert.equal(head.headers.get('content-disposition'), 'attachment; filename="' + download.name + '"')
  assert.equal((await head.arrayBuffer()).byteLength, 0)
  assert.equal(idle.mock.callCount(), 0)
  const etag = head.headers.get('etag')!
  assert.match(etag, /^"[a-f0-9]{64}"$/)
  const range = (value: string, validator?: string) => fetch(url, {
    headers: { Range: value, ...(validator && { 'If-Range': validator }) },
  })
  for (const [value, start, end] of [
    ['bytes=0-0', 0, 0], ['bytes=10-254', 10, 254], ['bytes=127-', 127, 4095],
    ['bytes=-530', 3566, 4095], ['bytes=3500-9999', 3500, 4095], ['bytes=-9999', 0, 4095],
  ] as const) {
    const response = await range(value, etag)
    assert.equal(response.status, 206)
    assert.equal(idle.mock.calls.at(-1)?.arguments[0], 10 * 60 * 1000)
    assert.equal(response.headers.get('etag'), etag)
    assert.equal(response.headers.get('content-range'), 'bytes ' + start + '-' + end + '/' + bytes.length)
    assert.equal(response.headers.get('content-length'), String(end - start + 1))
    assert.equal(response.headers.get('content-disposition'), head.headers.get('content-disposition'))
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end + 1))
  }
  for (const value of ['bytes=4096-', 'bytes=-0', 'bytes=999999999999999999999999-']) {
    const response = await range(value)
    assert.equal(response.status, 416)
    assert.equal(response.headers.get('content-range'), 'bytes */4096')
    assert.equal((await response.arrayBuffer()).byteLength, 0)
  }
  for (const [value, validator] of [
    ['bytes=17-', 'W/' + etag], ['bytes=17-', '"older"'], ['bytes=0-9,20-30'], ['items=22-'], ['bytes=7-6'],
  ]) {
    const response = await range(value, validator)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-range'), null)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
  }
  const before = await initial.json() as BundleState
  const next = await relay.post(before.revision, releaseFixture().bundle({ version: '1.2.4' }))
  assert.equal(next.status, 201)
  assert.equal((await range('bytes=17-', etag)).status, 404)
  const [active] = await relay.downloads()
  idle.mock.resetCalls()
  const restart = await fetch(relay.origin + active.url, { headers: { Range: 'bytes=17-', 'If-Range': etag } })
  assert.equal(restart.status, 200)
  assert.notEqual(restart.headers.get('etag'), etag)
  assert.deepEqual(Buffer.from(await restart.arrayBuffer()), installerFixture(mac))
  const state = await next.json() as BundleState
  assert.deepEqual(idle.mock.calls.map(call => call.arguments[0]), [10 * 60 * 1000])
  const update = await fetch(relay.origin + state.installers[0].url, { headers: { Range: 'bytes=17-' } })
  assert.equal(update.status, 200)
  assert.equal(idle.mock.callCount(), 1)
  assert.equal(update.headers.get('accept-ranges'), null)
  assert.deepEqual(Buffer.from(await update.arrayBuffer()), installerFixture(mac))
})

test('Android only admits this app’s release APK with a matching name and bounded code; no relay signing key', async t => {
  const relay = await start(t)
  const current = await relay.status()
  const path = relay.installer('android', '1.2.3')
  assert.equal((await fetch(path, { method: 'POST' })).status, 401)
  assert.equal((await fetch(path, { method: 'DELETE' })).status, 401)
  assert.equal((await fetch(path, { method: 'POST', headers: admin })).status, 412)
  assert.equal((await fetch(path, { method: 'POST', headers: { ...admin, 'If-Match': '"' + current.revision + '"' } })).status, 415)
  assert.equal(androidVersionCode('0.0.0'), 1)
  assert.equal(androidVersionCode('0.1.1'), 1002)
  assert.equal(androidVersionCode('2099.999.999'), 2_100_000_000)
  for (const invalid of ['01.2.3', '1.02.3', '1.2.03', '2100.0.0', '1.1000.0', '0.0.1000', '1.0', '1.0.0-debug']) {
    assert.equal(androidVersionCode(invalid), undefined)
    assert.equal((await relay.post(current.revision, apkFixture(), relay.installer('android', invalid))).status, 400)
  }
  const valid = apkFixture()
  const badCrc = apkFixture({ stored: true })
  badCrc[badCrc.indexOf('dex\n038') + 20] ^= 1
  const wrongLocal = Buffer.from(valid)
  wrongLocal[30] ^= 1
  const large = Buffer.from(valid)
  large.writeUInt32LE(0xffffffff, large.length - 10)
  for (const invalid of [
    Buffer.from('PK\x03\x04'), installerFixture(win), valid.subarray(0, -1), badCrc, wrongLocal, large,
    apkFixture({ packageName: 'com.sparkharness.android.debug' }), apkFixture({ debug: true }),
    apkFixture({ version: '1.2.4', code: 1_002_004 }), apkFixture({ code: 0 }), apkFixture({ code: 2_100_000_001 }),
    apkFixture({ omitDex: true }),
    apkFixture({ duplicate: 'AndroidManifest.xml' }), apkFixture({ duplicate: 'classes.dex' }),
    apkFixture({ manifest: Buffer.from('<manifest package="com.sparkharness.android"/>') }),
    apkFixture({ manifest: Buffer.alloc(256 * 1024 + 1) }),
  ]) {
    const response = await relay.post(current.revision, invalid, path)
    assert.equal(response.status, 422)
    assert.equal((await response.json()).code, 'release_invalid')
  }
  assert.equal((await relay.put(current.revision, win, '1.2.3', valid)).status, 422)
  assert.equal((await relay.post(current.revision, valid)).status, 422)
  assert.equal((await relay.get('/v1/updates/desktop/android/latest')).status, 404)
  assert.equal((await fetch(relay.origin + '/v1/admin/desktop/android/releases', { headers: admin })).status, 404)
  assert.deepEqual(await relay.status(), current)
  assert.deepEqual(relay.files(), [])
  assert.equal((await relay.audit()).total, 0)
})

test('Android enforces actual versionCode across old releases, repairs, restarts and withdrawals', async t => {
  const database = temporary(t)
  const startRelay = () => start(t, undefined, database)
  let relay = await startRelay()
  const publish = async (version: string, code?: number) => relay.post((await relay.status()).revision,
    apkFixture({ version, code }), relay.installer('android', version))
  assert.equal((await publish('0.1.2')).status, 201)
  await relay.stop()
  const db = new DatabaseSync(database)
  db.exec("UPDATE desktop_control SET floor = NULL WHERE target = 'android'")
  db.close()

  relay = await startRelay()
  const [legacy] = await relay.downloads()
  assert.equal(legacy.version, '0.1.2')
  const duplicate = await publish('0.1.3', 1003)
  assert.equal(duplicate.status, 409)
  assert.match((await duplicate.json()).message, /1003.*versionCode/)
  assert.equal((await publish('0.1.3', 1200)).status, 201)
  assert.equal((await relay.get(legacy.url)).status, 404)
  await relay.stop()

  relay = await startRelay()
  const [current] = await relay.downloads()
  assert.equal(current.version, '0.1.3')
  assert.equal((await publish('0.1.3', 1300)).status, 409)
  assert.equal((await publish('0.1.4')).status, 409)
  assert.equal((await publish('0.1.4', 1200)).status, 409)
  assert.deepEqual(await relay.downloads(), [current])
  assert.equal(relay.files().length, 1)
  writeFileSync(join(database + '.desktop', relay.files()[0]), 'damaged')
  assert.deepEqual(await relay.downloads(), [])
  assert.equal((await publish('0.1.3', 1200)).status, 201)
  assert.deepEqual(await relay.downloads(), [current])
  assert.equal((await relay.withdraw((await relay.status()).revision, 'android', current.version)).status, 200)
  await relay.stop()

  relay = await startRelay()
  assert.equal((await publish('0.1.3', 1201)).status, 409)
  assert.equal((await publish('0.1.4', 1199)).status, 409)
  assert.equal((await publish('0.1.4', 1200)).status, 409)
  assert.deepEqual(await relay.downloads(), [])
  assert.equal((await publish('0.1.4', 1201)).status, 201)
  assert.equal((await publish('0.1.5', 2_100_000_000)).status, 201)
})

test('Android survives relay upgrades and desktop publications, resumes anonymously and withdraws independently', async t => {
  const database = temporary(t)
  const before = await start(t, undefined, database)
  const { bundle } = releaseFixture()
  const initial = await before.post((await before.status()).revision, bundle())
  const desktop = await initial.json() as BundleState
  await before.stop()
  // Simulate the existing installer_uploads foreign key and desktop-only registry.
  const db = new DatabaseSync(database)
  db.exec("DELETE FROM desktop_control WHERE target = 'android'")
  db.close()

  const first = await start(t, undefined, database)
  assert.deepEqual(await first.status(), desktop)
  const path = first.installer('android', '1.2.3')
  const bytes = apkFixture()
  const publish = () => first.post(desktop.revision, bytes, path)
  const race = await Promise.all([publish(), publish()])
  assert.deepEqual(race.map(res => res.status).sort(), [201, 412])
  const state = await first.status()
  assert.equal(state.floor, desktop.floor)
  assert.equal('workbench' in state, false)
  assert.deepEqual(state.installers.slice(0, 2), desktop.installers)
  const apk = (await first.downloads())[2]
  assert.match(apk.url, /^\/v1\/downloads\/android\/[0-9a-f]{64}$/)
  assert.deepEqual(apk, {
    url: state.installers[2].url, target: 'android', name: 'Spark-Harness-1.2.3-android.apk', version: '1.2.3',
    size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  })
  assert.equal((await first.post(state.revision, apkFixture({ stored: true }), path)).status, 409)
  assert.equal((await first.post(state.revision, bytes, path)).status, 201)
  const next = await first.post(state.revision, bundle({ version: '0.3.0' }))
  assert.equal(next.status, 201)
  const published = await next.json() as BundleState
  assert.equal(published.floor, '0.3.0')
  assert.deepEqual(published.installers[2], state.installers[2])
  assert.equal(first.files().length, 3)
  await first.stop()

  const relay = await start(t, undefined, database)
  const downloads = await relay.downloads()
  assert.deepEqual(downloads[2], apk)
  const url = relay.origin + apk.url
  const head = await fetch(url, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-disposition'), 'attachment; filename="' + apk.name + '"')
  assert.equal(head.headers.get('content-type'), 'application/vnd.android.package-archive')
  assert.equal(head.headers.get('content-length'), String(bytes.length))
  assert.equal(head.headers.get('accept-ranges'), 'bytes')
  const etag = head.headers.get('etag')!
  assert.equal(etag, '"' + apk.url.split('/').at(-1) + '"')
  const range = await fetch(url, { headers: { Range: 'bytes=17-', 'If-Range': etag } })
  assert.equal(range.status, 206)
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(17))
  const full = await fetch(url, { headers: { Range: 'bytes=17-', 'If-Range': '"old"' } })
  assert.equal(full.status, 200)
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes)
  assert.equal((await relay.get(apk.url.replace('android', mac))).status, 404)
  const newPath = relay.installer('android', '1.2.4')
  const larger = apkFixture({ version: '1.2.4', stored: true, dexSize: 12 * 1024 * 1024 })
  const update = await relay.post(published.revision, larger, newPath)
  assert.equal(update.status, 201)
  const active = await update.json() as BundleState
  assert.equal((await relay.get(apk.url)).status, 404)
  assert.equal((await relay.post(active.revision, bytes, relay.installer('android', '1.2.3'))).status, 409)
  assert.equal((await relay.withdraw(state.revision, 'android', '1.2.4')).status, 412)
  const link = active.installers[2].url
  const reads = await Promise.all(Array.from({ length: 4 }, () => relay.get(link)))
  assert.ok(reads.every(read => read.status === 200))
  assert.equal((await relay.get(link)).status, 429)
  const withdrawal = await relay.withdraw(active.revision, 'android', '1.2.4')
  assert.equal(withdrawal.status, 200)
  await Promise.all(reads.map(read => assert.rejects(read.arrayBuffer())))
  const stopped = await withdrawal.json() as BundleState
  assert.equal((await relay.get(link)).status, 404)
  assert.equal((await relay.post(stopped.revision, bytes, newPath)).status, 409)
  assert.deepEqual(await relay.downloads(), downloads.slice(0, 2))
  assert.deepEqual(stopped.installers, published.installers.slice(0, 2))
  assert.equal(relay.files().length, 2)
  assert.deepEqual((await relay.audit()).items.filter(item => item.platform === 'android').map(item => [item.action, item.version]), [
    ['installer-withdraw', '1.2.4'], ['installer-publish', '1.2.4'], ['installer-publish', '1.2.3'],
  ])
})
