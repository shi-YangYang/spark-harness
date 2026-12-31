import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { test } from 'node:test'
import { chatDomains, registerChat } from '../src/studio/wechat/chat.ts'
import { message, privateFields, room, setup, target } from './wechat-fixture.ts'

const chats = 'wx_manage_chats'
const state = 'wx_set_chat_state'
const calls = 'wx_manage_calls'
const stickers = 'wx_manage_stickers'
const original = 'wx_download_sticker'
const pack = 'wx_download_sticker_pack'
const id = 'abcdef01'.repeat(4)
const pack_id = 'pack-1'
const sticker_id = id

test('wechat chat: list and find return the requested metadata; calls are inspection only', async t => {
  const f = setup(t, true, registerChat)
  f.state.mode = 'read-only'
  await f.start()
  f.state.respond = args => {
    if (args[0] === 'chats') return { items: [{ ...f.state.chat, folded: false, summary: 'PRIVATE' }], nextCursor: 'more' }
    if (args[1] === 'status') return { availability: { busy: false }, currentCall: null, ...privateFields }
    return { devices: [{ kind: 'input', name: '合成设备', default: true, id: 'PRIVATE' }], ...privateFields }
  }
  const page = await f.call(chats, { action: 'list', limit: 200, cursor: 'abc', folded: false, kind: 'group' })
  assert.deepEqual(page, { nextCursor: 'more', items: [{ id: room, displayName: '项目组', kind: 'group', folded: false }] })
  await f.call(chats, { action: 'find', query: '项目', kind: 'group' })
  assert.deepEqual(await f.call(calls, { action: 'status' }), { availability: { busy: false }, currentCall: null })
  assert.deepEqual(await f.call(calls, { action: 'devices' }), { devices: [{ kind: 'input', name: '合成设备', default: true }] })
  for (const [tool, args] of [
    [state, { ...target, action: 'read' }], [chats, { ...target, action: 'typing' }], [chats, { ...target, action: 'fold' }],
    [chats, { action: 'list', query: 'other' }], [chats, { action: 'find', query: '--account' }],
    [stickers, { action: 'prepare', file: 'img.png' }], [stickers, { action: 'packs-add', pack_id }],
    [original, { sticker_id, export_to_workspace: true }], [pack, { pack_id, export_to_workspace: true }],
  ] as const) assert.equal((await f.call(tool, args)).status, 'denied')
  await assert.rejects(f.call(calls, { action: 'dial' }))
  await assert.rejects(f.call(calls, { action: 'devices', token: 'PRIVATE' }))
  assert.deepEqual(f.commands, [
    ['chats', 'list', '--limit', '200', '--cursor', 'abc', '--kind', 'group', '--folded', 'false'],
    ['chats', 'find', '项目', '--kind', 'group'], ['calls', 'status'], ['calls', 'devices'],
  ])
})

test('wechat chat: use a fresh read version for the same chat, never replay or treat an uncertain change as confirmed', async t => {
  const f = setup(t, true, registerChat)
  await f.start()
  f.state.respond = args => {
    if (args[1] === 'get') return { id: room, readStateVersion: 'fresh-version' }
    if (args[1] === 'unread') return { threadId: room, markedUnread: true, remoteSync: 'failed', ...privateFields }
    return { threadId: room, state: 'completed', ...privateFields }
  }
  const read = await f.call(state, { ...target, action: 'read' })
  assert.deepEqual(read, { ...target, action: 'read', result: { threadId: room, state: 'completed' } })
  assert.equal((await f.call(state, { ...target, action: 'unread' })).status, 'partial')
  for (const action of ['mute', 'unmute', 'pin', 'unpin']) await f.call(state, { ...target, action })
  await f.call(chats, { ...target, action: 'typing', mode: 'recording' })
  await f.call(chats, { ...target, action: 'typing', stop: true })
  await f.call(chats, { ...target, action: 'fold' })
  await f.call(chats, { ...target, action: 'unfold' })
  assert.equal((await f.call(chats, { ...target, action: 'typing', mode: 'typing', stop: true })).status, 'denied')
  for (const reply of [{ id: 'other', readStateVersion: 'wrong' }, { id: room }, { id: room, readStateVersion: '--server' }]) {
    f.state.respond = () => reply
    assert.equal((await f.call(state, { ...target, action: 'read' })).status, 'denied')
  }
  f.state.respond = () => { throw new Error('PRIVATE') }
  const callId = 'lost'
  const lost = await f.call(state, { ...target, action: 'mute' }, { callId })
  assert.equal(lost.status, 'unknown')
  assert.equal(lost.retryable, false)
  assert.doesNotMatch(JSON.stringify(lost), /PRIVATE/)
  assert.equal((await f.call(state, { ...target, action: 'mute' }, { callId })).status, 'denied')
  assert.deepEqual(f.commands, [
    ['chats', 'get', room], ['chats', 'read', room, '--expected-version', 'fresh-version'], ['chats', 'unread', room],
    ...['mute', 'unmute', 'pin', 'unpin'].map(action => ['chats', action, room, '--wait', '15']),
    ['chats', 'typing', room, '--mode', 'recording'], ['chats', 'typing', room, '--stop'],
    ['chats', 'fold', room, '--wait', '30'], ['chats', 'unfold', room, '--wait', '30'],
    ...Array(3).fill(['chats', 'get', room]), ['chats', 'mute', room, '--wait', '15'],
  ])
})

