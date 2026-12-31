import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { maintenanceDomains, registerMaintenance } from '../src/studio/wechat/maintenance.ts'
import { owner, privateFields, room, setup } from './wechat-fixture.ts'

const manage = 'wx_manage_messages'
const download = 'wx_download_messages'
const bundles = 'wx_manage_message_downloads'
const program = 'wx_download_miniprogram'
const jobs = 'wx_manage_media_jobs'
const app_id = 'wx' + 'a'.repeat(16)
const selection = { message_ids: ['msg-1', 'msg-2', 'msg-1'], from_chat: room, standard: true, cached_only: true }
const selected = ['messages', 'download', 'msg-1', 'msg-2', '--from', room, '--standard', '--cached-only']

test('wechat maintenance: read-only lookups use the correct IDs; writes and unrelated options do not reach wx', async t => {
  const f = setup(t, true, registerMaintenance)
  f.state.mode = 'read-only'
  await f.start(owner('查询发送状态和红包详情，不要领取'))
  f.state.respond = () => ({ state: 'pending', ...privateFields })
  const lookup = await f.call(manage, { action: 'sends-lookup', idempotency_key: 'original' })
  assert.deepEqual(lookup, { state: 'pending' })
  await f.call(manage, { action: 'sends-get', send_id: 'send_12' })
  await f.call(manage, { action: 'red-packet-show', message_id: 'msg-1', detail: true, offset: 0, before_timestamp: '123', limit: 50 })
  await f.call(manage, { action: 'sync' })
  await f.call(jobs, { action: 'get', job_id: 'job_1' })
  await f.call(bundles, { action: 'get', bundle_id: 'bundle_1' })
  assert.deepEqual(f.commands, [
    ['messages', 'sends', 'lookup', '--idempotency-key', 'original'],
    ['messages', 'sends', 'get', 'send_12'],
    ['messages', 'red-packet', 'show', 'msg-1', '--detail', '--offset', '0', '--before-timestamp', '123', '--limit', '50'],
    ['messages', 'sync'], ['media-jobs', 'get', 'job_1'], ['messages', 'downloads', 'get', 'bundle_1'],
  ])
  for (const [tool, args] of [
    [manage, { action: 'sends-cancel', send_id: 'send_12' }],
    [manage, { action: 'red-packet-open', message_id: 'msg-1' }],
    [manage, { action: 'transfer-accept', message_id: 'msg-1' }],
    [manage, { action: 'transfer-refuse', message_id: 'msg-1' }],
    [bundles, { action: 'start', ...selection }], [bundles, { action: 'cancel', bundle_id: 'bundle_1' }],
    [jobs, { action: 'cancel', job_id: 'job_1' }], [jobs, { action: 'retry', job_id: 'job_1' }],
    [jobs, { action: 'repair-writeback' }], [program, { app_id, export_to_workspace: true }],
  ] as const) assert.equal((await f.call(tool, args)).status, 'denied')
  f.state.mode = 'danger-full-access'
  for (const [tool, args] of [
    [manage, { action: 'sends-lookup' }], [manage, { action: 'transfer-accept', message_id: '--account' }],
    [manage, { action: 'red-packet-open', send_id: 'x' }], [manage, { action: 'red-packet-show', message_id: 'x', offset: 0 }],
    [download, { message_ids: [] }], [download, { message_ids: ['--server'] }],
    [download, { message_ids: Array(101).fill('msg-1') }], [download, { ...selection, wait: 301 }],
    [bundles, { action: 'start', ...selection, format: 'zip' }], [bundles, { action: 'cancel', bundle_id: '/tmp/value' }],
    [jobs, { action: 'get', job_id: 'job_1', reuse_completed_upload: true }], [jobs, { action: 'repair-writeback', limit: 0 }],
    [program, { app_id: 'wxnotanid' }],
  ] as const) assert.equal((await f.call(tool, args)).status, 'denied')
  await assert.rejects(f.call(download, { ...selection, output: '/tmp/forbidden' }))
  assert.equal(f.commands.length, 6)
})

