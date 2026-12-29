import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { MAX_MANIFEST_BYTES, verifyRelease } from '../src/shared/release.ts'
import { startStudio } from '../src/studio/index.ts'
import { createUpdates } from '../src/updates/client.ts'
import { launchWorkbench, type LaunchUpdates, type Workbench } from '../src/updates/launcher.ts'
import { runtimeFingerprint } from '../src/updates/runtime.ts'
import { builtin, installed, select } from '../src/updates/store.ts'
import { kernelFixture } from './kernel-fixture.ts'
import { releaseFixture } from './release-fixture.ts'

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

const base = { id: builtin, version: '0.1.0' }
const line = (bytes: Buffer) => bytes.subarray(0, bytes.indexOf(10))

test('source studio checks once before team login, never waits for the relay, and only admits local owners', { timeout: 90_000 }, async t => {
  const home = temporary(t)
  const { publicKey, pack } = releaseFixture()
  const bytes = pack({ runtime: runtimeFingerprint(process.cwd()) })
  const { id } = verifyRelease(bytes, publicKey)
  const first = Promise.withResolvers<ServerResponse>()
  const { url, requests } = await relay(t, (_, res) => { first.resolve(res) })
  const app = await startStudio({ home, relay: url, port: 0, env: {
    SPARK_UPDATE_PUBLIC_KEY: publicKey, SPARK_ADMIN_PASSWORD: 'private-test-admin', SPARK_MODEL: 'local-only',
  } })
  t.after(() => app.close())
  const origin = new URL(app.url).origin
  const login = await fetch(app.url, { redirect: 'manual' })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const post = (name: string, data = {}, headers = {}) => fetch(origin + '/spark/' + name, {
    method: 'POST', body: JSON.stringify(data),
    headers: { origin, cookie, 'content-type': 'application/json', 'x-spark-client': '1', ...headers },
  })
  const state = async () => (await (await post('state')).json()).updates
  const waiting = await first.promise
  assert.equal((await state()).status, 'checking')
  waiting.end(line(bytes))
  await t.waitFor(async () => assert.equal((await state()).available?.id, id))
  const view = await state()
  assert.equal(view.mode, 'development')
  assert.doesNotMatch(JSON.stringify(view), /publicKey|private-test-admin|signature/)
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
  assert.deepEqual(requests, ['latest'])
  assert.equal(installed(home), undefined)
})

test('unconfigured, older, incompatible, forged, oversized, redirected and stalled checks never fetch a package', async t => {
  const home = temporary(t)
  const { publicKey, pack } = releaseFixture()
  const source = { publicKey, runtime: '0'.repeat(64) }
  const responses = [
    (res: ServerResponse) => res.writeHead(204).end(),
    (res: ServerResponse) => res.end(line(pack({ version: '0.0.1' }))),
    (res: ServerResponse) => res.end(line(pack({ runtime: 'a'.repeat(64) }))),
    (res: ServerResponse) => res.end(line(releaseFixture().pack())),
    (res: ServerResponse) => { res.write(' '); res.end(Buffer.alloc(MAX_MANIFEST_BYTES)) },
    (res: ServerResponse) => res.writeHead(302, { location: '/third-party' }).end(),
    (_res: ServerResponse) => { /* deliberately do not reply */ },
  ]
  const { url, requests } = await relay(t, (_, res) => responses.shift()!(res))
  const launch = { current: base, mode: 'production' } as const
  const disabled = createUpdates(home, url, launch, () => {})
  await assert.rejects(disabled.check(), { code: 'update_disabled' })
  assert.equal(disabled.state().status, 'disabled')
  assert.deepEqual(requests, [])
  for (const unsafe of ['http://remote.invalid', 'https://user:pass@relay.invalid', 'https://relay.invalid?secret']) {
    assert.throws(() => createUpdates(home, unsafe, { ...launch, source }, () => {}), { code: 'invalid_relay' })
  }
  const updates = createUpdates(home, url, { ...launch, source }, () => {})
  for (const status of ['current', 'current', 'error', 'error', 'error', 'error', 'error']) {
    assert.equal((await updates.check()).status, status)
    await assert.rejects(updates.install('a'.repeat(64)), { code: 'update_changed' })
  }
  assert.match(updates.state().message!, /超时/)
  assert.deepEqual(requests, Array(7).fill('latest'))
  assert.equal(installed(home), undefined)
})

test('a legacy launch success is not an update; recovery survives only the startup check', async t => {
  const home = temporary(t)
  const { publicKey } = releaseFixture()
  const { url } = await relay(t, (_, res) => res.writeHead(204).end())
  for (const startup of ['已更新至 0.1.0。', '更新版本无法启动，已恢复到 0.1.0。']) {
    const updates = createUpdates(home, url, {
      mode: 'production', current: base, startup, source: { publicKey, runtime: '0'.repeat(64) },
    }, () => {})
    const state = await updates.check()
    assert.equal(state.status, 'current')
    assert.equal(state.available, undefined)
    assert.equal(state.startup, startup.startsWith('已更新') ? undefined : startup)
    assert.equal((await updates.check()).startup, undefined)
    updates.close()
  }
})

