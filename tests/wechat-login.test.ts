import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { profile } from '../src/studio/profile.ts'
import { studioSettings } from '../src/studio/settings.ts'
import { createWechatLogin, type WechatRuntime } from '../src/studio/wechat/login.ts'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const posix = { skip: process.platform === 'win32' && 'fixture uses a POSIX shebang' }

// Only a local CLI contract fixture. No network, WeChat profile, real token or message.
const fixture = String.raw`#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const args = process.argv.slice(2)
const value = key => args[args.indexOf(key) + 1]
const here = process.cwd()
const event = name => fs.appendFileSync(path.join(__dirname, '../../events'), name + '\n')
const exists = fs.existsSync
const mark = name => fs.writeFileSync(name, '')
const result = (data, code = 0) => { console.log(JSON.stringify(data)); process.exit(code) }
const token = value('--token-file')
assert.equal(token, path.join(here, 'token'))
assert.equal(fs.statSync(token).mode & 0o777, 0o600)
assert.equal(fs.statSync(here).mode & 0o777, 0o700)
assert.equal(process.env.PATH, undefined)
for (const key of ['HOME', 'TMPDIR', 'TMP', 'TEMP', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'USERPROFILE']) {
  assert.equal(process.env[key], here)
}
if (args[0] === 'serve') {
  assert.ok(args.includes('--exit-with-parent'))
  assert.match(value('--listen'), /^127\.0\.0\.1:\d+$/)
  assert.deepEqual(fs.readdirSync(value('--data-dir')), [])
  fs.writeFileSync('ready', 'http://' + value('--listen'))
  event('serve')
  setInterval(() => { if (exists('crash')) process.exit(3) }, 20)
  return
}
assert.equal(args[0], '--json')
assert.equal(value('--server'), fs.readFileSync('ready', 'utf8'))
const action = args.slice(args.includes('--account') ? 7 : 5).slice(0, 2).join(' ')
if (action === 'accounts list') result({ items: [] })
if (action === 'accounts create') {
  assert.equal(value('--alias'), 'spark')
  mark('created')
  result({ alias: 'spark' })
}
assert.ok(exists('created'))
assert.equal(value('--account'), 'spark')
if (action === 'auth login') {
  assert.equal(value('--strategy'), 'qr')
  assert.equal(value('--qr-refresh'), 'manual')
  assert.ok(args.includes('--force-qr'))
  fs.writeFileSync(value('--qr-output'), Buffer.from('${png}', 'base64'))
  let scanned = false
  setInterval(() => {
    if (exists('scan') && !scanned) {
      scanned = true
      console.error(JSON.stringify({ event: 'login.progress', state: 'awaiting_approval', message: 'PRIVATE' }))
    }
    if (exists('approve')) result({ state: 'succeeded', receiptPath: 'PRIVATE' })
    if (exists('expire')) result({ state: 'expired' }, 9)
    if (exists('fail')) result({ state: 'failed', error: 'PRIVATE' }, 9)
  }, 20)
} else if (action === 'auth status') {
  mark('checked')
  result({ authenticated: !exists('invalid'), connection: exists('online') ? 'online' : 'disconnected',
    ownUsername: exists('anonymous') ? undefined : exists('switched') ? 'PRIVATE-other' : 'PRIVATE' })
} else if (action === 'auth logout') {
  assert.equal(value('--wait'), '8')
  event('logout')
  result({ state: 'succeeded' })
} else if (action === 'chats list') {
  mark('reading')
  if (exists('broken')) result({ error: 'PRIVATE' }, 7)
  setInterval(() => { if (!exists('blocked')) result({ items: ['test'] }) }, 20)
} else if (action === 'messages send') {
  assert.ok(args.includes('--text=example'))
  console.log(JSON.stringify({ state: 'accepted', serverId: 'fixture' }))
  console.log('Submission receipt: /PRIVATE/receipt.json')
} else process.exit(2)
`

async function until(ready: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 8000
  while (!await ready()) {
    assert.ok(Date.now() < deadline, 'fixture did not reach the expected state')
    await delay(25)
  }
}