test('wechat maintenance: distinguish a matching native outcome from a refusal, a stale answer and a lost receipt', async t => {
  const f = setup(t, true, registerMaintenance)
  await f.start(owner('按指定消息分别领取、收款、退回并取消一次发送'))
  const request = { action: 'red-packet-open', message_id: 'msg-1', idempotency_key: 'packet-1' }
  f.state.respond = () => ({ messageId: 'msg-1', sent: true, outcome: 'done', ...privateFields })
  assert.deepEqual(await f.call(manage, request), { messageId: 'msg-1', sent: true, outcome: 'done', retryable: false })
  assert.equal((await f.call(manage, request)).status, 'denied')
  assert.equal((await f.call(manage, { ...request, message_id: 'msg-2', idempotency_key: 'packet-2' })).status, 'unknown')
  f.state.respond = () => ({ messageId: 'msg-3', sent: false, outcome: 'settled' })
  assert.equal((await f.call(manage, { action: 'transfer-accept', message_id: 'msg-3' })).outcome, 'settled')
  f.state.respond = () => ({ outcome: 'refused', sent: true, messageId: 'msg-4', errorMessage: 'PRIVATE' })
  const refused = await f.call(manage, { action: 'transfer-refuse', message_id: 'msg-4' })
  assert.equal(refused.status, 'refused')
  assert.equal(refused.retryable, false)
  assert.doesNotMatch(JSON.stringify(refused), /PRIVATE/)
  f.state.respond = () => { throw new Error('PRIVATE') }
  const cancel = { action: 'sends-cancel', send_id: 'send_1', idempotency_key: 'cancel-1' }
  const lost = await f.call(manage, cancel)
  assert.equal(lost.status, 'unknown')
  assert.equal(lost.retryable, false)
  assert.equal((await f.call(manage, cancel)).status, 'denied')
  assert.deepEqual(f.commands, [
    ['messages', 'red-packet', 'open', 'msg-1'], ['messages', 'red-packet', 'open', 'msg-2'],
    ['messages', 'transfer', 'accept', 'msg-3'], ['messages', 'transfer', 'refuse', 'msg-4'],
    ['messages', 'sends', 'cancel', 'send_1'],
  ])
})

test('wechat maintenance: preview creates no file; downloads use isolated targets, preserve pending IDs and single-file type', async t => {
  const f = setup(t, true, registerMaintenance)
  f.state.mode = 'read-only'
  await f.start(owner('预览并下载指定微信消息'))
  f.state.respond = () => ({ summary: { files: 2 }, contentBase64: 'PRIVATE', ...privateFields })
  assert.deepEqual(await f.call(download, { ...selection, dry_run: true }), { summary: { files: 2 } })
  assert.deepEqual(f.commands[0], [...selected, '--dry-run', '--format', 'zip'])
  assert.equal(existsSync(f.account), false)
  f.state.respond = () => ({ id: 'bundle_1', state: 'preparing', clientWaitExpired: true })
  const pending = await f.call(download, { ...selection, wait: 0 })
  assert.equal(pending.bundle_id, 'bundle_1')
  assert.equal(pending.state, 'preparing')
  assert.equal(pending.retryable, false)
  assert.equal(existsSync(f.account), false)
  assert.deepEqual(f.commands[1].slice(-4), ['--format', 'zip', '--wait', '0'])
  f.state.respond = args => {
    const output = args[args.indexOf('--output') + 1]
    writeFileSync(output, 'archive', { flag: 'wx' })
    return { state: 'ready', packaging: 'zip', output, contentBytes: 7 }
  }
  const zip = await f.call(download, selection)
  assert.equal(zip.file_path, undefined)
  assert.match(zip.dsh_path, /\.zip$/)
  assert.equal(readFileSync(join(f.native, zip.dsh_path), 'utf8'), 'archive')
  const target = f.commands[2][selected.length + 1]
  assert.equal(dirname(dirname(target)), f.directory)
  assert.deepEqual(f.commands[2], [...selected, '--output', target, '--format', 'zip', '--wait', '60'])
  f.state.respond = args => {
    const output = args[args.indexOf('--output') + 1]
    writeFileSync(output, 'sample', { flag: 'wx' })
    return { state: 'ready', output, packaging: 'single_file', contentType: 'text/plain', suggestedFilename: '../../program.exe' }
  }
  const raw = await f.call(download, { message_ids: ['msg-1'] })
  assert.match(raw.dsh_path, /\.txt$/)
  f.state.respond = () => ({ state: 'ready' })
  assert.equal((await f.call(download, selection)).status, 'denied')
  assert.deepEqual(readdirSync(f.cwd), [])
  assert.deepEqual(readdirSync(f.directory), [])
})

