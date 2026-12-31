import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { desktopReleaseId, type DesktopTarget, installerName, verifyDesktopManifest } from '../src/shared/desktop-release.ts'
import type { UpdateState } from '../src/shared/studio.ts'
import { claimHome } from '../src/studio/home.ts'
import { updateRoutes } from '../src/studio/routes.ts'
import { reserveUpdate } from '../src/updates/apply.ts'
import { createUpdates } from '../src/updates/client.ts'
import { desktopActions, stagePaths, type DesktopActions, type Stage } from '../src/updates/desktop.ts'
import { takeFailure } from '../src/updates/feedback.ts'
import { guardLocation, installation } from '../src/updates/installers.ts'
import { installerFixture, releaseFixture } from './release-fixture.ts'

const line = (bytes: Buffer) => bytes.subarray(0, bytes.indexOf(10))
const base = { mode: 'production', version: '0.1.1' } as const
function temporary(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spark update ')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

async function client(t: TestContext, target: DesktopTarget = 'darwin-arm64') {
  const home = temporary(t)
  const signer = releaseFixture()
  const body = installerFixture(target, 512 * 1024)
  const header = line(signer.desktop(target, {}, body))
  const manifest = verifyDesktopManifest(JSON.parse(header.toString()), signer.publicKey, target)
  const id = desktopReleaseId(manifest)
  const calls: string[] = []
  const channel = 'desktop/' + target + '/'
  const serverState = {
    desktop: header as Buffer | number,
    download: (response: ServerResponse) => { response.end(body) },
  }
  const server = createServer((req, res) => {
    assert.equal(req.method, 'GET')
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    assert.match(req.headers['accept-encoding']!, /identity/)
    const path = req.url!.slice('/team/v1/updates/'.length)
    calls.push(path)
    assert.equal(req.url, '/team/v1/updates/' + path)
    if (path === channel + 'latest') {
      return typeof serverState.desktop === 'number' ? res.writeHead(serverState.desktop).end() : res.end(serverState.desktop)
    }
    assert.equal(path, channel + 'packages/' + id)
    serverState.download(res)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
  })
  const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/team/'
  const launch = { ...base, publicKey: signer.publicKey }
  const jobs: Stage[] = []
  const actions: string[] = []
  const bridge: DesktopActions = {
    target,
    async authorize() { actions.push('authorize') },
    async confirm(action, signed) {
      assert.deepEqual(signed, manifest)
      actions.push(action)
      return true
    },
    apply(stage) { jobs.push(stage) },
  }
  const states: UpdateState[] = []
  const updates = createUpdates(home, endpoint, launch, () => { states.push(updates.state()) }, bridge)
  t.after(() => updates.close())
  const download = async () => {
    const available = await updates.check()
    assert.equal(available.available?.id, id)
    return updates.install(id)
  }
  const pending = async () => {
    assert.equal((await download()).status, 'installing')
    await t.waitFor(() => assert.equal(updates.state().status, 'pending'))
    const name = readdirSync(home).find(file => file.startsWith('.spark-desktop-'))!
    const directory = join(home, name)
    return join(directory, installerName(manifest.version, target))
  }
  return { updates, id, launch, endpoint, body, header, serverState, signer, home, jobs, actions, calls, bridge, states, download, pending }
}

test('only a packaged desktop checks its own signed platform channel against one installed version', async t => {
  assert.equal(desktopActions(base.version, async () => {}), undefined)
  const { updates, id, serverState, signer, header, calls, body } = await client(t)
  const full = (version: string) => line(signer.desktop('darwin-arm64', { version }))
  const first = await updates.check()
  assert.equal(first.version, base.version)
  assert.deepEqual(first.available, { id, version: '0.2.0', notes: '整应用更新', size: body.length })
  assert.doesNotMatch(JSON.stringify(first), /signature|publicKey|sha256|spark-desktop|desktopVersion|previous|workbench/)
  assert.deepEqual(calls, ['desktop/darwin-arm64/latest'])
  serverState.desktop = full('0.1.2')
  assert.equal((await updates.check()).available?.version, '0.1.2')
  for (const no of [full('0.0.9'), full(base.version), 404, 204]) {
    serverState.desktop = no
    assert.equal((await updates.check()).status, 'current')
    await assert.rejects(updates.install(id), { code: 'update_changed' })
  }
  for (const wrong of [line(signer.pack({ version: '7.1.2' })), line(signer.legacyBundle()), line(signer.bundle()),
    line(signer.desktop('win32-x64')), line(releaseFixture().desktop('darwin-arm64')),
    Buffer.from(JSON.stringify({ ...JSON.parse(header.toString()), url: 'https://other.invalid/' })), Buffer.alloc(16385)]) {
    serverState.desktop = wrong
    assert.equal((await updates.check()).status, 'error')
    await assert.rejects(updates.install(id), { code: 'update_changed' })
  }
  assert.ok(calls.every(path => path === 'desktop/darwin-arm64/latest'))
})

test('without a supported installation and valid key, checking cannot contact any release channel', async t => {
  const { endpoint, home, launch, bridge, calls, actions, id } = await client(t)
  for (const [config, target] of [
    [launch, undefined], [{ ...launch, mode: 'development' }, bridge], [base, bridge], [{ ...base, publicKey: 'bad' }, bridge],
  ] as const) {
    const updates = createUpdates(home, endpoint, config, () => {}, target)
    assert.equal(updates.enabled, false)
    assert.equal(updates.state().status, 'disabled')
    if ('publicKey' in config && config.publicKey === 'bad') assert.match(updates.state().startup!, /公钥/)
    await assert.rejects(updates.check(), { code: 'update_disabled' })
    await assert.rejects(updates.install(id), { code: 'update_disabled' })
    updates.close()
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(actions, [])
  assert.deepEqual(readdirSync(home), [])
})

test('desktop confirmation downloads only a verified stream; restart requires a second choice and an active login', async t => {
  const { updates, bridge, id, calls, states, jobs, home, body, actions, pending } = await client(t, 'win32-x64')
  const routes = updateRoutes(updates)
  await updates.check()
  assert.equal('rollbackUpdate' in routes, false)
  assert.throws(() => routes.installUpdate({ id: 'builtin', confirmed: true }))
  assert.equal(updates.state().available?.id, id)
  assert.equal('rollback' in updates, false)
  await assert.rejects(updates.install('0'.repeat(64)), { code: 'update_changed' })
  for (const method of [routes.installUpdate, routes.restartUpdate]) {
    for (const bad of [{ id }, { id, confirmed: false }, { id, confirmed: true, command: 'install' }]) {
      assert.throws(() => method(bad))
    }
  }
  await assert.rejects(updates.restart(id), { code: 'update_changed' })
  const confirm = bridge.confirm
  bridge.confirm = async () => false
  assert.equal((await updates.install(id)).status, 'available')
  assert.deepEqual(calls, ['desktop/win32-x64/latest'])
  bridge.confirm = confirm
  const path = await pending()
  assert.deepEqual(readFileSync(path), body)
  assert.equal(existsSync(join(home, 'updates.sqlite')), false)
  assert.ok(states.some(({ progress }) => progress === body.length))
  assert.deepEqual(actions, ['download', 'authorize'])
  assert.equal(jobs.length, 0)
  assert.deepEqual(updates.state().pending, { id, version: '0.2.0' })
  assert.deepEqual(states.slice(-3).map(state => state.status), ['installing', 'installing', 'pending'])
  assert.throws(() => updates.cancel('0'.repeat(64)), { code: 'update_changed' })
  await assert.rejects(updates.check(), { code: 'update_busy' })
  await assert.rejects(updates.restart('0'.repeat(64)), { code: 'update_changed' })
  bridge.confirm = async () => false
  assert.equal((await updates.restart(id)).status, 'pending')
  assert.equal(jobs.length, 0)
  bridge.confirm = confirm
  assert.equal((await routes.restartUpdate({ id, confirmed: true })).status, 'restarting')
  assert.deepEqual(actions, ['download', 'authorize', 'restart', 'authorize'])
  assert.equal(jobs.length, 1)
  assert.deepEqual(calls, ['latest', 'latest', 'latest', 'packages/' + id, 'latest', 'latest']
    .map(path => 'desktop/win32-x64/' + path))
  assert.equal(stagePaths(home, jobs[0]).path, path)
  await assert.rejects(updates.restart(id), { code: 'update_changed' })
  updates.close()
  assert.ok(existsSync(path)) // only the trusted runner now owns this file
})

test('cancel, login loss and ordinary close cannot leave an executable pending approval', async t => {
  const { updates, bridge, id, serverState, body, home, jobs, download, pending } = await client(t)
  const complete = serverState.download
  for (const logout of [false, true]) {
    const sent = Promise.withResolvers<void>()
    const ended = Promise.withResolvers<void>()
    serverState.download = res => {
      res.once('close', ended.resolve)
      res.writeHead(200, { 'content-length': body.length })
      res.write(body.subarray(0, 4096))
      sent.resolve()
    }
    await download()
    await sent.promise
    if (logout) updates.deactivate()
    else updates.cancel(id)
    await ended.promise
    await t.waitFor(() => assert.deepEqual(readdirSync(home), []))
    assert.equal(updates.state().status, 'available')
  }
  serverState.download = complete
  const first = await pending()
  assert.equal(updates.cancel(id).status, 'available')
  assert.ok(!existsSync(first))
  await pending()
  const confirm = bridge.confirm
  const answer = Promise.withResolvers<boolean>()
  bridge.confirm = () => answer.promise
  const requested = updates.restart(id)
  updates.deactivate()
  answer.resolve(true)
  await requested
  assert.deepEqual(readdirSync(home), [])
  await assert.rejects(updates.restart(id), { code: 'update_changed' })
  bridge.confirm = confirm
  await pending()
  updates.close()
  assert.deepEqual(readdirSync(home), [])
  assert.equal(jobs.length, 0)
})

test('bad transfers and withdrawals never commit, and a failed check can be retried', async t => {
  const { updates, serverState, home, header, jobs, body, signer, download, pending, id } = await client(t)
  const normal = serverState.download
  const bad = Buffer.from(body)
  bad[1234] ^= 1
  for (const reply of [
    (res: ServerResponse) => res.end(bad),
    (res: ServerResponse) => res.end(body.subarray(0, -1)),
    (res: ServerResponse) => res.writeHead(302, { location: '/unexpected' }).end(),
    (res: ServerResponse) => res.writeHead(200, { 'content-length': body.length + 1 }).end(),
    (res: ServerResponse) => { res.writeHead(200); res.end(body) },
    (res: ServerResponse) => { serverState.desktop = 204; res.end(body) },
    (res: ServerResponse) => { serverState.desktop = line(signer.desktop('darwin-arm64', { notes: '替换' })); res.end(body) },
  ]) {
    serverState.desktop = header
    serverState.download = reply
    await download()
    await t.waitFor(() => assert.equal(updates.state().status, 'error'))
    assert.deepEqual(readdirSync(home), [])
  }
  serverState.download = normal
  serverState.desktop = header
  writeFileSync(await pending(), bad)
  await assert.rejects(updates.restart(id), { code: 'update_invalid' })
  assert.deepEqual(readdirSync(home), [])
  await pending()
  serverState.desktop = 404
  await assert.rejects(updates.restart(id), { code: 'update_changed' })
  assert.deepEqual(readdirSync(home), [])
  assert.equal(jobs.length, 0)
})

test('withdrawal before download prevents any transfer, and a stale standalone selection never gates restart', async t => {
  const { updates, serverState, header, signer, calls, jobs, home, id, pending } = await client(t)
  const stale = join(home, 'updates.sqlite')
  const oldBytes = Buffer.from('unreadable legacy selection')
  writeFileSync(stale, oldBytes)
  for (const replacement of [204, line(signer.desktop('darwin-arm64', { notes: '更改过的说明' }))]) {
    serverState.desktop = header
    await updates.check()
    serverState.desktop = replacement
    const transfer = updates.install(id)
    await assert.rejects(updates.install(id), { code: 'update_busy' })
    await transfer
    await t.waitFor(() => assert.equal(updates.state().status, 'error'))
    assert.match(updates.state().message!, /变化或撤回/)
    assert.ok(calls.every(path => path === 'desktop/darwin-arm64/latest'))
    assert.deepEqual(readdirSync(home), ['updates.sqlite'])
  }
  serverState.desktop = header
  const path = await pending()
  await updates.restart(id)
  assert.equal(jobs.length, 1)
  assert.equal(stagePaths(home, jobs[0]).path, path)
  assert.deepEqual(readFileSync(stale), oldBytes)
})

test('after handoff a live owner prevents installation, only this stage is removed and failure is visible once', async t => {
  const home = temporary(t)
  const signer = releaseFixture()
  const target = 'darwin-arm64'
  const manifest = verifyDesktopManifest(JSON.parse(line(signer.desktop(target)).toString()), signer.publicKey, target)
  const stage = { nonce: randomUUID(), manifest }
  const { directory, path } = stagePaths(home, stage)
  const other = stagePaths(home, { ...stage, nonce: randomUUID() })
  for (const file of [other, { directory, path }]) {
    mkdirSync(file.directory)
    writeFileSync(file.path, installerFixture(target))
  }
  const owner = claimHome(home)
  t.after(() => owner.close())
  t.mock.method(process, 'kill', () => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }) })
  await assert.rejects(reserveUpdate(1, home, stage), /已有工作台/)
  assert.equal(owner.isOpen, true)
  assert.equal(existsSync(directory), false)
  assert.equal(existsSync(other.path), true)
  assert.match(takeFailure(home, base.version)!, /0\.2\.0.*0\.1\.1.*锁定/)
  assert.equal(takeFailure(home, base.version), undefined)
})

