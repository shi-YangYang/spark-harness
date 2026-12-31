import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { get, type Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Duplex } from 'node:stream'
import { test } from 'node:test'
import { createRelay } from '../src/relay/index.ts'
import { startDesktopStudio, startDevelopmentStudio } from '../src/studio/entry.ts'
import { releaseFixture } from './release-fixture.ts'
import { adminAuthorization, adminPassword, createAccount } from './team-account.ts'

const { serveRenderer } = createRequire(import.meta.url)('../scripts/workbench/desktop/renderer.cjs')
const credentials = { handle: 'member', password: 'fixture-password' }

function upgrade(origin: string, cookie: string) {
  return new Promise<{ status: number; socket?: Duplex }>((resolve, reject) => {
    const headers = {
      origin, cookie, connection: 'Upgrade', upgrade: 'websocket',
      'sec-websocket-version': '13', 'sec-websocket-key': randomBytes(16).toString('base64'),
    }
    const req = get(origin + '/api/remote.mux', { headers })
    req.on('response', reply => { reply.resume(); resolve({ status: reply.statusCode! }) })
    req.on('upgrade', (reply, socket) => resolve({ status: reply.statusCode!, socket }))
    req.on('error', reject)
  })
}

async function desktop(home: string, relay: string, publicKey: string, workspace?: string, launch = startDesktopStudio) {
  const views: string[] = []
  const options = {
    home, relay, port: 0,
    onView(view: string) { views.push(view) },
    env: { HOME: home, SPARK_WORKSPACE: workspace, SPARK_UPDATE_PUBLIC_KEY: publicKey, NODE_ENV: 'development' },
  }
  const app = await launch(options)
  const target = new URL(app.url).origin
  assert.equal((await fetch(target + '/spark/events')).status, 403)
  const exchange = await fetch(app.url, { redirect: 'manual' })
  assert.equal(exchange.status, 303)
  assert.equal(exchange.headers.get('location'), './')
  const local = exchange.headers.get('set-cookie')!.split(';')[0]
  assert.equal((await fetch(app.url, { redirect: 'manual' })).status, 403)
  // Exercise the same private proxy used by Electron for the restricted port.
  const renderer = await serveRenderer(target, local)
  const origin: string = renderer.origin
  const page = (cookie = local) => fetch(origin, { headers: { cookie } })
  const post = (name: string, input = {}, cookie = local, extra = {}) => fetch(origin + '/spark/' + name, {
    method: 'POST', body: JSON.stringify(input),
    headers: { origin, cookie, 'content-type': 'application/json', 'x-spark-client': '1', ...extra },
  })
  const state = async () => (await (await post('state')).json()).access
  async function enter(resume = false) {
    const result = await (resume ? post('resume') : post('login', credentials))
    assert.equal(result.status, 200)
    assert.deepEqual(await result.json(), { ok: true })
    const grant = result.headers.get('set-cookie')!
    assert.match(grant, /^spark-session-\d+=[\w-]+; HttpOnly; SameSite=Strict; Path=\/$/)
    return local + '; ' + grant.split(';')[0]
  }
  const close = async () => { renderer.close(); await app.close() }
  return { origin, local, page, post, state, enter, close, views }
}

test('the source workspace keeps local access separate from optional team sign-in', { timeout: 60_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'spark-development-'))
  const server = createRelay({ database: ':memory:', adminPassword }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const relay = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const app = await desktop(home, relay, '', undefined, startDevelopmentStudio)
  t.after(async () => {
    await app.close()
    await server[Symbol.asyncDispose]()
    rmSync(home, { recursive: true, force: true })
  })
  const state = async () => (await app.post('state')).json()
  assert.doesNotMatch(await (await app.page()).text(), /entry\/(login|monitor)\.js/)
  assert.equal((await state()).team.user, null)
  assert.deepEqual(app.views, ['workspace'])
  assert.equal((await app.post('modelApi')).status, 200)
  assert.equal((await app.post('friend', { action: 'request', handle: 'amy' })).status, 401)
  assert.equal((await app.post('login', credentials)).status, 401)
  await createAccount(relay, { ...credentials, displayName: '开发成员' })
  assert.equal((await app.post('login', credentials)).status, 200)
  assert.equal((await state()).team.user.handle, credentials.handle)
  assert.equal((await app.post('logout')).status, 200)
  assert.equal((await state()).team.user, null)
  assert.equal((await app.post('modelApi')).status, 200)
  assert.deepEqual(app.views, ['workspace'])
})