test('wechat stickers: directories, placements and membership use the specific CLI subcommands and wait options', async t => {
  const f = setup(t, true, registerChat)
  await f.start()
  f.state.mode = 'read-only'
  f.state.respond = () => ({ items: [{ id, caption: '表情', ...privateFields }, { id: 'id2' }], ...privateFields })
  assert.deepEqual(await f.call('wx_list_stickers', { limit: 1 }), { total: 2, items: [{ id, caption: '表情' }] })
  for (const [request, args] of [
    [{ action: 'list' }, ['list']], [{ action: 'show', id }, ['show', id]],
    [{ action: 'packs-list' }, ['packs', 'list']],
    [{ action: 'packs-browse', cursor: 'cursor' }, ['packs', 'browse', '--cursor', 'cursor']],
    [{ action: 'packs-show', id: pack_id }, ['packs', 'show', pack_id]],
    [{ action: 'packs-items', pack_id, language: 'zh_CN' }, ['packs', 'items', pack_id, '--language', 'zh_CN']],
  ] as const) {
    assert.doesNotMatch(JSON.stringify(await f.call(stickers, request)), /PRIVATE/)
    assert.deepEqual(f.commands.at(-1), ['stickers', ...args])
  }
  f.state.mode = 'danger-full-access'
  f.state.respond = () => ({ state: 'queued', ...privateFields })
  for (const [request, args] of [
    [{ action: 'move', id, after: 'other' }, ['move', id, '--after', 'other']],
    [{ action: 'move', id, first: true }, ['move', id, '--first']],
    [{ action: 'move', id, last: true }, ['move', id, '--last']],
    [{ action: 'sync', scope: 'added' }, ['sync', '--scope', 'added']],
    [{ action: 'add', prepared: 'job_1' }, ['add', '--prepared', 'job_1']],
    [{ action: 'remove', id }, ['remove', id]],
    [{ action: 'packs-add', pack_id }, ['packs', 'add', pack_id]],
    [{ action: 'packs-remove', pack_id }, ['packs', 'remove', pack_id]],
  ] as const) {
    const key = 'key-' + f.commands.length
    assert.deepEqual(await f.call(stickers, { ...request, wait: 0, idempotency_key: key }), { state: 'queued' })
    assert.deepEqual(f.commands.at(-1), ['stickers', ...args, '--idempotency-key', key, '--wait', '0'])
  }
  const count = f.commands.length
  for (const request of [
    { action: 'move', id }, { action: 'move', id, first: true, last: true }, { action: 'list', wait: 0 },
    { action: 'show', id: '--help' }, { action: 'packs-add', pack_id, id }, { action: 'packs-add', pack_id, wait: 301 },
    { action: 'add', message_id: 'msg-1' }, { action: 'add', prepared: id, asset_id: 'a', message_id: 'm' },
    { action: 'add', prepared: id, file: 'other.jpg' }, { action: 'add', prepared: id, fps: 10 },
    { action: 'prepare', file: '/tmp/forbidden.gif' }, { action: 'prepare', file: '../other.gif' },
  ]) assert.equal((await f.call(stickers, request)).status, 'denied')
  assert.equal(f.commands.length, count)
})