test('installation paths are fixed, link-aware and independent from the profile and workspace', async t => {
  const dir = temporary(t)
  const app = join(dir, 'Spark Harness.app')
  const runtime = join(app, 'Contents', 'Resources', 'runtime')
  mkdirSync(runtime, { recursive: true })
  const user = join(dir, 'user files')
  mkdirSync(user)
  assert.equal(installation(runtime, 'darwin-arm64').app, app)
  assert.throws(() => installation(join(dir, 'Other.app', 'Contents', 'Resources', 'runtime'), 'darwin-arm64'))
  const windows = join(dir, 'SparkHarness', 'resources', 'runtime')
  assert.throws(() => installation(windows, 'win32-x64', user))
  assert.equal(installation(windows, 'win32-x64', dir).executable, join(dir, 'SparkHarness', 'Spark Harness.exe'))
  await guardLocation(app, [user])
  await assert.rejects(guardLocation(app, [runtime]))
  const alias = join(user, 'link')
  symlinkSync(runtime, alias, 'junction')
  await assert.rejects(guardLocation(app, [alias]))
  await assert.rejects(guardLocation(alias, [user]))
  const profile = join(app, 'alias')
  symlinkSync(user, profile, 'junction')
  await assert.rejects(guardLocation(app, [profile]))
})