test('confirmation pins the signed identity through rechecks and download; cancel is local and bound to that identity', async t => {
  const home = temporary(t)
  const { publicKey, pack } = releaseFixture()
  const bytes = pack()
  const { id } = verifyRelease(bytes, publicKey)
  let latest: Buffer | undefined = line(bytes)
  let body = bytes
  let withdraw = false
  const { url, requests } = await relay(t, (path, res) => {
    if (path === 'latest') return latest ? res.end(latest) : res.writeHead(204).end()
    assert.equal(path, 'packages/' + id)
    if (withdraw) latest = undefined
    res.end(body)
  })
  const launch: LaunchUpdates = { mode: 'production', current: base, source: { publicKey, runtime: '0'.repeat(64) } }
  const phases: string[] = []
  const updates = createUpdates(home, url, launch, () => phases.push(updates.state().status))
  const result = await updates.check()
  assert.deepEqual(result.available, { id, version: '0.2.0', size: bytes.length, notes: '工作台更新' })
  await assert.rejects(updates.install('0'.repeat(64)), { code: 'update_changed' })
  assert.deepEqual(requests, ['latest'])
  for (const change of [undefined, line(pack({ notes: '更改过的说明' }))]) {
    latest = change
    await assert.rejects(updates.install(id), { code: 'update_changed' })
    assert.ok(requests.every(path => path === 'latest'))
    latest = line(bytes)
    await updates.check()
  }
  body = Buffer.from(bytes)
  body[body.length - 1] ^= 1
  await assert.rejects(updates.install(id), { code: 'update_invalid' })
  body = bytes
  withdraw = true
  await updates.check()
  await assert.rejects(updates.install(id), { code: 'update_changed' })
  assert.equal(installed(home), undefined)
  latest = line(bytes)
  withdraw = false
  await updates.check()
  const installation = updates.install(id)
  await assert.rejects(updates.install(id), { code: 'update_busy' })
  await assert.rejects(updates.check(), { code: 'update_busy' })
  assert.deepEqual((await installation).pending, { id, version: '0.2.0' })
  assert.deepEqual(phases.slice(-3), ['available', 'installing', 'pending'])
  assert.equal(installed(home)!.current, builtin)
  assert.deepEqual(installed(home)!.packages.get(id), bytes)
  assert.throws(() => updates.cancel(builtin), { code: 'update_changed' })
  assert.equal(updates.cancel(id).status, 'available')
  assert.equal(installed(home)!.packages.size, 0)
})

