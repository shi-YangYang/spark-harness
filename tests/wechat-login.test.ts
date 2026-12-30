import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { profile } from '../src/studio/profile.ts'
import { wechatRoutes } from '../src/studio/routes.ts'
import { studioSettings } from '../src/studio/settings.ts'
import { claimWechat } from '../src/studio/wechat/lease.ts'
import { createWechatLogin, WechatReadExhausted, type WechatRuntime } from '../src/studio/wechat/login.ts'
import { logoutWechatOnHostExit, logoutWechatOnStartup, mentionPermissionDenied } from '../src/studio/wechat/native.ts'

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
  const data = value('--data-dir')
  const recovery = exists(path.join(data, 'interrupted'))
  if (recovery) {
    assert.notEqual(path.dirname(data), here)
    assert.equal(exists('files'), false)
    assert.equal(fs.readFileSync(path.join(data, 'interrupted'), 'utf8'), 'spark')
    mark('restored')
    mark('created')
  } else assert.deepEqual(fs.readdirSync(data), [])
  fs.writeFileSync('ready', 'http://' + value('--listen'))
  event(recovery ? 'recover' : 'serve')
  setInterval(() => { if (exists('crash')) process.exit(3) }, 20)
  return
}
assert.equal(args[0], '--json')
assert.equal(value('--server'), fs.readFileSync('ready', 'utf8'))
const action = args.slice(args.includes('--account') ? 7 : 5).slice(0, 2).join(' ')
if (action === 'accounts list') result({ items: exists('restored') ? [{ alias: 'spark' }] : [] })
if (action === 'accounts create') {
  assert.equal(value('--alias'), 'spark')
  mark('created')
  result({ alias: 'spark' })
}
assert.ok(exists('created'))
assert.equal(value('--account'), 'spark')
if (exists('failures')) {
  const failures = JSON.parse(fs.readFileSync('failures', 'utf8'))
  if (failures[action]) {
    const failure = failures[action].shift()
    fs.writeFileSync('failures', JSON.stringify(failures))
    event(action)
    if (failure === 'switch') mark('switched')
    if (failure === 'switch' || failure === 'silent') process.exit(7)
    if (failure === 'empty') process.exit(0)
    if (failure === 'malformed') { console.log('{PRIVATE'); process.exit(3) }
    if (failure === 'business') result({ error: 'PRIVATE' }, 3)
    if (failure && action === 'messages send') {
      console.error('Submission receipt: /PRIVATE/permission_denied')
      const retryable = failure === 'retryable'
      if (failure !== 'unstructured') console.error(JSON.stringify({
        error: { code: retryable ? 'forbidden' : failure, message: 'PRIVATE forbidden', retryable },
      }))
      process.exit(4)
    }
    if (failure) {
      console.error(JSON.stringify({ error: { message: 'PRIVATE', retryable: failure === 'unavailable' } }))
      process.exit(failure === 'denied' ? 4 : 3)
    }
  }
}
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
} else if (action === 'contacts find') {
  result({ items: ['match'] })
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
  const launchDirectory = mkdtempSync(join(root, '.launch-'))
  const plugin = join(root, 'dist', 'wechat')
  mkdirSync(plugin, { recursive: true })
  return { root, launchDirectory, plugin }
}

function harness(t: TestContext) {
  const runtime = files()
  writeFileSync(join(runtime.plugin, 'wx'), fixture, { mode: 0o700 })
  const owner = new AbortController()
  const account = { relay: 'https://relay.invalid', handle: 'owner' }
  const changes: boolean[] = []
  const login = createWechatLogin(runtime, () => ({ ...account, signal: owner.signal }),
    () => { changes.push(login.connected) })!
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
    const failures = (plan: Record<string, string[]>) => writeFileSync(join(home, 'failures'), JSON.stringify(plan))
    return { attempt: state.attempt, home, mark, connect, failures }
  }
  return { runtime, login, owner, account, contents, events, changes, start }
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

