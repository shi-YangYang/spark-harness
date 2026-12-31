import assert from 'node:assert/strict'
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { SendCorrection } from '../src/studio/wechat/access.ts'
import { commandKind, commandTimeout } from '../src/studio/wechat/commands.ts'
import { safeResult } from '../src/studio/wechat/kit.ts'
import { saveDownload, withUploads } from '../src/studio/wechat/transfers.ts'
import { room, setup } from './wechat-fixture.ts'

test('wechat kit: only named native operations, never endpoint, profile or account overrides', () => {
  for (const option of ['--config', '--client-config', '--url', '--server', '--server-config', '--account', '--local-profile',
    '--token-file', '--token-stdin', '--json', '--data-dir', '--listen', '--network-listen', '--ca-cert-file']) {
    for (const value of [option, option + '=value']) assert.throws(() => commandKind(['contacts', 'get', value]))
  }
  for (const pair of [['auth', 'login'], ['accounts', 'list'], ['groups', 'members', 'unknown'],
    ['calls', 'dial'], ['messages', 'watch'], ['unknown', 'get']]) assert.throws(() => commandKind(pair))
  assert.equal(commandKind(['contacts', 'requests', 'get']), 'read')
  assert.equal(commandKind(['contacts', 'requests', 'reject']), 'write')
  assert.equal(commandKind(['moments', 'notices', '--limit', '20']), 'read')
  assert.equal(commandKind(['moments', 'notices', 'read']), 'write')
  assert.equal(commandKind(['me', 'qr-code', '--style=1', 'reset']), 'write')
  assert.equal(commandKind(['messages', 'download', 'm', '--output', 'out']), 'transfer')
  assert.equal(commandKind(['messages', 'download', 'm', '--detach']), 'write')
  assert.ok(commandTimeout(['messages', 'download', '--wait', '300'], 'transfer') > 300_000)
  assert.equal(commandKind(['messages', 'send', room, '--text=--server=example']), 'send')
})

test('wechat kit: action mode is live, CLI writes cannot hide in queries, explicit keys live only for a login', async t => {
  const f = setup(t, true, kit => {
    kit.tool(args => args.write ? 'write' : 'query', 'wx_fixture', 'fixture', {
      write: { type: 'boolean' }, correct: { type: 'boolean' }, lookup: { type: 'boolean' },
      idempotency_key: { type: 'string' }, payload: { type: 'object', additionalProperties: true },
    }, async (op, args) => {
      if (args.correct) return new SendCorrection('请核对名称。')
      if (args.lookup) return op.run(['messages', 'sends', 'lookup', '--idempotency-key', 'same'])
      return op.run(['groups', 'rename', room, 'new-name', '--idempotency-key', op.requestId])
    })
  })
  const args = { write: true, payload: { idempotencyKey: 'same' } }
  f.state.respond = argv => argv[0] === 'messages' ? { state: 'found' } : { state: 'succeeded', receiptPath: '/PRIVATE' }
  await f.start()
  f.state.mode = 'read-only'
  assert.equal((await f.call('wx_fixture', args)).status, 'denied')
  assert.equal((await f.call('wx_fixture', {})).status, 'denied')
  assert.equal(f.commands.length, 0)
  await assert.rejects(f.call('wx_fixture', { server: 'unexpected' }))
  f.state.mode = 'danger-full-access'
  assert.equal((await f.call('wx_fixture', { ...args, correct: true })).retryable, true)
  const [first, replay] = await Promise.all([f.call('wx_fixture', args), f.call('wx_fixture', args)])
  assert.deepEqual(first, { state: 'succeeded' })
  assert.equal(replay.status, 'denied')
  assert.equal(f.commands.length, 1)
  assert.match(f.commands[0].at(-1)!, /^[a-f0-9]{64}$/)
  await f.start()
  assert.equal((await f.call('wx_fixture', { write: true, idempotency_key: 'same' })).status, 'denied')
  assert.equal((await f.call('wx_fixture', { lookup: true, idempotency_key: 'same' })).state, 'found')
  f.replaceWechat()
  await f.start()
  assert.deepEqual(await f.call('wx_fixture', args), first)
  assert.notEqual(f.commands.at(-1)?.at(-1), f.commands[0].at(-1))
})

