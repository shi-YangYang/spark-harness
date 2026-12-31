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
import { message, setup } from './wechat-fixture.ts'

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
if (action === 'calls devices') {
  assert.equal(args.includes('--account'), false)
  result({ devices: [] })
}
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
    if (failure && typeof failure === 'object') {
      if (failure.diagnostic) {
        console.error(JSON.stringify({ error: failure.diagnostic }))
        process.exit(failure.code)
      }
      if (failure.file) {
        failure.body.output = value('--output')
        fs.writeFileSync(failure.body.output, failure.file, { flag: 'wx' })
      }
      result(failure.body, failure.code)
    }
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
} else if (action === 'messages download') {
  result({ clientWaitExpired: true, state: 'preparing', id: 'bundle' }, 7)
} else if (action === 'messages transfer') {
  result({ outcome: 'unknown' }, 8)
} else if (action === 'messages red-packet') {
  result({ outcome: 'refused' }, 9)
} else if (action === 'favorites remove') {
  const ids = args.slice(9).map(Number)
  const rows = []
  for (const id of ids) {
    const outcome = id === 8 ? 'unconfirmed' : id === 9 ? 'refused' : 'applied'
    rows.push({ id, outcome })
    if (id === 8 || id === 9) result(rows, id)
  }
  result(ids.length === 1 ? rows[0] : rows)
} else if (action === 'favorites list') {
  result([{ id: 1 }])
} else if (['messages send', 'messages forward', 'stickers send'].includes(action)) {
  if (action === 'messages send') assert.ok(args.includes('--text=example'))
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
    type Receipt = { code: number; body?: object; diagnostic?: object; file?: string }
    const failures = (plan: Record<string, (string | Receipt)[]>) => writeFileSync(join(home, 'failures'), JSON.stringify(plan))
    return { attempt: state.attempt, home, mark, connect, failures }
  }
  return { runtime, login, owner, account, contents, events, changes, start }
}