test('wechat: startup logs out only the interrupted private store once before a fresh scan', posix, async t => {
  const { runtime: { root, launchDirectory }, login, events, start } = harness(t)
  const boot = () => logoutWechatOnStartup(root, root, new AbortController().signal)
  await boot()
  assert.equal(existsSync(join(root, 'events')), false)
  const account = join(root, 'native', 'wechat', 'saved', 'attachments')
  mkdirSync(account, { recursive: true })
  writeFileSync(join(account, 'kept'), 'saved')
  const prior = mkdtempSync(join(launchDirectory, 'wechat-'))
  mkdirSync(join(prior, 'data'))
  writeFileSync(join(prior, 'data', 'interrupted'), 'spark')
  writeFileSync(join(prior, 'token'), 'PRIVATE')
  await claimWechat(prior)
  await boot()
  await boot()
  assert.deepEqual(events(), ['recover', 'logout'])
  assert.equal(existsSync(prior), false)
  assert.equal(readFileSync(join(account, 'kept'), 'utf8'), 'saved')
  const next = await start()
  assert.notEqual(next.home, prior)
  assert.deepEqual(events(), ['recover', 'logout', 'serve'])
  await login.close()
  await boot()
  assert.deepEqual(events(), ['recover', 'logout', 'serve', 'logout'])
})

test('wechat: startup never reopens a redirected store or scans unclaimed launch directories', posix, async t => {
  const { runtime: { root, launchDirectory } } = harness(t)
  const boot = () => logoutWechatOnStartup(root, root, new AbortController().signal)
  const other = mkdtempSync(join(launchDirectory, 'wechat-'))
  writeFileSync(join(other, 'unrelated'), 'untouched')
  await boot()
  const previous = mkdtempSync(join(launchDirectory, 'wechat-'))
  await claimWechat(previous)
  symlinkSync(other, join(previous, 'data'))
  await assert.rejects(boot(), /无法确认上次微信登录/)
  assert.equal(existsSync(join(root, 'events')), false)
  assert.equal(readFileSync(join(other, 'unrelated'), 'utf8'), 'untouched')
  assert.equal(existsSync(join(root, '.wechat-active')), false)
  // A verified interruption must not block all future scans if the helper is no longer installed.
  const unavailable = mkdtempSync(join(launchDirectory, 'wechat-'))
  mkdirSync(join(unavailable, 'data'))
  await claimWechat(unavailable)
  await logoutWechatOnStartup(join(root, 'missing'), root, new AbortController().signal)
  assert.equal(existsSync(join(root, '.wechat-active')), false)
  // A launcher may already have removed the killed host's private store.
  const removed = mkdtempSync(join(launchDirectory, 'wechat-'))
  await claimWechat(removed)
  rmSync(removed, { recursive: true })
  await boot()
  assert.equal(existsSync(join(root, '.wechat-active')), false)
})

test('wechat: the desktop recovers only a killed host’s lease before relogin, not a graceful exit', posix, async t => {
  const { runtime, login, events, start } = harness(t)
  const { root } = runtime
  const killed = { root, launchDirectory: mkdtempSync(join(root, '.launch-')) }
  const prior = mkdtempSync(join(killed.launchDirectory, 'wechat-'))
  mkdirSync(join(prior, 'data'))
  writeFileSync(join(prior, 'data', 'interrupted'), 'spark')
  await claimWechat(prior) // Simulate termination before the host could run its finally block.
  await logoutWechatOnHostExit(runtime)
  assert.equal(existsSync(join(root, '.wechat-active')), true)
  assert.equal(existsSync(join(root, 'events')), false)
  await logoutWechatOnHostExit(killed)
  assert.deepEqual(events(), ['recover', 'logout'])
  assert.equal(existsSync(join(root, '.wechat-active')), false)
  const session = await (await start()).connect()
  await logoutWechatOnHostExit(killed)
  assert.equal(existsSync(join(root, '.wechat-active')), true)
  assert.equal(session.signal.aborted, false)
  await login.close()
  await logoutWechatOnHostExit(runtime)
  assert.deepEqual(events(), ['recover', 'logout', 'serve', 'logout'])
})