test('wechat stickers: workspace sources are guarded snapshots; get_media supplies only matching original references', async t => {
  const f = setup(t, true, registerChat)
  await f.start()
  const seen: string[] = []
  f.state.respond = args => {
    if (args[0] !== 'stickers') return
    if (args[2] !== '--message') seen.push(readFileSync(args[2], 'utf8'))
    return { id: 'job_1', state: 'available', output: args[2], ...privateFields }
  }
  for (const [action, file] of [['prepare', 'clip.mov'], ['add', 'smile.gif']]) {
    writeFileSync(join(f.cwd, file), file)
    const reply = await f.call(stickers, { action, file, fit: true, fps: 10, max_edge: 240, idempotency_key: file })
    assert.deepEqual(reply, { id: 'job_1', state: 'available' })
    const staged = f.commands.at(-1)![2]
    assert.equal(dirname(dirname(staged)), f.directory)
    assert.equal(existsSync(staged), false)
    assert.deepEqual(f.commands.at(-1), ['stickers', action, staged, '--fit', '--max-edge', '240', '--fps', '10',
      '--idempotency-key', file, '--wait', '30'])
  }
  assert.deepEqual(seen, ['clip.mov', 'smile.gif'])
  f.state.beforeDispatch = () => writeFileSync(join(f.cwd, 'smile.gif'), 'changed')
  assert.equal((await f.call(stickers, { action: 'prepare', file: 'smile.gif' })).status, 'denied')
  assert.equal(f.commands.length, 2)
  f.state.beforeDispatch = undefined
  f.state.message.type = 47
  const asset = { kind: 'sticker', variant: 'original', id: 'asset_1', messageId: message.message_id }
  f.state.mediaOverrides = asset
  const { message_id, asset_id } = await f.call('wx_get_media', message)
  assert.equal(message_id, message.message_id)
  assert.equal(asset_id, asset.id)
  await f.call(stickers, { action: 'add', message_id, asset_id, idempotency_key: 'save-message' })
  assert.deepEqual(f.commands.at(-1), ['stickers', 'add', '--message', message_id, '--asset', asset_id,
    '--idempotency-key', 'save-message', '--wait', '30'])
  for (const override of [{ id: '--server' }, { messageId: 'other' }, { variant: 'thumbnail' }, { kind: 'image' }]) {
    f.state.mediaOverrides = { ...asset, ...override }
    assert.equal((await f.call('wx_get_media', message)).asset_id, undefined)
  }
  f.state.message.type = 3
  f.state.mediaOverrides = asset
  assert.equal((await f.call('wx_get_media', message)).asset_id, undefined)
})

test('wechat stickers: real-format save targets, previews, native resume and an explicit directory export', async t => {
  const f = setup(t, true, registerChat)
  await f.start()
  f.state.mode = 'read-only'
  f.state.respond = args => {
    if (args[1] === 'show') return { id, original: { contentType: 'image/x-wxgf', preview: { contentType: 'image/jpeg' } } }
    const output = args[args.indexOf('--output') + 1]
    if (args[1] === 'packs') {
      mkdirSync(output)
      writeFileSync(join(output, 'index.json'), '{}')
      writeFileSync(join(output, '001.gif'), 'GIF89a')
      return { packId: pack_id, items: [{ outcome: 'available' }, { outcome: 'failed' }] }
    }
    writeFileSync(output, 'fixture')
    return { state: 'available', output, contentBase64: 'PRIVATE', ...privateFields }
  }
  const preview = await f.call('wx_get_sticker_preview', { sticker_id })
  const prepared = await f.call('wx_get_prepared_sticker_preview', { prepared_id: 'job_1', contact_sheet: true })
  const file = await f.call(original, { sticker_id, resume: true })
  for (const [result, suffix] of [[preview, '.jpg'], [prepared, '.png'], [file, '.wxgf']] as const) {
    assert.equal(extname(result.dsh_path), suffix)
    assert.equal(readFileSync(join(f.native, result.dsh_path), 'utf8'), 'fixture')
    assert.equal(result.file_path, undefined)
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|fixture/)
  }
  assert.deepEqual(f.commands[1].slice(0, -1), ['stickers', 'preview', id, '--output'])
  assert.match(f.commands[1][4], /\.jpg$/)
  assert.deepEqual(f.commands[2].slice(0, -1), ['stickers', 'preview', '--prepared', 'job_1', '--contact-sheet', '--output'])
  assert.match(f.commands[2][6], /\.png$/)
  const download = f.commands[4]
  assert.match(download[4], /\.wxgf$/)
  assert.match(download[7], /^[a-f0-9]{64}$/)
  assert.deepEqual(download, ['stickers', 'download', id, '--output', download[4], '--resume',
    '--idempotency-key', download[7], '--wait', '60'])
  assert.deepEqual(readdirSync(f.cwd), [])
  f.state.mode = 'workspace-write'
  const bundle = await f.call(pack, { pack_id, resume: true, wait: 40, export_to_workspace: true })
  const exportArgs = f.commands[5]
  assert.deepEqual(exportArgs, ['stickers', 'packs', 'download', pack_id, '--output', exportArgs[5], '--resume',
    '--idempotency-key', exportArgs[8], '--wait', '40'])
  assert.equal(bundle.pack_id, pack_id)
  assert.equal(bundle.status, 'partial')
  assert.equal(bundle.bytes, 8)
  assert.equal(bundle.files.length, 2)
  assert.deepEqual(bundle.files.map((item: { name: string }) => item.name).sort(), ['001.gif', 'index.json'])
  for (const item of bundle.files) {
    assert.deepEqual(readFileSync(join(f.cwd, item.file_path)), readFileSync(join(f.native, item.dsh_path)))
    assert.equal(readFileSync(join(f.cwd, item.file_path), 'utf8'), item.name === 'index.json' ? '{}' : 'GIF89a')
  }
  f.state.respond = () => ({ id: 'job_3', state: 'queued', ...privateFields })
  assert.deepEqual(await f.call(pack, { pack_id, wait: 0 }), { pack_id, id: 'job_3', state: 'queued' })
  f.state.respond = () => ({ state: 'available' })
  assert.equal((await f.call(pack, { pack_id })).status, 'denied')
  assert.deepEqual(readdirSync(f.directory), [])
})