function files() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'spark-wechat-test-')))
  const launchDirectory = join(root, '.launch-test')
  const plugin = join(root, 'dist', 'wechat')
  mkdirSync(launchDirectory)
  mkdirSync(plugin, { recursive: true })
  return { root, launchDirectory, plugin }
}

function harness(t: TestContext) {
  const runtime = files()
  writeFileSync(join(runtime.plugin, 'wx'), fixture, { mode: 0o700 })
  const owner = new AbortController()
  const account = { relay: 'https://relay.invalid', handle: 'owner' }
  const login = createWechatLogin(runtime, () => ({ ...account, signal: owner.signal }))!
  t.after(async () => {
    await login.close()
    rmSync(runtime.root, { recursive: true, force: true })
  })
  const contents = () => readdirSync(runtime.launchDirectory)
  const events = () => readFileSync(join(runtime.root, 'events'), 'utf8').trim().split('\n')
  async function start() {
    const first = login.start()
    assert.equal(first.status, 'starting')
    assert.throws(() => login.start())
    await until(async () => (await login.status()).status === 'waiting')
    const state = await login.status()
    assert.equal(state.status, 'waiting')
    assert.equal(state.attempt, first.attempt)
    assert.equal(state.qrPng, png)
    assert.ok(state.expiresAt > Date.now())
    assert.equal(login.session(), undefined)
    const home = join(runtime.launchDirectory, contents()[0])
    const mark = (file: string) => writeFileSync(join(home, file), '')
    const connect = async () => {
      mark('online')
      mark('approve')
      await until(() => !!login.session())
      const session = login.session()!
      assert.deepEqual(await login.status(), { status: 'connected', revision: session.revision })
      assert.equal(session.directory, join(home, 'files'))
      return session
    }
    return { attempt: state.attempt, home, mark, connect }
  }
  return { login, owner, account, contents, events, start }
}

test('wechat: a temporary signed workbench cannot supply wx; a missing or linked program is unavailable', t => {
  const fileset = files()
  t.after(() => rmSync(fileset.root, { force: true, recursive: true }))
  const { root, launchDirectory, plugin } = fileset
  const settings = studioSettings(root, { SPARK_MODEL: 'local', SPARK_BASE_URL: 'https://models.example/v1' })
  const rows = profile(root, 'http://127.0.0.1:6667', settings, 'http://127.0.0.1:1234/v1', undefined, undefined,
    { studio: join(root, 'update', 'studio'), updates: { mode: 'production', current: { id: 'test', version: '1' } } },
    false, undefined, launchDirectory)
  const entry = rows.find(row => 'insert' in row && row.insert)
  assert.ok(entry && 'insert' in entry && entry.insert)
  const host = entry.insert.find(row => row.id === 'spark-harness')?.config as { wechat: WechatRuntime }
  assert.deepEqual(host.wechat, { root: fileURLToPath(new URL('../', import.meta.url)), launchDirectory })
  assert.ok(entry.insert.some(row => row.id === 'spark-program-files' && 'launchDirectory' in row.config &&
    row.config.launchDirectory === launchDirectory))
  const owner = () => ({ signal: new AbortController().signal, relay: 'https://relay.invalid' })
  assert.equal(createWechatLogin(fileset, owner), undefined)
  if (process.platform !== 'win32') {
    symlinkSync(process.execPath, join(plugin, 'wx'))
    assert.equal(createWechatLogin(fileset, owner), undefined)
  }
})