test('wechat maintenance: detached bundle start, explicit save or cancellation, export requires workspace access', async t => {
  const f = setup(t, true, registerMaintenance)
  await f.start(owner('创建消息下载包，并导出就绪包到工作区，取消另一项'))
  f.state.respond = () => ({ id: 'bundle_1', state: 'preparing', ...privateFields })
  assert.equal((await f.call(bundles, { action: 'start', ...selection })).bundle_id, 'bundle_1')
  assert.deepEqual(f.commands[0], [...selected, '--detach'])
  const save = { action: 'save', bundle_id: 'bundle_1', format: 'dir', export_to_workspace: true }
  f.state.mode = 'read-only'
  assert.equal((await f.call(bundles, save)).status, 'denied')
  f.state.mode = 'workspace-write'
  f.state.respond = args => {
    const output = args[args.indexOf('--output') + 1]
    mkdirSync(output)
    writeFileSync(join(output, 'messages.txt'), 'notes')
    return { state: 'ready', output, packaging: 'zip', contentBytes: 900 }
  }
  const saved = await f.call(bundles, save)
  assert.deepEqual(f.commands[1], ['messages', 'downloads', 'save', 'bundle_1', '--output', f.commands[1][5], '--format', 'dir'])
  assert.equal(saved.bytes, 5)
  assert.equal(readFileSync(join(f.cwd, saved.files[0].file_path), 'utf8'), 'notes')
  assert.equal(readFileSync(join(f.native, saved.files[0].dsh_path), 'utf8'), 'notes')
  f.state.mode = 'danger-full-access'
  f.state.respond = () => ({ state: 'cancelled', id: 'bundle_2' })
  assert.equal((await f.call(bundles, { action: 'cancel', bundle_id: 'bundle_2' })).state, 'cancelled')
  assert.deepEqual(f.commands[2], ['messages', 'downloads', 'cancel', 'bundle_2'])
  assert.deepEqual(readdirSync(f.directory), [])
})

test('wechat maintenance: ready bundles report missing and fallback items for both download and later save', async t => {
  const f = setup(t, true, registerMaintenance)
  await f.start()
  const summary = { totalItems: 4, includedItems: 2, skippedItems: 1, failedItems: 1, fallbackItems: 1,
    cachedBytes: 4, fetchBytes: 0, unknownSizeCount: 0, fetchCount: 0 }
  let counts: object = summary
  f.state.respond = args => {
    const output = args[args.indexOf('--output') + 1]
    if (args.includes('dir')) {
      for (const folder of ['one', 'two']) {
        mkdirSync(join(output, folder), { recursive: true })
        writeFileSync(join(output, folder, 'same.txt'), folder)
      }
    } else writeFileSync(output, 'data')
    return { id: 'bundle_1', state: 'ready', packaging: 'zip', output, contentBytes: 4,
      summary: { ...counts, extra: 'PRIVATE' }, items: [{ detail: 'PRIVATE' }] }
  }
  f.state.mode = 'read-only'
  const zip = await f.call(download, { message_ids: ['1', '2', '3', '4'] })
  assert.equal(zip.status, 'partial')
  assert.deepEqual(zip.summary, summary)
  assert.match(zip.message, /1 项.*较低清晰度/)
  assert.equal(readFileSync(join(f.native, zip.dsh_path), 'utf8'), 'data')
  assert.doesNotMatch(JSON.stringify(zip), /PRIVATE/)
  assert.deepEqual(readdirSync(f.cwd), [])

  f.state.mode = 'workspace-write'
  const later = await f.call(bundles, { action: 'save', bundle_id: 'bundle_1', format: 'dir', export_to_workspace: true })
  assert.equal(later.status, 'partial')
  assert.deepEqual(later.summary, summary)
  assert.equal(later.files.length, 2)
  for (const folder of ['one', 'two']) {
    const item = later.files.find((entry: { name: string }) => entry.name === folder + '/same.txt')
    assert.match(item.file_path, /^wechat-[\da-f-]+\.txt$/)
    assert.equal(readFileSync(join(f.cwd, item.file_path), 'utf8'), folder)
    assert.equal(readFileSync(join(f.native, item.dsh_path), 'utf8'), folder)
  }
  counts = { ...summary, totalItems: 2, skippedItems: 0, failedItems: 0 }
  const reduced = await f.call(download, selection)
  assert.notEqual(reduced.status, 'partial')
  assert.equal(reduced.summary.fallbackItems, 1)
  assert.match(reduced.message, /较低清晰度/)
  counts = { ...summary, skippedItems: -1 }
  assert.equal((await f.call(download, selection)).status, 'denied')
  assert.deepEqual(readdirSync(f.directory), [])
})