test('wechat: only the originating scan waits; an idle reply omits the image and closing a read preserves the scan', posix, async t => {
  const { login, changes } = harness(t)
  const { wechatStart, wechatStatus, wechatCancel } = wechatRoutes(login)
  const started = await wechatStart({})
  assert.equal(started.status, 'starting')
  const { attempt } = started
  const code = await wechatStatus({ attempt, phase: 'starting' })
  assert.equal(code.status, 'waiting')
  assert.equal(code.qrPng, png)
  assert.deepEqual(await wechatStatus({}), { status: 'pending' })
  assert.deepEqual(await wechatStatus({ attempt: randomUUID(), phase: 'waiting' }), { status: 'pending' })
  await assert.rejects(wechatStatus({ phase: 'waiting' }), { name: 'ZodError' })

  const query = { attempt, phase: 'waiting' }
  await assert.rejects(wechatStatus({ attempt, immediate: true }), { name: 'ZodError' })
  assert.deepEqual(await wechatStatus({ ...query, attempt: randomUUID(), immediate: true }), { status: 'pending' })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const resume = wechatStatus({ ...query, immediate: true })
    assert.deepEqual(await Promise.race([resume, setImmediate()]), { status: 'unchanged' })
    const idle = wechatStatus(query)
    t.mock.timers.tick(5999)
    assert.equal(await Promise.race([idle, setImmediate()]), undefined)
    t.mock.timers.tick(2001)
    assert.deepEqual(await Promise.race([idle, setImmediate()]), { status: 'unchanged' })
  } finally { t.mock.timers.reset() }

  const stop = new AbortController()
  const read = wechatStatus(query, stop.signal)
  stop.abort()
  await assert.rejects(Promise.race([read, setImmediate()]))
  assert.deepEqual(await wechatStatus({ attempt }), code)
  const cancelled = wechatStatus(query)
  assert.deepEqual(await wechatCancel({ attempt }), { status: 'signed-out' })
  assert.deepEqual(await Promise.race([cancelled, setImmediate()]), { status: 'signed-out' })
  assert.deepEqual(changes, [])
})

test('wechat: a lost start receipt can be recovered only by its original, single-use attempt', posix, async t => {
  const { login, events } = harness(t)
  const { wechatStart, wechatStatus, wechatCancel } = wechatRoutes(login)
  const attempt = randomUUID()
  const other = randomUUID()
  assert.throws(() => wechatStart({ attempt: 'invalid' }), { name: 'ZodError' })
  assert.throws(() => wechatStart({ attempt, phase: 'starting' }), { name: 'ZodError' })
  assert.deepEqual(await wechatStatus({ attempt }), { status: 'signed-out' })
  await wechatStart({ attempt }) // Discard the response, as if the connection broke after acceptance.
  await assert.rejects(wechatStart({ attempt: other }), { code: 'wechat_error' })
  await assert.rejects(wechatStart({}), { code: 'wechat_error' })
  await until(async () => (await login.status()).status === 'waiting')
  assert.deepEqual(await wechatStatus({}), { status: 'pending' })
  assert.deepEqual(await wechatStatus({ attempt: other }), { status: 'pending' })
  assert.deepEqual(await wechatCancel({ attempt: other }), { status: 'pending' })
  const restored = await wechatStatus({ attempt })
  assert.equal(restored.status, 'waiting')
  assert.equal(restored.attempt, attempt)
  assert.equal(restored.qrPng, png)
  assert.deepEqual(events(), ['serve'])
  assert.deepEqual(await wechatCancel({ attempt }), { status: 'signed-out' })
  await assert.rejects(wechatStart({ attempt }), { code: 'wechat_error' })

  // A rejected start did not reserve its ID. Neither a delayed cancel nor a stale read can own it.
  assert.deepEqual(await wechatStart({ attempt: other }), { status: 'starting', attempt: other })
  assert.deepEqual(await wechatCancel({ attempt }), { status: 'pending' })
  assert.deepEqual(await wechatStatus({ attempt }), { status: 'pending' })
  assert.deepEqual(await wechatCancel({ attempt: other }), { status: 'signed-out' })
})