test('native confirmations are scoped to one release; apply cannot precede consent or use a path', async () => {
  const { updates } = createRequire(import.meta.url)('../scripts/workbench/desktop/upgrade.cjs')
  const child = Object.assign(new EventEmitter(), { connected: true, send: () => {} })
  let closed = 0
  const actions: string[] = []
  const pending = updates(child, {
    signal: new AbortController().signal,
    close: () => closed++,
    async confirmUpdate({ action }: { action: string }) { actions.push(action); return true },
  })
  const id = '1'.repeat(64)
  const fire = async (sparkUpdate: string, other = {}) => {
    child.emit('message', { sparkUpdate, id, nonce: randomUUID(), ...other })
    await setImmediate()
  }
  await fire('menu', { primary: '下载旧工作台' })
  assert.deepEqual(actions, [])
  await fire('restart')
  await fire('apply')
  assert.equal(pending(), undefined)
  await fire('download')
  await fire('restart', { id: '2'.repeat(64) })
  await fire('apply')
  assert.equal(pending(), undefined)
  await fire('restart')
  await fire('apply', { nonce: '../untrusted' })
  assert.equal(closed, 0)
  await fire('apply')
  await fire('apply')
  assert.equal(closed, 1)
  assert.equal(pending().id, id)
  assert.deepEqual(actions, ['download', 'restart'])
})