test('wechat maintenance: mini program fetch and unpack retain only verified downloads', async t => {
  const f = setup(t, true, registerMaintenance)
  await f.start(owner('保存这个小程序包并解包'))
  f.state.mode = 'read-only'
  f.state.respond = args => {
    const target = args[4]
    if (args[3] === '--output') {
      writeFileSync(target, 'package', { flag: 'wx' })
      return { appId: app_id, output: target, byteLength: 7 }
    }
    mkdirSync(target)
    writeFileSync(join(target, 'index.js'), 'untrusted')
    return { appId: app_id, unpacked: { directory: target, files: 1, bytes: 9 }, byteLength: 7 }
  }
  const packed = await f.call(program, { app_id })
  assert.match(packed.dsh_path, /\.wxapkg$/)
  assert.equal(readFileSync(join(f.native, packed.dsh_path), 'utf8'), 'package')
  const unpacked = await f.call(program, { app_id, unpack: true })
  assert.equal(unpacked.files.length, 1)
  assert.equal(readFileSync(join(f.native, unpacked.files[0].dsh_path), 'utf8'), 'untrusted')
  assert.deepEqual(f.commands.map(args => args.slice(0, 4)), [
    ['miniprogram', 'fetch', app_id, '--output'], ['miniprogram', 'fetch', app_id, '--unpack'],
  ])
  f.state.respond = args => {
    writeFileSync(args[4], 'mismatch')
    return { appId: 'wx' + 'b'.repeat(16), output: args[4] }
  }
  assert.equal((await f.call(program, { app_id })).status, 'denied')
  assert.deepEqual(readdirSync(f.directory), [])
  assert.deepEqual(readdirSync(f.cwd), [])
})

test('wechat maintenance: retries and writeback are explicit and retain the native task state', async t => {
  const f = setup(t, true, registerMaintenance)
  await f.start(owner('取消指定媒体任务，重试已失败的另一项并执行回写'))
  f.state.respond = () => ({ id: 'job_2', state: 'queued', ...privateFields })
  await f.call(jobs, { action: 'cancel', job_id: 'job_1' })
  const queued = await f.call(jobs, { action: 'retry', job_id: 'job_2', reuse_completed_upload: true })
  assert.deepEqual(queued, { id: 'job_2', state: 'queued' })
  await f.call(jobs, { action: 'repair-writeback', limit: 100, detach: true })
  f.state.respond = () => ({ state: 'running', clientWaitExpired: true })
  const timed = await f.call(jobs, { action: 'repair-writeback', wait: 300 })
  assert.equal(timed.status, 'unknown')
  assert.equal(timed.retryable, false)
  assert.deepEqual(f.commands, [
    ['media-jobs', 'cancel', 'job_1'], ['media-jobs', 'retry', 'job_2', '--reuse-completed-upload'],
    ['media-jobs', 'repair-writeback', '--limit', '100', '--detach'], ['media-jobs', 'repair-writeback', '--wait', '300'],
  ])
})