test('wechat stickers: uncached originals keep the real pending job without inventing a format or a save', async t => {
  const f = setup(t, true, registerChat)
  await f.start()
  f.state.mode = 'read-only'
  f.state.respond = args => args[1] === 'show' ? { id, original: { state: 'pending' } } :
    { id: 'job_1', state: 'queued', ...privateFields }
  assert.deepEqual(await f.call(original, { sticker_id }), { sticker_id, id: 'job_1', state: 'queued' })
  assert.deepEqual(f.commands.map(args => args.slice(0, 3)), [['stickers', 'show', id], ['stickers', 'download', id]])
  assert.equal(existsSync(f.account), false)
  assert.deepEqual(readdirSync(f.directory), [])
  assert.deepEqual(readdirSync(f.cwd), [])
})

test('wechat chat protocol: closed action payloads and guarded aliases, including video trim and detached jobs', async t => {
  const f = setup(t, true, kit => {
    for (const [name, domain] of Object.entries(chatDomains)) {
      kit.tool(p => domain.actions[p.action], 'test_' + name, '协议动作测试', {
        action: { type: 'string', required: true }, payload: { type: 'object', additionalProperties: true, required: true },
      }, (op, p) => domain.execute(kit, op, p.action, p.payload))
    }
  })
  await f.start()
  const call = (name: string, action: string, payload: object) => f.call('test_' + name, { action, payload })
  for (const [name, action, payload] of [
    ['stickers', 'download', { id, output: '/tmp/other' }], ['stickers', 'prepare', { filePath: 'clip.mp4', start: 1 }],
    ['stickers', 'prepare', { filePath: 'clip.mp4', file: 'other.mp4' }],
    ['stickers', 'add', { message: 'm', messageId: 'other', asset: 'a' }],
    ['chats', 'fold', { id: room, conversationId: 'other' }], ['chats', 'list', { argv: ['--server'] }],
    ['calls', 'devices', { token: 'PRIVATE' }], ['calls', 'monitor', {}],
  ] as const) assert.equal((await call(name, action, payload)).status, 'denied')
  f.state.mode = 'workspace-write'
  assert.equal((await call('stickers', 'sync', {})).status, 'denied')
  assert.equal(f.commands.length, 0)
  f.state.mode = 'danger-full-access'
  f.state.respond = () => ({ id: 'job_2', state: 'queued' })
  writeFileSync(join(f.cwd, 'clip.mp4'), 'clip')
  await call('stickers', 'prepare', { filePath: 'clip.mp4', start: 1.2, duration: 3, idempotencyKey: 'k1', detach: true })
  await call('stickers', 'add', { message: 'm', asset: 'a', idempotencyKey: 'k2' })
  await call('chats', 'fold', { id: room, detach: true })
  assert.deepEqual(f.commands, [
    ['stickers', 'prepare', f.commands[0][2], '--start', '1.2', '--duration', '3', '--idempotency-key', 'k1', '--detach'],
    ['stickers', 'add', '--message', 'm', '--asset', 'a', '--idempotency-key', 'k2', '--wait', '30'],
    ['chats', 'fold', room, '--detach'],
  ])
})