test('wechat: only an online login grants a session; logout revokes it and removes private data', posix, async t => {
  const { login, start, events, contents } = harness(t)
  assert.deepEqual(await login.status(), { status: 'signed-out' })
  assert.deepEqual(contents(), [])
  const { home, mark, connect } = await start()
  assert.equal(existsSync(join(home, 'qr.png')), false)
  mark('scan')
  await until(async () => (await login.status()).status === 'scanned')
  mark('approve')
  await until(() => existsSync(join(home, 'checked')))
  assert.equal(login.session(), undefined)
  const session = await connect()
  assert.deepEqual(await session.run(['chats', 'list']), { items: ['test'] })
  const send = ['messages', 'send', 'filehelper', '--text=example']
  await assert.rejects(session.run(send, undefined, () => { throw new Error('revoked') }), /revoked/)
  assert.deepEqual(await session.run(send), { state: 'accepted', serverId: 'fixture' })
  await assert.rejects(session.run(['auth', 'status']), /微信操作未完成/)
  await assert.rejects(session.run(['chats', 'list', '--server=elsewhere']), /微信操作未完成/)
  mark('broken')
  await assert.rejects(session.run(['chats', 'list']), { message: '微信操作未完成。' })
  login.logout(randomUUID())
  assert.equal(session.signal.aborted, false)
  assert.deepEqual(login.logout(session.revision), { status: 'signed-out' })
  assert.equal(session.signal.aborted, true)
  await assert.rejects(session.run(['chats', 'list']))
  await login.close()
  assert.deepEqual(contents(), [])
  assert.deepEqual(events(), ['serve', 'logout'])
  assert.throws(() => login.start())
})

test('wechat: cancellation, expiration and failure never reuse a code, directory or active attempt', posix, async t => {
  const { login, start, owner, contents } = harness(t)
  const first = await start()
  first.mark('approve')
  assert.deepEqual(login.cancel(first.attempt), { status: 'signed-out' })
  const next = await start()
  assert.notEqual(first.attempt, next.attempt)
  assert.notEqual(first.home, next.home)
  assert.equal(existsSync(first.home), false)
  login.cancel(first.attempt)
  assert.equal((await login.status()).status, 'waiting')
  next.mark('expire')
  await until(async () => (await login.status()).status === 'expired')
  const failed = await start()
  failed.mark('fail')
  await until(async () => (await login.status()).status === 'failed')
  assert.deepEqual(await login.status(), { status: 'failed' })
  const anonymous = await start()
  anonymous.mark('anonymous')
  anonymous.mark('online')
  anonymous.mark('approve')
  await until(async () => (await login.status()).status === 'failed')
  assert.equal(login.session(), undefined)
  const last = await start()
  const session = await last.connect()
  last.mark('blocked')
  const read = assert.rejects(session.run(['chats', 'list']))
  await until(() => existsSync(join(last.home, 'reading')))
  owner.abort()
  assert.equal(session.signal.aborted, true)
  assert.equal(login.session(), undefined)
  await read
  await login.close()
  assert.deepEqual(contents(), [])
})

test('wechat: stable storage per Spark and WeChat account, fresh authority on every login', posix, async t => {
  const { login, start, account, contents } = harness(t)
  const first = await start()
  const session = await first.connect()
  assert.match(session.storageKey, /^[a-f0-9]{64}$/)
  first.mark('blocked')
  const read = assert.rejects(session.run(['chats', 'list']))
  await until(() => existsSync(join(first.home, 'reading')))
  first.mark('switched')
  rmSync(join(first.home, 'blocked'))
  await read
  assert.equal(session.signal.aborted, true)
  const second = await start()
  const active = await second.connect()
  assert.notEqual(active.revision, session.revision)
  assert.equal(active.storageKey, session.storageKey)
  login.logout(session.revision)
  assert.equal(active.signal.aborted, false)
  second.mark('invalid')
  assert.deepEqual(await login.status(), { status: 'failed' })
  assert.equal(active.signal.aborted, true)
  const third = await start()
  third.mark('switched')
  const crashed = await third.connect()
  assert.notEqual(crashed.storageKey, session.storageKey)
  third.mark('crash')
  await until(() => crashed.signal.aborted)
  account.handle = 'another'
  const fourth = await start()
  const closing = await fourth.connect()
  assert.notEqual(closing.storageKey, session.storageKey)
  await login.close()
  assert.equal(closing.signal.aborted, true)
  assert.deepEqual(contents(), [])
})