test('wechat kit: uncertain and refused mutations never report success, leak diagnostics or replay', async t => {
  const f = setup(t, true, kit => kit.tool('write', 'wx_fixture', 'fixture', { idempotency_key: { type: 'string' } },
    op => op.run(['messages', 'transfer', 'accept', 'fixture'])))
  await f.start()
  for (const [index, reply] of [{ state: 'partial' }, { state: 'needs_review' }, { outcome: 'unknown' },
    { favorite: { outcome: 'unconfirmed' } }, { outcome: 'refused', refusal: 'PRIVATE' }, undefined].entries()) {
    const key = { idempotency_key: 'key-' + index }
    f.state.respond = () => {
      if (!reply) throw new Error('PRIVATE')
      return reply
    }
    const first = await f.call('wx_fixture', key)
    assert.equal(first.status, reply?.outcome === 'refused' ? 'refused' : 'unknown')
    assert.equal(first.retryable, false)
    assert.doesNotMatch(JSON.stringify(first), /PRIVATE/)
    assert.equal((await f.call('wx_fixture', key)).status, 'denied')
    assert.equal(f.commands.length, index + 1)
  }
})

test('wechat kit: native sends use outbox identity, verified recipients and explicit receipt validation', async t => {
  const f = setup(t, true, kit => kit.tool('send', 'wx_fixture', 'fixture', { wrong: { type: 'boolean' } },
    (op, args) => kit.send.native(op, room, '转发消息', request =>
      ['messages', 'forward', args.wrong ? 'other' : room, 'msg', '--idempotency-key', request],
    undefined, result => result.state === 'succeeded' && !!result.operationId)))
  await f.start()
  f.state.respond = args => args[1] === 'forward' ? { state: 'succeeded', operationId: 'operation' } : undefined
  assert.equal((await f.call('wx_fixture', {}, { callId: 'first' })).status, 'sent')
  assert.equal((await f.call('wx_fixture', {}, { callId: 'first' })).status, 'denied')
  assert.equal((await f.call('wx_fixture', { wrong: true })).status, 'unknown')
  assert.deepEqual(f.commands.filter(args => args[1] === 'forward'), [
    ['messages', 'forward', room, 'msg', '--idempotency-key', 'server-request'],
  ])
  f.state.respond = args => args[1] === 'forward' ? { state: 'pending', operationId: 'operation' } : undefined
  assert.equal((await f.call('wx_fixture', {})).status, 'unknown')
})

test('wechat kit: only opaque ids, public URLs and safe model fields survive a nested native response', () => {
  const recipientRef = 'R'.repeat(1536)
  const publicFields = { id: 'public', url: 'https://example.invalid/articles/42', nextCursor: 'next', version: 8, recipientRef }
  const result = safeResult({ rows: [{ ...publicFields, stderr: 'PRIVATE', data: Buffer.from('PRIVATE'), token: 'PRIVATE',
    dataBytes: [1, 2, 3], rawData: 'PRIVATE', reason: 'output=/tmp/PRIVATE', cliError: 'Submission receipt: /PRIVATE', avatarBase64: 'PRIVATE', headers: { message: 'PRIVATE' }, output: '/PRIVATE',
    localPath: '/PRIVATE', password: 'PRIVATE', note: 'token=PRIVATE', image: 'data:image/png;base64,PRIVATE' }] })
  assert.deepEqual(result, { rows: [publicFields] })
  const large = safeResult(Array.from({ length: 9000 }, (_, i) => ({ id: i, description: '信息' })))
  assert.ok(JSON.stringify(large).length <= 40_000)
  assert.match(JSON.stringify(large), /"truncated":true/)
})