test('only verified forward selections can activate; a failed candidate preserves the active workbench', async t => {
  const home = temporary(t)
  const root = join(home, 'installed app')
  const kernel = join(root, 'dist/kernel')
  mkdirSync(kernel, { recursive: true })
  mkdirSync(join(root, 'node_modules'))
  writeFileSync(join(kernel, 'kernel.json'), JSON.stringify(kernelFixture().kernel))
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ packages: kernelFixture().packages }))
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'spark-harness', type: 'module', version: base.version, exports: { './client': './dist/web/client.js' },
    dsh: { client: {} }, scripts: { start: 'never copied' },
  }))
  const { publicKey, pack } = releaseFixture()
  const runtime = runtimeFingerprint(root)
  const stage = (version: string, current: string, corrupt = false, notes?: string) => {
    const bytes = pack({ version, runtime, ...(notes && { notes }) })
    const { id } = verifyRelease(bytes, publicKey)
    if (corrupt) bytes[bytes.length - 1] ^= 1
    select(home, { current, pending: id }, bytes)
    return id
  }
  const attempts: string[] = []
  const launch = (reject?: string, privateCA = false) => launchWorkbench(home, publicKey, undefined, async (workbench: Workbench) => {
    const { id } = workbench.updates.current
    attempts.push(id)
    if (reject === id) throw new Error('bad host')
    const end = Promise.withResolvers<void>()
    return { ...workbench, stopped: end.promise, close: async () => end.resolve(), before: installed(home)!.current }
  }, { root, mode: 'production', privateCA })
  const first = stage('0.2.0', builtin)
  const active = await launch()
  assert.equal(active.before, builtin)
  assert.equal(installed(home)!.current, first)
  assert.equal('previous' in active.updates, false)
  const directory = resolve(active.studio!, '../../..')
  assert.equal(dirname(directory), home)
  assert.equal(realpathSync(join(directory, 'dist/kernel')), kernel)
  assert.equal(realpathSync(join(directory, 'node_modules')), join(root, 'node_modules'))
  assert.equal(readFileSync(join(active.studio!, 'host.js'), 'utf8'), 'export {}')
  const metadata = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
  assert.equal(metadata.version, '0.2.0')
  assert.equal(metadata.scripts, undefined)
  await active.close()
  assert.equal(existsSync(directory), false)
  assert.ok(existsSync(kernel))

  const bad = stage('0.3.0', first)
  const restored = await launch(bad)
  assert.deepEqual(attempts.slice(-2), [bad, first])
  assert.match(restored.updates.startup!, /已恢复/)
  assert.equal(installed(home)!.pending, null)
  await restored.close()
  const corrupt = stage('0.4.0', first, true)
  await (await launch()).close()
  assert.ok(!attempts.includes(corrupt))
  const second = stage('0.5.0', first)
  const updated = await launch()
  assert.equal(updated.updates.startup, undefined)
  assert.equal('previous' in updated.updates, false)
  const client = createUpdates(home, 'http://127.0.0.1:1', updated.updates, () => {})
  assert.equal((await client.check()).status, 'error')
  assert.equal('rollback' in client, false)
  assert.equal('previous' in client.state(), false)
  await assert.rejects(client.install(first), { code: 'update_changed' })
  assert.equal(installed(home)!.current, second)
  assert.equal(installed(home)!.pending, null)
  assert.equal(installed(home)!.packages.size, 1)
  await updated.close()

  // Import a real former-format queued switch, including the old signed
  // bytes, then exercise both a lower and equal version without that flag.
  for (const old of [first, builtin]) {
    const db = new DatabaseSync(join(home, 'updates.sqlite'))
    if (old !== builtin) db.prepare('INSERT INTO packages VALUES (?, ?)').run(old, pack({ version: '0.2.0', runtime }))
    db.prepare('UPDATE selection SET previous = ?, pending = ?').run(old, old)
    db.close()
    const next = await launch()
    assert.equal(next.updates.current.id, second)
    assert.equal(installed(home)!.cleanup, false)
    assert.equal(installed(home)!.pending, null)
    assert.equal(installed(home)!.packages.size, 1)
    await next.close()
  }
  for (const version of ['0.4.9', '0.5.0']) {
    const rejected = stage(version, second, false, '不同签名')
    await (await launch()).close()
    assert.ok(!attempts.includes(rejected))
    assert.equal(installed(home)!.current, second)
    assert.equal(installed(home)!.pending, null)
  }
  const incompatible = await launch(undefined, true)
  assert.match(incompatible.updates.startup!, /私有 CA/)
  assert.equal(incompatible.updates.retained?.id, second)
  assert.equal(installed(home)!.current, second)
  await incompatible.close()
  const fallback = await launch(second)
  assert.equal(fallback.updates.current.id, builtin)
  assert.equal(fallback.updates.retained?.version, '0.5.0')
  assert.equal(installed(home)!.packages.size, 1)
  await fallback.close()
})

test('signed desktop update runs from a private home directory with the read-only runtime dependencies', async t => {
  const temp = temporary(t)
  const home = join(temp, 'user data')
  const root = join(temp, 'read only runtime')
  const dependency = join(root, 'node_modules', 'installed-only')
  mkdirSync(dependency, { recursive: true })
  mkdirSync(join(root, 'dist'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'spark-harness', version: base.version, type: 'module', sparkRuntime: 'desktop-v1',
  }))
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ packages: kernelFixture().packages }))
  writeFileSync(join(root, 'kernel.json'), JSON.stringify(kernelFixture().kernel))
  writeFileSync(join(dependency, 'package.json'), '{"type":"module","exports":"./index.js"}')
  writeFileSync(join(dependency, 'index.js'), 'export default import.meta.url')
  const { publicKey, files, pack } = releaseFixture()
  files.set('dist/src/studio/host.js', Buffer.from('import url from "installed-only"; console.log(url)'))
  const bytes = pack({ runtime: runtimeFingerprint(root) })
  const { id } = verifyRelease(bytes, publicKey)
  select(home, { current: builtin, pending: id }, bytes)
  const end = Promise.withResolvers<void>()
  chmodSync(join(root, 'dist'), 0o555)
  chmodSync(root, 0o555)
  try {
    const active = await launchWorkbench(home, publicKey, undefined, async workbench => ({
      ...workbench, stopped: end.promise, close: async () => end.resolve(),
    }), { root, mode: 'production' })
    assert.equal(active.updates.current.id, id)
    const directory = resolve(active.studio!, '../../..')
    assert.equal(dirname(directory), home)
    assert.equal(realpathSync(join(directory, 'dist/kernel')), root)
    // Exercise ESM in a separate process, never in the trusted launcher.
    const result = spawnSync(process.execPath, [join(active.studio!, 'host.js')], {
      cwd: home, env: { HOME: home, USERPROFILE: home }, encoding: 'utf8', windowsHide: true,
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), pathToFileURL(join(dependency, 'index.js')).href)
    await active.close()
    assert.equal(existsSync(directory), false)
    assert.ok(existsSync(join(dependency, 'index.js')))
    assert.ok(existsSync(join(root, 'kernel.json')))
  } finally {
    end.resolve()
    chmodSync(root, 0o755)
    chmodSync(join(root, 'dist'), 0o755)
  }
})