test('wechat maintenance: protocol-only actions use the same DSH checks, allowlisted commands and closed payloads', async t => {
  const f = setup(t, true, kit => {
    for (const [name, domain] of Object.entries(maintenanceDomains)) {
      kit.tool(p => domain.actions[p.action], 'test_' + name, '协议域测试', {
        action: { type: 'string', required: true },
        payload: { type: 'object', additionalProperties: true, required: true },
      }, (op, p) => domain.execute(kit, op, p.action, p.payload))
    }
  })
  await f.start(owner('查询指定消息、任务和小程序，翻译消息、管理提醒、取消和重试指定任务'))
  f.state.respond = () => ({ state: 'queued', ...privateFields })
  const at = '2031-05-13T10:00:00+08:00'
  const call = (name: string, action: string, payload: object) => f.call('test_' + name, { action, payload })
  const queries = [
    ['messages', 'transcribe', { messageId: 'msg-1' }, ['messages', 'transcribe', 'msg-1']],
    ['messages', 'article', { id: 'msg-2' }, ['messages', 'article', 'msg-2']],
    ['messages', 'reminders', {}, ['messages', 'reminders', 'list']],
    ['messages', 'send-status', { sendId: 'send_1' }, ['messages', 'send-status', 'send_1']],
    ['messages', 'voice-get', { jobId: 'job_1' }, ['messages', 'voice', 'get', 'job_1']],
    ['messages', 'download', { ids: 'msg-1', from: room, dryRun: true },
      ['messages', 'download', 'msg-1', '--from', room, '--dry-run', '--format', 'zip']],
    ['miniprogram', 'info', { id: app_id }, ['miniprogram', 'info', app_id]],
    ['transfers', 'list', { direction: 'received' }, ['transfers', 'list', '--direction', 'received']],
    ['account-operations', 'get', { operationId: 'op_1' }, ['account-operations', 'get', 'op_1']],
  ] as const
  const writes = [
    ['messages', 'translate', { messageId: 'msg-1', to: 'zh_CN' }, ['messages', 'translate', 'msg-1', '--to=zh_CN']],
    ['messages', 'translate', { id: 'msg-2', clear: true }, ['messages', 'translate', 'msg-2', '--clear']],
    ['messages', 'reminder-add', { messageId: 'msg-1', time: at }, ['messages', 'reminders', 'add', 'msg-1', '--at', at]],
    ['messages', 'reminder-remove', { reminderId: 'rem_1' }, ['messages', 'reminders', 'remove', 'rem_1']],
    ['messages', 'voice-cancel', { jobId: 'job_1' }, ['messages', 'voice', 'cancel', 'job_1']],
    ['messages', 'voice-retry', { id: 'job_2', reuseCompletedUpload: true },
      ['messages', 'voice', 'retry', 'job_2', '--reuse-completed-upload']],
    ['account-operations', 'cancel', { id: 'op_1' }, ['account-operations', 'cancel', 'op_1']],
  ] as const
  f.state.mode = 'read-only'
  for (const [name, action, payload, args] of queries) {
    assert.equal((await call(name, action, payload)).state, 'queued')
    assert.deepEqual(f.commands.at(-1), args)
  }
  for (const [name, action, payload] of writes) assert.equal((await call(name, action, payload)).status, 'denied')
  f.state.mode = 'danger-full-access'
  for (const [name, action, payload, args] of writes) {
    assert.equal((await call(name, action, payload)).state, 'queued')
    assert.deepEqual(f.commands.at(-1), args)
  }
  for (const [name, action, payload] of [
    ['messages', 'sync', { argv: ['--account', 'x'] }],
    ['messages', 'download', { ids: ['msg-1'], output: '/tmp/other' }],
    ['messages', 'translate', { id: 'msg-1', clear: true, to: 'en' }],
    ['messages', 'translate', { id: 'msg-1', to: '--server' }],
    ['messages', 'transfer-accept', { id: 'msg-1', token: 'PRIVATE' }],
    ['messages', 'reminder-add', { id: 'msg-1', at: '--token-stdin' }],
    ['media-jobs', 'cancel', { jobId: '--token-file' }],
    ['miniprogram', 'fetch', { appId: app_id, path: '/tmp/other' }],
    ['account-operations', 'cancel', { id: 'op_1', operationId: 'op_2' }],
    ['transfers', 'list', { direction: 'invalid' }], ['transfers', 'accept', { id: 'msg-1' }],
  ] as const) assert.equal((await call(name, action, payload)).status, 'denied')
  assert.equal(f.commands.length, queries.length + writes.length)
})