test('wechat: only an online login grants a session; logout revokes it and removes private data', posix, async t => {
  const { login, start, events, contents, changes } = harness(t)
  assert.deepEqual(await login.status(), { status: 'signed-out' })
  assert.deepEqual(contents(), [])
  const { home, mark, connect, attempt } = await start()
  assert.equal(existsSync(join(home, 'qr.png')), false)
  const scan = login.status({ attempt, phase: 'waiting' })
  mark('scan')
  assert.deepEqual(await scan, { status: 'scanned', attempt })
  const approval = login.status({ attempt, phase: 'scanned' })
  mark('approve')
  await until(() => existsSync(join(home, 'checked')))
  assert.equal(login.session(), undefined)
  assert.deepEqual(changes, [])
  const session = await connect()
  assert.deepEqual(await approval, { status: 'connected', revision: session.revision })
  assert.deepEqual(changes, [true])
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
  assert.deepEqual(changes, [true, false])
  await assert.rejects(session.run(['chats', 'list']))
  await login.close()
  assert.deepEqual(contents(), [])
  assert.deepEqual(events(), ['serve', 'logout'])
  assert.throws(() => login.start())
})

test('wechat: cancelling the first reader leaves a shared identity check and the other reader intact', posix, async t => {
  const { start, events, login } = harness(t)
  const { connect, failures } = await start()
  const session = await connect()
  failures({ 'auth status': [], 'chats list': [], 'contacts find': [] })
  const cancel = new AbortController()
  const first = assert.rejects(session.run(['chats', 'list'], cancel.signal), { name: 'AbortError' })
  const second = session.run(['contacts', 'find', 'example'])
  cancel.abort()
  const [, result] = await Promise.all([first, second])
  assert.deepEqual(result, { items: ['match'] })
  assert.deepEqual(events(), ['serve', 'auth status', 'contacts find', 'auth status'])
  assert.equal(login.session(), session)
})

test('wechat: retry only transient reads, refreshing identity before every dispatch and after success', posix, async t => {
  const { start, events, changes, login } = harness(t)
  const { connect, failures } = await start()
  const session = await connect()
  failures({ 'auth status': ['silent'], 'contacts find': ['unavailable', 'silent'] })
  assert.deepEqual(await session.run(['contacts', 'find', 'PRIVATE']), { items: ['match'] })
  assert.deepEqual(events(), ['serve', 'auth status', 'auth status', 'contacts find', 'auth status',
    'contacts find', 'auth status', 'contacts find', 'auth status'])
  assert.equal(login.session(), session)
  assert.deepEqual(changes, [true])
})

test('wechat: three unanswered reads fail one command, three failed identity checks revoke the session', posix, async t => {
  const { start, events, login } = harness(t)
  const { connect, failures } = await start()
  const session = await connect()
  failures({ 'chats list': ['silent', 'unavailable', 'silent'] })
  await assert.rejects(session.run(['chats', 'list']), WechatReadExhausted)
  assert.deepEqual(events(), ['serve', 'chats list', 'chats list', 'chats list'])
  assert.equal(login.session(), session)
  failures({ 'auth status': ['unavailable', 'silent', 'silent'], 'contacts find': [] })
  await assert.rejects(session.run(['contacts', 'find', 'PRIVATE']), WechatReadExhausted)
  assert.equal(events().filter(event => event === 'auth status').length, 3)
  assert.equal(events().includes('contacts find'), false)
  assert.equal(session.signal.aborted, true)
  assert.deepEqual(await login.status(), { status: 'disconnected' })
})