test('wechat: host and wx come from the same application; a missing or linked program is unavailable', t => {
  const fileset = files()
  t.after(() => rmSync(fileset.root, { force: true, recursive: true }))
  const { root, launchDirectory, plugin } = fileset
  const settings = studioSettings(root, { SPARK_MODEL: 'local', SPARK_BASE_URL: 'https://models.example/v1' })
  const rows = profile(root, 'http://127.0.0.1:6667', settings, 'http://127.0.0.1:1234/v1', undefined, undefined,
    false, undefined, launchDirectory)
  const entry = rows.find(row => 'insert' in row && row.insert)
  assert.ok(entry && 'insert' in entry && entry.insert)
  const pluginRow = entry.insert.find(row => row.id === 'spark-harness')
  assert.equal(pluginRow?.name, fileURLToPath(new URL('../src/studio/host.ts', import.meta.url)))
  const host = pluginRow?.config as { wechat: WechatRuntime }
  assert.equal('updates' in host, false)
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

test('wechat: extended command families preserve account scope and terminal outcomes without reissuing writes', posix, async t => {
  const { start, events } = harness(t)
  const { connect, failures } = await start()
  const session = await connect()
  assert.deepEqual(await session.run(['calls', 'devices']), { devices: [] })
  for (const command of [['messages', 'forward', 'peer', 'message'], ['stickers', 'send', '--to', 'peer', 'sticker']]) {
    assert.deepEqual(await session.run(command), { state: 'accepted', serverId: 'fixture' })
  }
  assert.deepEqual(await session.run(['messages', 'download', 'msg', '--wait', '300']),
    { clientWaitExpired: true, state: 'preparing', id: 'bundle' })
  assert.deepEqual(await session.run(['messages', 'transfer', 'accept', 'fixture']), { outcome: 'unknown' })
  assert.deepEqual(await session.run(['messages', 'red-packet', 'open', 'fixture']), { outcome: 'refused' })
  failures({ 'messages sync': ['unavailable'], 'messages downloads': ['silent'], 'contacts set': ['unavailable'] })
  for (const command of [['messages', 'sync'], ['messages', 'downloads', 'save', 'bundle'], ['contacts', 'set', 'fixture']]) {
    await assert.rejects(session.run(command), /微信操作未完成/)
  }
  assert.deepEqual(events().slice(1), ['messages sync', 'messages downloads', 'contacts set'])
})

test('wechat: CLI task exits retain matched cancellations and failed or uncertain status, not arbitrary errors', posix, async t => {
  const { start } = harness(t)
  const { connect, failures } = await start()
  const session = await connect()
  const f = setup(t)
  f.state.respond = args => session.run(args)
  await f.start()
  const cancelled = (id: string) => ({ code: 9, body: { id, state: 'cancelled', errorCode: null } })
  const failed = { id: 's1', state: 'failed', errorCode: 'send_failed', errorMessage: 'PRIVATE' }
  failures({
    'messages sends': [
      { code: 9, body: failed },
      { code: 8, body: { id: 's2', state: 'needs_review', errorCode: '/tmp/PRIVATE', retryable: true } },
      cancelled('s3'), cancelled('someone_else'), { code: 8, body: failed }, { code: 9, body: { ...failed, error: {} } },
    ],
    'messages send-status': [{ code: 8, body: { id: 's4', state: 'unknown' } }],
    'messages downloads': [cancelled('b1'), { code: 9, body: { id: 'b2', state: 'failed', reason: 'no_downloadable_items' } }],
    'media-jobs get': [{ code: 9, body: { id: 'job_1', state: 'partial', result: { items: [{ index: 0, state: 'accepted' }] } } }],
    'media-jobs cancel': [cancelled('job_2')],
    'account-operations get': [{ code: 8, body: { id: 'op1', state: 'unknown' } }],
    'account-operations cancel': [cancelled('op2')],
    'messages voice': [cancelled('job_3'), cancelled('job_4')],
  })
  const sends = (action: string, send_id: string) => f.call('wx_manage_messages', { action, send_id })
  const protocol = (domain: string, action: string, id: string) => f.call('wx_native_protocol', { domain, action, payload: { id } })
  assert.deepEqual(await sends('sends-get', 's1'), { id: 's1', state: 'failed', reason: 'send_failed', retryable: false })
  assert.deepEqual(await f.call('wx_manage_messages', { action: 'sends-lookup', idempotency_key: 'batch' }),
    { id: 's2', state: 'needs_review', retryable: false })
  assert.equal((await sends('sends-cancel', 's3')).state, 'cancelled')
  assert.equal((await sends('sends-cancel', 's3')).status, 'unknown')
  for (let i = 0; i < 2; ++i) assert.equal((await sends('sends-get', 's1')).status, 'denied')
  assert.equal((await protocol('messages', 'send-status', 's4')).state, 'unknown')
  assert.equal((await f.call('wx_manage_message_downloads', { action: 'cancel', bundle_id: 'b1' })).state, 'cancelled')
  assert.equal((await f.call('wx_manage_message_downloads', { action: 'get', bundle_id: 'b2' })).reason, 'no_downloadable_items')
  const partial = await f.call('wx_manage_media_jobs', { action: 'get', job_id: 'job_1' })
  assert.equal(partial.state, 'partial')
  assert.deepEqual(partial.result.items, [{ index: 0, state: 'accepted' }])
  assert.equal((await f.call('wx_manage_media_jobs', { action: 'cancel', job_id: 'job_2' })).state, 'cancelled')
  assert.equal((await protocol('account-operations', 'get', 'op1')).state, 'unknown')
  assert.equal((await protocol('account-operations', 'cancel', 'op2')).state, 'cancelled')
  assert.equal((await protocol('messages', 'voice-cancel', 'job_3')).state, 'cancelled')
  assert.equal((await protocol('messages', 'voice-retry', 'job_4')).status, 'unknown')
})

test('wechat: single media exits distinguish a cache miss from a live download job without publishing files', posix, async t => {
  const { start } = harness(t)
  const { connect, failures } = await start()
  const session = await connect()
  const f = setup(t)
  f.state.mode = 'read-only'
  f.state.message.type = 3
  f.state.respond = args => args[1] === 'media' ? session.run(args) : undefined
  await f.start()
  const body = { state: 'not_cached', favoriteId: 7, itemId: 'd_photo', quality: 'best' }
  const miss = { code: 9, body }
  const channels = { code: 9, body: { state: 'not_cached', favoriteId: 7, quality: 'best', variant: 'full',
    channels: { description: 'PRIVATE' } } }
  const pending = { state: 'running', id: 'job_original' }
  const job = { code: 7, body: { ...pending, clientWaitExpired: true, kind: 'download', result: 'PRIVATE', assetId: 'PRIVATE' } }
  failures({
    'favorites media': [
      miss, channels, job, { ...miss, body: { ...body, favoriteId: 8 } }, channels, miss, job,
      { code: 9, body: job.body }, { ...job, body: { ...job.body, id: 'job_../PRIVATE' } },
    ],
    'messages media': [
      { ...job, body: { ...job.body, state: 'queued', threadId: null } },
      { ...job, body: { ...job.body, messageId: 'another' } }, { ...job, file: 'PRIVATE' },
    ],
  })
  const cached = () => f.call('wx_get_favorite_media', { id: '7', item: 'd_photo', cached_only: true })
  const fetch = () => f.call('wx_native_protocol', { domain: 'favorites', action: 'media', payload: { id: 7 } })
  const expected = { state: 'not_cached', message: '此收藏附件没有缓存，未下载。' }
  assert.deepEqual(await cached(), expected)
  assert.deepEqual(await f.call('wx_native_protocol', {
    domain: 'favorites', action: 'media', payload: { id: 7, cachedOnly: true },
  }), expected)
  assert.deepEqual(await fetch(), pending)
  const chat = () => f.call('wx_get_media', message)
  assert.deepEqual(await chat(), { state: 'queued', id: pending.id })
  for (const call of [cached, cached, fetch, cached, fetch, fetch, chat, chat]) {
    assert.equal((await call()).status, 'denied')
  }
  assert.equal(existsSync(f.account), false)
  assert.deepEqual(readdirSync(f.directory), [])
})

test('wechat: exit 9 empty downloads preserve counts through dedicated and domain tools, not raw records or paths', posix, async t => {
  const { start } = harness(t)
  const { connect, failures, mark } = await start()
  const session = await connect()
  const f = setup(t)
  f.state.mode = 'workspace-write'
  f.state.respond = args => session.run(args)
  await f.start()
  const none = { totalItems: 0, includedItems: 0, skippedItems: 0, failedItems: 0, cachedBytes: 0, fetchBytes: 0,
    fetchCount: 0, unknownSizeCount: 0 }
  const skipped = { totalItems: 1, includedItems: 0, skippedItems: 1, failedItems: 0, fallbackItems: 0 }
  const failed = { totalPosts: 1, totalItems: 1, includedItems: 0, skippedItems: 0, failedItems: 1, downloadedBytes: 0 }
  const receipt = (summary: object, records: object, reason = 'no_downloadable_items') => ({ code: 9,
    body: { state: 'failed', reason, summary: { ...summary, extra: 'PRIVATE' }, suggestedFilename: 'PRIVATE', ...records } })
  const messages = receipt(skipped, { id: 'bundle_1', contentBytes: null, items: [{ messageId: 'msg-1' }] })
  const favorites = receipt(none, { favorites: [{ favoriteId: 7, folder: 'PRIVATE', items: [] }] })
  const moments = receipt(failed, { moments: [{ id: '77', author: 'PRIVATE' }] }, 'moment_media_unavailable')
  failures({
    'messages download': [messages, messages, receipt(skipped, { items: [{ messageId: 'other' }] }), { ...messages, file: 'x' }],
    'favorites download': [favorites, favorites, receipt(none, { favorites: [{ favoriteId: 8 }] }),
      receipt(none, { error: { code: 'PRIVATE' } }), favorites],
    'moments download': [moments, moments, receipt(failed, { moments: [{ id: '78' }] }), receipt({ ...failed, totalItems: 0 }, {})],
  })
  const chat = () => f.call('wx_download_messages', { message_ids: ['msg-1'], export_to_workspace: true })
  const favorite = () => f.call('wx_download_favorites', { ids: ['7'], cached_only: true, wait: 0 })
  const moment = () => f.call('wx_download_moments', { ids: ['77'] })
  const protocol = (domain: string, payload: object) => f.call('wx_native_protocol', { domain, action: 'download', payload })
  for (const [call, other, summary, reason] of [
    [chat, () => protocol('messages', { messageIds: ['msg-1'] }), skipped, 'no_downloadable_items'],
    [favorite, () => protocol('favorites', { ids: [7], cachedOnly: true }), none, 'no_downloadable_items'],
    [moment, () => f.call('wx_moments', { action: 'download', payload: { ids: ['77'] } }), failed, 'moment_media_unavailable'],
  ] as const) {
    const expected = { state: 'failed', summary, reason }
    assert.deepEqual(await call(), expected)
    assert.deepEqual(await other(), expected)
    assert.equal((await call()).status, 'denied')
    assert.equal((await call()).status, 'denied')
  }
  mark('switched')
  assert.equal((await favorite()).status, 'denied')
  assert.equal(session.signal.aborted, true)
  assert.equal(existsSync(f.account), false)
  assert.deepEqual(readdirSync(f.cwd), [])
  assert.deepEqual(readdirSync(f.directory), [])
})

test('wechat: exit 9 only publishes valid partial Moments and Favorites outputs after rechecking identity', posix, async t => {
  const { start } = harness(t)
  const { connect, failures, mark } = await start()
  const session = await connect()
  const f = setup(t)
  f.state.mode = 'read-only'
  f.state.respond = args => session.run(args)
  await f.start()
  const summary = { totalItems: 2, includedItems: 1, skippedItems: 1, failedItems: 0 }
  const body = { state: 'partial', packaging: 'zip', contentBytes: 3, summary }
  const partial = { code: 9, body, file: 'zip' }
  failures({
    'moments download': [partial, { ...partial, code: 8 }, { ...partial, body: { ...body, error: { code: 'PRIVATE' } } }],
    'favorites download': [partial, { ...partial, body: { ...body, contentBytes: 4 } }, partial],
  })
  const moments = () => f.call('wx_download_moments', { ids: ['77', '78'] })
  const favorites = () => f.call('wx_download_favorites', { ids: ['1', '2'] })
  for (const call of [moments, favorites]) {
    const saved = await call()
    assert.equal(saved.status, 'partial')
    assert.deepEqual(saved.summary, summary)
    assert.equal(readFileSync(join(f.native, saved.dsh_path), 'utf8'), 'zip')
    assert.equal(saved.file_path, undefined)
  }
  for (const call of [moments, moments, favorites]) assert.equal((await call()).status, 'denied')
  mark('switched')
  assert.equal((await favorites()).status, 'denied')
  assert.equal(session.signal.aborted, true)
  assert.deepEqual(readdirSync(f.directory), [])
})

test('wechat: uncached sticker CLI acquires once and exports that job only after its exact format response', posix, async t => {
  const { start, events } = harness(t)
  const { connect, failures } = await start()
  const session = await connect()
  const f = setup(t)
  f.state.mode = 'read-only'
  f.state.respond = args => session.run(args)
  await f.start()
  const sticker_id = 'abcdef01'.repeat(4)
  const show = { code: 0, body: { id: sticker_id, original: { state: 'pending', contentType: null, filename: null } } }
  const diagnostic = { code: 'invalid_configuration_or_input', retryable: false,
    message: 'output extension must match original format image/gif' }
  failures({
    'stickers show': [show, show, show, show],
    'stickers download': [
      { code: 2, diagnostic }, { code: 0, body: { state: 'available', contentType: 'image/gif', byteLength: 6 }, file: 'GIF89a' },
      { code: 7, body: { state: 'running', clientWaitExpired: true, id: 'job_12', token: 'PRIVATE' } },
      { code: 2, diagnostic: { ...diagnostic, message: diagnostic.message + ' /PRIVATE' } }, 'silent',
    ],
  })
  const download = () => f.call('wx_download_sticker', { sticker_id })
  const saved = await download()
  assert.match(saved.dsh_path, /\.gif$/)
  assert.equal(readFileSync(join(f.native, saved.dsh_path), 'utf8'), 'GIF89a')
  const [, acquire, save] = f.commands
  assert.match(acquire[4], /\/download$/)
  assert.match(save[4], /\/download\.gif$/)
  assert.equal(acquire[5], '--idempotency-key')
  assert.deepEqual(save, [...acquire.slice(0, 4), save[4], ...acquire.slice(5)])
  assert.deepEqual(await download(), { sticker_id, state: 'running', clientWaitExpired: true, id: 'job_12' })
  for (let i = 0; i < 2; ++i) {
    const response = await download()
    assert.equal(response.status, 'denied')
    assert.doesNotMatch(JSON.stringify(response), /PRIVATE/)
  }
  assert.equal(events().filter(e => e === 'stickers download').length, 5)
  assert.deepEqual(readdirSync(f.directory), [])
})

test('wechat: only multi-favorite removal accepts array receipts, including stopped native loops', posix, async t => {
  const { start } = harness(t)
  const session = await (await start()).connect()
  assert.equal(session.isSelf?.('PRIVATE'), true)
  assert.equal(session.isSelf?.('another'), false)
  const first = { id: 1, outcome: 'applied' }
  const remove = (...ids: string[]) => session.run(['favorites', 'remove', ...ids])
  assert.deepEqual(await remove('1'), first)
  assert.deepEqual(await remove('1', '2'), { items: [first, { id: 2, outcome: 'applied' }] })
  assert.deepEqual(await remove('1', '8', '3'), { items: [first, { id: 8, outcome: 'unconfirmed' }] })
  assert.deepEqual(await remove('9', '3'), { items: [{ id: 9, outcome: 'refused' }] })
  await assert.rejects(remove('8'), /微信操作未完成/)
  await assert.rejects(session.run(['favorites', 'list']), /微信操作未完成/)
})

test('wechat: only a permanent CLI chat miss can trigger a saved-contact check for a first delivery', posix, async t => {
  const { start } = harness(t)
  const { connect, failures } = await start()
  const session = await connect()
  const f = setup(t)
  f.state.respond = args => session.run(args)
  await f.start()
  const id = 'sim_daniel'
  const diagnostic = { code: 'not_found', message: 'PRIVATE', retryable: false }
  const missing = { code: 9, diagnostic }
  const other = [
    { code: 4, diagnostic }, { code: 9, diagnostic: { ...diagnostic, code: 'permission_denied' } },
    { code: 9, diagnostic: { ...diagnostic, retryable: true } }, { code: 0, body: { state: 'not_found' } },
  ]
  failures({
    'chats get': [missing, ...other, missing],
    'contacts get': [{ code: 0, body: { id, username: id, displayName: 'Daniel Park', relation: 'friend',
      blocked: false, classification: { namespace: 'wechat', category: 'unknown' } } }],
    'messages send': [{ code: 0, body: { state: 'accepted', serverId: '100', threadId: id } }],
  })
  assert.equal((await f.call('wx_get_chat_info', { conversation_id: id })).status, 'denied')
  const send = () => f.call('wx_send_message', { conversation_id: id, text: '你好' })
  for (let i = 0; i < other.length; i++) {
    const result = await send()
    assert.equal(result.status, 'denied')
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
  }
  assert.deepEqual(f.commands, Array(1 + other.length).fill(['chats', 'get', id]))
  assert.equal((await send()).status, 'sent')
  assert.deepEqual(f.commands.slice(-3), [
    ['chats', 'get', id], ['contacts', 'get', id],
    ['messages', 'send', id, '--text=你好', '--idempotency-key', 'server-request'],
  ])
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
