import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import { createRelay } from '../src/relay/index.ts'
import { MAX_BUNDLE_BYTES } from '../src/shared/release-bundle.ts'
import { UPLOAD_PART_BYTES as partSize } from '../src/shared/upload.ts'
import { apkFixture } from './apk-fixture.ts'
import { installerFixture, releaseFixture } from './release-fixture.ts'
import { adminAuthorization, adminPassword } from './team-account.ts'

const admin = { Authorization: adminAuthorization(adminPassword) }
const binary = { ...admin, 'Content-Type': 'application/octet-stream' }
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

function plan(path: string, bytes: Buffer) {
  const hashes = []
  for (let i = 0; i < bytes.length; i += partSize) hashes.push(digest(bytes.subarray(i, i + partSize)))
  return { path, size: bytes.length, hashes }
}

async function start(t: TestContext) {
  const relay = createRelay({ database: ':memory:', adminPassword })
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  t.after(() => relay[Symbol.asyncDispose]())
  const origin = 'http://127.0.0.1:' + (relay.address() as AddressInfo).port
  const root = origin + '/v1/admin/'
  const read = (path: string) => fetch(root + path, { headers: admin })
  const begin = (input: ReturnType<typeof plan>, revision: string, extra = {}) =>
    fetch(root + 'uploads', {
      method: 'POST', body: JSON.stringify(input),
      headers: { ...admin, 'If-Match': '"' + revision + '"', 'Content-Type': 'application/json', ...extra },
    })
  const put = (id: string, offset: number, body: Buffer) =>
    fetch(root + 'uploads/' + id + '/' + offset, { method: 'PUT', headers: binary, body: new Uint8Array(body) })
  const publish = (id: string, path: string, revision: string, extra = {}, method = 'POST') =>
    fetch(root + path, {
      method, headers: { ...admin, 'If-Match': '"' + revision + '"', 'X-Spark-Upload-Id': id, ...extra },
    })
  const { revision } = await (await read('bundle')).json()
  return { origin, root, revision, begin, put, publish, read }
}

test('admin uploads: verify each chunk, resume by content and return only the exact committed receipt', async t => {
  const { root, read, begin, put, publish, origin, revision } = await start(t)
  const { joinBundle, desktop } = releaseFixture()
  const mac = installerFixture('darwin-arm64', partSize + 341)
  const bytes = joinBundle(desktop('darwin-arm64', {}, mac), desktop('win32-x64'))
  const input = plan('bundle', bytes)
  assert.equal((await fetch(root + 'uploads', { method: 'POST' })).status, 401)
  assert.equal((await begin(input, 'other')).status, 412)
  const { id } = await (await begin(input, revision)).json()
  assert.match(id, /^[a-f0-9-]{36}$/)
  const resource = 'uploads/' + id
  assert.equal((await fetch(root + resource)).status, 401)
  assert.equal((await fetch(root + resource + '/0', { method: 'PUT' })).status, 401)
  assert.equal((await fetch(root + resource, { method: 'DELETE' })).status, 401)
  const first = bytes.subarray(0, partSize)
  const tail = bytes.subarray(partSize)
  assert.equal((await put(id, partSize, tail)).status, 409)
  assert.equal((await put(id, 0, first.subarray(1))).status, 422)
  assert.equal((await put(id, 0, Buffer.alloc(partSize))).status, 422)
  assert.equal((await (await read(resource)).json()).offset, 0)
  assert.equal((await put(id, 0, first)).status, 200)
  const resumed = await (await begin(input, revision)).json()
  assert.deepEqual(resumed, { id, state: 'uploading', offset: partSize })
  assert.deepEqual(await (await put(id, 0, first)).json(), resumed)
  assert.equal((await publish(id, 'bundle', revision)).status, 409)
  assert.deepEqual(await (await fetch(origin + '/v1/downloads')).json(), { installers: [] })
  const changed = { ...input, hashes: [input.hashes[0], digest(Buffer.alloc(tail.length))] }
  const other = await (await begin(changed, revision)).json()
  assert.notEqual(other.id, id)
  assert.equal(other.offset, 0)
  assert.equal((await put(id, partSize, tail)).status, 200)
  assert.equal((await publish(id, 'installers/win32-x64/0.2.0', revision)).status, 409)
  assert.equal((await publish(id, 'bundle', 'wrong')).status, 409)
  const responses = await Promise.all([publish(id, 'bundle', revision), publish(id, 'bundle', revision)])
  const result = await (await read('bundle')).json()
  for (const response of responses) {
    assert.equal(response.status, 201)
    assert.deepEqual(await response.json(), result)
  }
  assert.deepEqual(await (await read(resource)).json(), { id, state: 'done', offset: bytes.length, result })
  assert.equal((await read('uploads/' + other.id)).status, 200)
  assert.equal((await (await read('uploads/' + other.id)).json()).state, 'uploading')
  assert.deepEqual(Buffer.from(await (await fetch(origin + result.installers[0].url)).arrayBuffer()), mac)
  assert.deepEqual(await (await publish(id, 'bundle', revision)).json(), result)
  assert.equal((await publish(id, 'installers/win32-x64/0.2.0', revision)).status, 409)
  assert.equal((await publish(id, 'bundle', result.revision)).status, 409)
  assert.equal((await (await read('audit')).json()).items.length, 2)
})