test('desktop login gates native HTTP, WS and event streams across logout, restart, outage and revocation',
  { timeout: 90_000 }, async t => {
    const home = mkdtempSync(join(tmpdir(), 'spark-access-'))
    const database = join(home, 'relay.sqlite')
    const { publicKey } = releaseFixture()
    let checks = 0
    async function start(port = 0) {
      const relay = createRelay({ database, adminPassword, updatePublicKey: publicKey })
      relay.on('request', req => {
        if (!req.url?.startsWith('/v1/updates/')) return
        checks++
        assert.equal(req.headers.authorization, undefined)
        assert.equal(req.headers.cookie, undefined)
      })
      relay.listen(port, '127.0.0.1')
      await once(relay, 'listening')
      return relay
    }
    let server: Server = await start()
    const port = (server.address() as AddressInfo).port
    const relay = 'http://127.0.0.1:' + port
    const member = await createAccount(relay, { ...credentials, displayName: '测试成员' })
    const saved = () => {
      const db = new DatabaseSync(join(home, 'studio.sqlite'), { readOnly: true })
      try { return db.prepare('SELECT token FROM local_team').get()?.token }
      finally { db.close() }
    }
    let app = await desktop(home, relay, publicKey)
    t.after(async () => {
      await app.close()
      if (server.listening) await server[Symbol.asyncDispose]()
      rmSync(home, { recursive: true, force: true })
    })
    await assert.rejects(startDesktopStudio({ home, relay, port: 0 }), /已有工作台/)
    assert.match(await (await app.page()).text(), /entry\/login.js/)
    assert.deepEqual(await app.state(), { status: 'signin' })
    assert.equal((await app.post('login', credentials, app.local, { origin: relay })).status, 403)
    assert.equal((await app.post('login', credentials, app.local, { 'x-spark-client': '' })).status, 403)
    for (const path of ['modelApi', 'usage', 'history', 'inspectRuntime', 'installUpdate', 'register']) {
      assert.equal((await app.post(path)).status, 401)
    }
    for (const path of ['/spark/events', '/api/remote.mux', '/assets/index.js']) {
      assert.equal((await fetch(app.origin + path, { headers: { cookie: app.local } })).status, 401)
    }
    assert.equal((await upgrade(app.origin, app.local)).status, 403)
    assert.equal((await app.post('login', { ...credentials, password: 'wrong-password' })).status, 401)
    assert.equal(existsSync(join(home, 'native')), false)
    assert.equal(existsSync(join(home, 'workspace')), false)
    assert.equal(checks, 0)
    const first = await app.enter()
    assert.deepEqual(app.views, ['signin'])
    assert.equal((await app.post('modelApi')).status, 401)
    assert.equal((await app.post('modelApi', {}, first)).status, 200)
    assert.equal((await app.post('rollbackUpdate', { id: 'builtin', confirmed: true }, first)).status, 404)
    const html = await app.page(first)
    assert.equal(html.headers.get('set-cookie'), null)
    assert.match(await html.text(), /entry\/monitor.js/)
    const state = await (await app.post('state', {}, first)).json()
    assert.equal(state.team.user.handle, credentials.handle)
    assert.deepEqual(app.views, ['signin', 'workspace'])
    assert.deepEqual(state.updates, {
      mode: 'development', status: 'disabled', version: createRequire(import.meta.url)('../package.json').version,
    })
    assert.equal((await app.post('checkUpdate', {}, first)).status, 409)
    assert.ok(!JSON.stringify(state).includes(String(saved())))
    assert.equal(checks, 0)
    const connected = await upgrade(app.origin, first)
    assert.equal(connected.status, 101)
    const disconnected = once(connected.socket!, 'close')
    connected.socket!.resume()
    const watch = await fetch(app.origin + '/entry/live', { headers: { cookie: first } })
    assert.equal((await app.post('logout', {}, first)).status, 200)
    assert.deepEqual(app.views, ['signin', 'workspace', 'signin'])
    assert.match(await watch.text(), /data: locked/)
    await disconnected
    assert.equal(saved(), undefined)
    assert.equal((await app.post('modelApi', {}, first)).status, 401)
    assert.equal((await upgrade(app.origin, first)).status, 403)
    const again = await app.enter()
    assert.ok(first !== again)
    assert.equal((await app.post('modelApi', {}, first)).status, 401)
    assert.equal((await app.post('modelApi', {}, again)).status, 200)
    const persisted = saved()
    assert.ok(persisted)
    await app.close()
    app = await desktop(home, relay, publicKey, join(home, 'missing-workspace'))
    assert.equal((await app.state()).status, 'resume')
    assert.equal((await app.post('resume')).status, 503)
    assert.equal((await app.state()).status, 'failed')
    assert.deepEqual(app.views, ['resume', 'failed'])
    assert.ok(persisted === saved())
    await app.close()
    await server[Symbol.asyncDispose]()
    app = await desktop(home, relay, publicKey)
    assert.equal((await app.state()).status, 'resume')
    assert.equal((await app.post('resume')).status, 503)
    assert.equal((await app.state()).status, 'offline')
    assert.deepEqual(app.views, ['resume', 'offline'])
    assert.equal((await app.post('modelApi')).status, 401)
    assert.ok(persisted === saved())
    server = await start(port)
    const resumed = await app.enter(true)
    assert.equal((await app.post('state', {}, resumed)).status, 200)
    assert.deepEqual(app.views, ['resume', 'offline', 'workspace'])
    assert.ok(persisted === saved())
    assert.equal((await app.post('modelApi', {}, resumed)).status, 200)
    await app.close()
    await server[Symbol.asyncDispose]()
    app = await desktop(home, relay, publicKey)
    const signOut = await app.post('logout')
    assert.equal(signOut.status, 503)
    assert.equal((await signOut.json()).code, 'local_logout')
    assert.match((await app.state()).message, /本机已退出/)
    assert.equal(saved(), undefined)
    const methods = async () => (await app.post('loginMethods')).json()
    assert.deepEqual(await methods(), { password: true, dingtalk: false, unavailable: true })
    server = await start(port)
    assert.deepEqual(await methods(), { password: true, dingtalk: false })
    assert.equal((await app.state()).status, 'signin')
    assert.equal(saved(), undefined)
    const active = await app.enter()
    assert.equal((await app.post('state', {}, active)).status, 200)
    const monitor = await fetch(app.origin + '/entry/live', { headers: { cookie: active }, signal: AbortSignal.timeout(8000) })
    const disabled = await fetch(relay + '/v1/admin/accounts/member', {
      method: 'PATCH', body: JSON.stringify({ enabled: false }),
      headers: { 'content-type': 'application/json', authorization: adminAuthorization(adminPassword), 'if-match': '"' + member.revision + '"' },
    })
    assert.equal(disabled.status, 200)
    assert.match(await monitor.text(), /data: locked/)
    assert.equal((await app.state()).status, 'expired')
    assert.deepEqual(app.views.slice(-2), ['workspace', 'expired'])
    assert.equal(saved(), undefined)
    assert.equal((await app.post('modelApi', {}, active)).status, 401)
    assert.equal(checks, 0)
  })