test('wechat: no retries for rejected or malformed replies, media downloads or sends', posix, async t => {
  const { start, events } = harness(t)
  const { connect, failures } = await start()
  const session = await connect()
  for (const failure of ['denied', 'permanent', 'business', 'malformed', 'empty']) {
    failures({ 'contacts find': [failure] })
    const before = events().length
    await assert.rejects(session.run(['contacts', 'find', 'PRIVATE']), { message: '微信操作未完成。' })
    assert.deepEqual(events().slice(before), ['contacts find'])
  }
  failures({ 'messages media': ['unavailable'], 'messages send': ['silent'] })
  await assert.rejects(session.run(['messages', 'media']), { message: '微信操作未完成。' })
  await assert.rejects(session.run(['messages', 'send', 'filehelper', '--text=example']), { message: '微信操作未完成。' })
  assert.deepEqual(events().filter(event => event.startsWith('messages')), ['messages media', 'messages send'])
})

test('wechat: only explicit permanent mention permission errors survive the private CLI boundary', posix, async t => {
  const { start, events } = harness(t)
  const { connect, failures } = await start()
  const session = await connect()
  const send = ['messages', 'send', '123@chatroom', '--text=example']
  const all = [...send, '--mention-all']
  const errors = ['permission_denied', 'forbidden', 'unstructured', 'unknown', 'retryable', 'forbidden']
  failures({ 'auth status': [], 'messages send': errors })
  assert.deepEqual(await session.run(all), { state: mentionPermissionDenied })
  assert.deepEqual(await session.run([...send, '--mention', 'wxid_a']), { state: mentionPermissionDenied })
  for (const args of [all, all, all, send]) {
    await assert.rejects(session.run(args), { message: '微信操作未完成。' })
  }
  assert.deepEqual(events().slice(1), errors.flatMap(() => ['auth status', 'messages send', 'auth status']))
})

test('wechat: cancellation, revoked permissions and a changed account stop pending retries', posix, async t => {
  const { start, events, login } = harness(t)
  const { connect, failures } = await start()
  const session = await connect()
  const cancel = new AbortController()
  failures({ 'auth status': ['silent'], 'chats list': [] })
  const reading = assert.rejects(session.run(['chats', 'list'], cancel.signal), { name: 'AbortError' })
  await until(() => events().includes('auth status'))
  cancel.abort()
  await reading
  assert.deepEqual(events(), ['serve', 'auth status'])
  assert.equal(login.session(), session)

  failures({ 'chats list': ['silent'] })
  await assert.rejects(session.run(['chats', 'list'], undefined, () => {
    if (events().includes('chats list')) throw new Error('revoked')
  }), /revoked/)
  assert.deepEqual(events(), ['serve', 'auth status', 'chats list'])
  assert.equal(login.session(), session)
  failures({ 'contacts find': ['switch'] })
  await assert.rejects(session.run(['contacts', 'find', 'PRIVATE']))
  assert.equal(events().filter(event => event === 'contacts find').length, 1)
  assert.deepEqual(await login.status(), { status: 'disconnected' })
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
  const { login, start, account, contents, changes } = harness(t)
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
  assert.deepEqual(await login.status(), { status: 'disconnected' })
  const second = await start()
  const active = await second.connect()
  assert.notEqual(active.revision, session.revision)
  assert.equal(active.storageKey, session.storageKey)
  login.logout(session.revision)
  assert.equal(active.signal.aborted, false)
  second.mark('invalid')
  assert.deepEqual(await login.status(), { status: 'disconnected' })
  assert.equal(active.signal.aborted, true)
  const third = await start()
  third.mark('switched')
  const crashed = await third.connect()
  assert.notEqual(crashed.storageKey, session.storageKey)
  third.mark('crash')
  await until(() => crashed.signal.aborted)
  assert.deepEqual(await login.status(), { status: 'disconnected' })
  account.handle = 'another'
  const fourth = await start()
  const closing = await fourth.connect()
  assert.notEqual(closing.storageKey, session.storageKey)
  await login.close()
  assert.equal(closing.signal.aborted, true)
  assert.deepEqual(changes, [true, false, true, false, true, false, true, false])
  assert.deepEqual(contents(), [])
})