test('admin uploads: raw APK and draft replacement obey the same metadata, format and revision rules', async t => {
  const { read, begin, put, publish, revision } = await start(t)
  const { desktop, bundle } = releaseFixture()
  const apk = apkFixture()
  const direct = 'installers/android/1.2.3'
  const bad = await (await begin(plan(direct, Buffer.from('broken')), revision)).json()
  assert.equal((await put(bad.id, 0, Buffer.from('broken'))).status, 200)
  assert.equal((await publish(bad.id, direct, revision)).status, 422)
  assert.equal((await read('uploads/' + bad.id)).status, 404)
  const pending = bundle()
  const planned = await (await begin(plan('bundle', pending), revision)).json()
  assert.equal((await put(planned.id, 0, pending)).status, 200)
  const { id } = await (await begin(plan(direct, apk), revision)).json()
  assert.equal((await put(id, 0, apk)).status, 200)
  const released = await publish(id, direct, revision)
  assert.equal(released.status, 201)
  assert.deepEqual((await (await read('uploads/' + id)).json()).result, await released.json())
  assert.equal((await publish(planned.id, 'bundle', revision)).status, 412)
  assert.equal((await (await read('bundle')).json()).floor, null)
  const draft = 'desktop/win32-x64/drafts'
  const fields = { title: '预发布', remark: '仅测试' }
  const extra = { 'X-Spark-Release-Metadata': encodeURIComponent(JSON.stringify(fields)) }
  const bytes = desktop('win32-x64')
  const a = await (await begin(plan(draft, bytes), 'none', extra)).json()
  assert.equal((await put(a.id, 0, bytes)).status, 200)
  assert.equal((await publish(a.id, draft, 'none')).status, 409)
  const detail = await (await publish(a.id, draft, 'none', extra)).json()
  assert.equal(detail.item.title, fields.title)
  assert.equal((await publish(a.id, draft, 'none')).status, 409)
  assert.deepEqual(await (await publish(a.id, draft, 'none', extra)).json(), detail)
  const replacement = desktop('win32-x64', { version: '1.2.4' })
  const path = draft + '/' + detail.item.id
  const b = await (await begin(plan(path, replacement), detail.revision, extra)).json()
  assert.equal((await put(b.id, 0, replacement)).status, 200)
  const saved = await publish(b.id, path, detail.revision, extra, 'PUT')
  assert.equal(saved.status, 200)
  assert.equal((await saved.json()).item.version, '1.2.4')
  assert.equal((await (await read('uploads/' + b.id)).json()).result.item.remark, fields.remark)
})

test('admin uploads: capacity, explicit cancellation and independent part/request budgets', async t => {
  const { root, begin, put, publish, read, revision } = await start(t)
  const large = { path: 'bundle', size: MAX_BUNDLE_BYTES, hashes: Array(Math.ceil(MAX_BUNDLE_BYTES / partSize)).fill('a'.repeat(64)) }
  assert.equal((await begin({ ...large, size: MAX_BUNDLE_BYTES + 1 }, revision)).status, 400)
  assert.equal((await begin({ ...large, path: 'installers/win32-x64/0.1.0' }, revision)).status, 413)
  assert.equal((await begin({ ...large, path: 'accounts' }, revision)).status, 400)
  assert.equal((await begin({ ...large, hashes: [] }, revision)).status, 400)
  const full = await (await begin(large, revision)).json()
  assert.ok(full.id)
  const other = await (await begin({ ...large, size: large.size - 1 }, revision)).json()
  assert.notEqual(other.id, full.id)
  const bytes = releaseFixture().bundle()
  assert.equal((await begin(plan('bundle', bytes), revision)).status, 429)
  const cancel = (id: string) => fetch(root + 'uploads/' + id, { method: 'DELETE', headers: admin })
  assert.equal((await cancel(full.id)).status, 200)
  assert.equal((await read('uploads/' + full.id)).status, 404)
  const { id } = await (await begin(plan('bundle', bytes), revision)).json()
  for (let i = 0; i < 64; i++) assert.equal((await put(id, 0, bytes)).status, 200)
  assert.equal((await cancel(id)).status, 200)
  assert.equal((await publish(id, 'bundle', revision)).status, 404)
  const retry = await (await begin(plan('bundle', bytes), revision)).json()
  assert.equal(retry.offset, 0)
  assert.equal((await put(retry.id, 0, bytes)).status, 200)
  assert.equal((await publish(retry.id, 'bundle', revision)).status, 201)
})