test('wechat kit: downloads validate real files and linked directory contents before private save or export', async t => {
  const f = setup(t, true, kit => kit.tool('query', 'wx_fixture', 'fixture', {
    directory: { type: 'boolean' }, export_to_workspace: { type: 'boolean' },
  }, (op, args) => saveDownload(kit, op, target => op.run(['moments', 'download', 'id', '--output', target]),
    { directory: args.directory, extension: 'zip', optional: true })))
  await f.start()
  const call = (directory = false, export_to_workspace = false) => f.call('wx_fixture', { directory, export_to_workspace })
  const source = Buffer.from([0xff, 0xd8, 0xff, 0])
  f.state.mode = 'read-only'
  f.state.respond = args => {
    writeFileSync(args.at(-1)!, source)
    return { packaging: 'single_file', output: args.at(-1), byteLength: source.length }
  }
  assert.equal((await call(false, true)).status, 'denied')
  const saved = await call()
  assert.match(saved.dsh_path, /\.jpg$/)
  assert.deepEqual(readFileSync(join(f.native, saved.dsh_path)), source)
  assert.equal(saved.file_path, undefined)
  f.state.mode = 'workspace-write'
  const exported = await call(false, true)
  assert.equal(exported.dsh_path, saved.dsh_path)
  assert.deepEqual(readFileSync(join(f.cwd, exported.file_path)), source)
  f.state.respond = () => ({ clientWaitExpired: true, state: 'preparing', id: 'bundle', token: 'PRIVATE' })
  assert.deepEqual(await call(), { clientWaitExpired: true, state: 'preparing', id: 'bundle' })
  for (const reply of [{}, { state: 'failed' }, { state: 'ready' }, { state: 'ready', output: '/PRIVATE' },
    { state: 'running', byteLength: source.length }, { byteLength: 1 }]) {
    f.state.respond = args => {
      if ('byteLength' in reply) writeFileSync(args.at(-1)!, source)
      return reply
    }
    assert.equal((await call()).status, 'denied')
  }
  for (const unsafe of ['symlink', 'hardlink', 'sensitive', false]) {
    f.state.respond = args => {
      const path = args.at(-1)!
      mkdirSync(path)
      writeFileSync(join(path, 'photo.jpg'), source)
      if (unsafe === 'symlink') symlinkSync(f.cwd, join(path, 'linked'), 'junction')
      if (unsafe === 'hardlink') linkSync(join(f.cwd, exported.file_path), join(path, 'linked'))
      if (unsafe === 'sensitive') writeFileSync(join(path, 'token=PRIVATE.txt'), 'hello')
      if (!unsafe) writeFileSync(join(path, 'notice.txt'), 'hello')
      return { state: 'ready', output: path }
    }
    const result = await call(true, true)
    if (unsafe) {
      assert.equal(result.status, 'denied')
      assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
      assert.deepEqual(readdirSync(f.cwd), [exported.file_path])
    } else {
      assert.equal(result.files.length, 2)
      assert.equal(result.bytes, source.length + 5)
    }
    assert.deepEqual(readdirSync(f.directory), [])
  }
})

test('wechat kit: an upload batch snapshots all files and checks each again at dispatch', async t => {
  const f = setup(t, true, kit => kit.tool('write', 'wx_fixture', 'fixture', {}, op => withUploads(kit, op,
    [{ kind: 'image', path: 'photo.bmp' }, { kind: 'video', path: 'video.mov' }],
    ([photo, video], guarded) => guarded.run(['moments', 'post', '--image', photo.mediaPath, '--video', video.mediaPath]))))
  await f.start()
  const photo = join(f.cwd, 'photo.bmp')
  writeFileSync(photo, 'image')
  assert.equal((await f.call('wx_fixture', {})).retryable, true)
  writeFileSync(join(f.cwd, 'video.mov'), 'video')
  f.state.beforeDispatch = () => writeFileSync(photo, 'replaced')
  assert.equal((await f.call('wx_fixture', {})).status, 'denied')
  assert.equal(f.commands.length, 0)
  f.state.beforeDispatch = undefined
  let snapshots: string[] = []
  f.state.respond = args => {
    snapshots = [args[3], args[5]]
    assert.deepEqual(snapshots.map(path => readFileSync(path, 'utf8')), ['replaced', 'video'])
    return { state: 'succeeded' }
  }
  assert.deepEqual(await f.call('wx_fixture', {}), { state: 'succeeded' })
  assert.ok(snapshots.length === 2 && snapshots.every(path => !existsSync(path)))
  assert.deepEqual(readdirSync(f.directory), [])
})
