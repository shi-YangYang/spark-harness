import assert from 'node:assert/strict'
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { registerProfile } from '../src/studio/wechat/profile.ts'
import { owner, privateFields, setup, storageKey } from './wechat-fixture.ts'

const avatar = 'wx_set_my_avatar'
const cover = 'wx_set_moments_cover'
const notes = 'wx_manage_favorites'
const download = 'wx_download_favorites'
const media = 'wx_get_favorite_media'
const get = 'wx_get_user_profile'
const update = 'wx_update_profile'
const remember = 'wx_remember'

test('wechat profile: local self only; keyed upserts survive concurrent changes and same-account relogin', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 123456 })
  const f = setup(t, true, registerProfile)
  f.sessionOf()!.isSelf = id => id === 'wxid_self'
  await f.start(owner('记下我的资料和偏好'))
  f.state.mode = 'read-only'
  assert.equal((await f.call(get, { wxid: 'wxid_other' })).status, 'denied')
  const empty = await f.call(get, { wxid: 'wxid_self' })
  assert.deepEqual(empty, { note: null, tags: [], profile: {}, updated_at: null, memories: [], memory_count: 0 })
  assert.equal((await f.call(remember, { content: '不可写' })).status, 'denied')
  f.state.mode = 'workspace-write'
  assert.equal((await f.call(update, { note: '不可写' })).status, 'denied')
  f.state.mode = 'danger-full-access'
  const [first] = await Promise.all([
    f.call(remember, { key: 'Tea', content: '绿茶' }),
    f.call(update, { note: '  本人  ', tags: ['设计', ' 设计 ', ''] }),
    f.call(update, { profile: { interests: ['写作', '阅读'], enabled: true } }),
    f.call(remember, { content: '无键的独立条目' }),
  ])
  assert.equal(first.memory_key, 'tea')
  assert.equal(first.created_at, 123456)
  t.mock.timers.tick(10)
  const edited = await f.call(remember, { key: 'tea', content: '红茶' })
  assert.deepEqual(edited, { ...first, content: '红茶', updated_at: 123466 })
  f.replaceWechat('b'.repeat(64))
  assert.equal((await f.call(get, {})).status, 'denied')
  await f.start()
  assert.deepEqual(await f.call(get, {}), empty)
  f.replaceWechat(storageKey)
  await f.start()
  const data = await f.call(get, {})
  assert.equal(data.note, '本人')
  assert.deepEqual(data.tags, ['设计'])
  assert.deepEqual(data.profile, { interests: ['写作', '阅读'], enabled: true })
  assert.equal(data.memory_count, 2)
  assert.deepEqual(data.memories[0], edited)
  assert.equal(data.memories[1].content, '无键的独立条目')
  const cleared = await f.call(update, { note: '', tags: [], profile: {} })
  assert.deepEqual(cleared, { note: null, tags: [], profile: {}, updated_at: 123466 })
  const dir = join(f.account, 'profile')
  assert.deepEqual(readdirSync(dir), ['self.json'])
  const saved = join(dir, 'self.json')
  if (process.platform !== 'win32') assert.equal(statSync(saved).mode & 0o777, 0o600)
  assert.doesNotMatch(readFileSync(saved, 'utf8'), /wxid_|绿茶|不可写/)
  assert.deepEqual(f.commands, [])
  assert.deepEqual(readdirSync(f.cwd), [])
})

test('wechat profile: credentials, paths, invalid fields and identity changes never reach persistence', async t => {
  const f = setup(t, true, registerProfile)
  await f.start()
  for (const [name, args] of [
    [update, {}], [update, { note: 'a'.repeat(2001) }], [update, { tags: ['a'.repeat(33)] }],
    [update, { profile: { data: '汉'.repeat(3000) } }], [update, { profile: { nested: [{ api_key: 'PRIVATE' }] } }],
    [update, { profile: { 密码: 'PRIVATE' } }], [update, { note: '/private/secret' }],
    [remember, { key: 'token', content: 'PRIVATE' }], [remember, { content: 'Bearer PRIVATE' }],
    [remember, { key: '../escape', content: 'private' }], [remember, { content: ' ' }],
  ] as const) {
    const result = await f.call(name, args)
    assert.equal(result.status, 'denied', JSON.stringify(args))
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
  }
  await assert.rejects(f.call(update, { wxid: 'other', note: '无权修改' }))
  f.sessionOf()!.verifyIdentity = async () => f.replaceWechat('b'.repeat(64))
  assert.equal((await f.call(remember, { content: '已换号' })).status, 'denied')
  assert.equal(existsSync(f.account), false)
  assert.deepEqual(f.commands, [])
})

test('wechat profile: linked account directories and shared profile files cannot redirect reads or writes', async t => {
  const f = setup(t, true, registerProfile)
  await f.start()
  const dir = join(f.account, 'profile')
  mkdirSync(dir, { recursive: true })
  const source = join(f.home, 'other.json')
  writeFileSync(source, '{"note":"PRIVATE"}')
  linkSync(source, join(dir, 'self.json'))
  assert.equal((await f.call(get, {})).status, 'denied')
  assert.equal((await f.call(update, { note: '覆盖' })).status, 'denied')
  assert.equal(readFileSync(source, 'utf8'), '{"note":"PRIVATE"}')
  const second = 'b'.repeat(64)
  symlinkSync(f.cwd, join(f.native, 'wechat', second), 'junction')
  f.replaceWechat(second)
  await f.start()
  assert.equal((await f.call(remember, { content: '越界' })).status, 'denied')
  assert.deepEqual(readdirSync(f.cwd), [])
})

test('wechat profile: validated snapshots reach native avatar, cover and mixed notes; uncertain edits never replay', async t => {
  const f = setup(t, true, registerProfile)
  await f.start()
  const path = 'photo.png'
  const original = join(f.cwd, path)
  for (const name of [path, 'clip.mp4', 'doc.txt']) writeFileSync(join(f.cwd, name), name)
  const snapshots: string[] = []
  f.state.respond = args => {
    if (args[0] === 'me') {
      snapshots.push(readFileSync(args[3], 'utf8'))
      return { avatarAvailable: true, cover: { available: true }, username: 'PRIVATE', ...privateFields }
    }
    for (const option of ['--image', '--video', '--file']) {
      if (args.includes(option)) snapshots.push(readFileSync(args[args.indexOf(option) + 1], 'utf8'))
    }
    return { id: 7, outcome: 'applied', profileError: 'PRIVATE', ...privateFields }
  }
  const image = { path, idempotency_key: 'avatar1' }
  assert.deepEqual(await f.call(avatar, image), { avatarAvailable: true })
  assert.equal((await f.call(avatar, image)).status, 'denied')
  assert.deepEqual(await f.call(cover, { path, offset: -0.5 }), { coverAvailable: true })
  const added = await f.call(notes, { action: 'add-note', note: '多媒体', images: [path], videos: ['clip.mp4'],
    files: ['doc.txt'], from_messages: ['msg-1'], wait: 20, idempotency_key: 'note1' })
  assert.deepEqual(added, { id: 7, outcome: 'applied', profile_sync_pending: true })
  assert.deepEqual(snapshots, [path, path, path, 'clip.mp4', 'doc.txt'])
  assert.deepEqual(f.commands[0], ['me', 'avatar', 'set', f.commands[0][3]])
  assert.deepEqual(f.commands[1], ['me', 'cover', 'set', f.commands[1][3], '--offset', '-0.5'])
  const add = f.commands[2]
  assert.deepEqual(add, ['favorites', 'add', '--note=多媒体', '--image', add[4], '--video', add[6], '--file', add[8],
    '--from-message', 'msg-1'])
  for (const file of [f.commands[0][3], f.commands[1][3], add[4], add[6], add[8]]) {
    assert.equal(dirname(dirname(file)), f.directory)
    assert.equal(existsSync(file), false)
  }
  const edit = { action: 'edit-note', id: '7', note: '', keep: ['item_1'] }
  f.state.respond = () => ({ id: 7, outcome: 'conflict_copy', conflictCopyId: 8 })
  const copy = await f.call(notes, edit)
  assert.equal(copy.outcome, 'conflict_copy')
  assert.equal(copy.conflictCopyId, 8)
  assert.deepEqual(f.commands[3], ['favorites', 'set', '7', '--note=', '--keep', 'item_1'])
  f.state.respond = () => ({ id: 7, outcome: 'unconfirmed', errorMessage: 'PRIVATE' })
  const lost = { ...edit, idempotency_key: 'edit1' }
  const result = await f.call(notes, lost)
  assert.equal(result.status, 'unknown')
  assert.equal(result.retryable, false)
  assert.equal((await f.call(notes, lost)).status, 'denied')
  f.state.beforeDispatch = () => writeFileSync(original, 'changed during identity check')
  assert.equal((await f.call(cover, { path })).status, 'denied')
  assert.equal(f.commands.length, 5)
  assert.deepEqual(readdirSync(f.directory), [])
})

test('wechat profile: wrong action fields, external sources and missing permissions are refused before wx', async t => {
  const f = setup(t, true, registerProfile)
  await f.start()
  for (const [name, args] of [
    [cover, { path: 'image.png', offset: 2 }], [avatar, { path: '../outside.png' }],
    [notes, { action: 'add-note', id: '1', note: '禁止' }], [notes, { action: 'add-note', keep: [], note: '禁止' }],
    [notes, { action: 'edit-note', note: '' }], [notes, { action: 'edit-note', id: '5' }],
    [notes, { action: 'add-note', from_messages: ['--token-file'] }],
    [notes, { action: 'add-note', images: ['/tmp/outside.png'] }], [notes, { action: 'add-note', files: ['.env'] }],
    [download, { ids: ['--server'] }], [download, { ids: ['4294967296'] }], [download, { ids: ['9'], wait: 301 }],
    [download, { ids: [] }], [media, { id: '9', item: '--output' }],
  ] as const) assert.equal((await f.call(name, args)).status, 'denied', JSON.stringify(args))
  await assert.rejects(f.call(media, { id: '3', output: '/tmp/file' }))
  f.state.mode = 'read-only'
  assert.equal((await f.call(avatar, { path: 'test.png' })).status, 'denied')
  assert.equal((await f.call(notes, { action: 'add-note', note: '不可写' })).status, 'denied')
  assert.equal((await f.call(media, { id: '5', export_to_workspace: true })).status, 'denied')
  assert.deepEqual(f.commands, [])
})

test('wechat profile: downloads honor dry runs, wait expiry, private storage, partial archives and explicit exports', async t => {
  const f = setup(t, true, registerProfile)
  await f.start()
  f.state.mode = 'read-only'
  const select = { ids: ['12', '8', '12'], standard: true, cached_only: true }
  const args = ['favorites', 'download', '12', '8', '--format', 'zip', '--standard', '--cached-only']
  f.state.respond = () => ({ summary: { files: 3 }, contentBase64: 'PRIVATE', ...privateFields })
  assert.deepEqual(await f.call(download, { ...select, dry_run: true }), { summary: { files: 3 }, dry_run: true })
  assert.deepEqual(f.commands[0], [...args, '--dry-run'])
  f.state.respond = () => ({ state: 'preparing', clientWaitExpired: true })
  assert.equal((await f.call(download, { ...select, wait: 0 })).retryable, false)
  assert.deepEqual(f.commands[1].slice(-2), ['--wait', '0'])
  assert.equal(existsSync(f.account), false)
  f.state.respond = command => {
    const output = command[command.indexOf('--output') + 1]
    if (command.includes('dir')) {
      mkdirSync(output)
      writeFileSync(join(output, 'a.txt'), 'item')
      return { state: 'ready', output }
    }
    writeFileSync(output, 'sample')
    return command.includes('download') ? { state: 'partial', packaging: 'zip', output, contentBytes: 6 }
      : { state: 'available', contentType: 'image/jpeg', output, byteLength: 6, ...privateFields }
  }
  const zip = await f.call(download, select)
  assert.equal(zip.status, 'partial')
  assert.match(zip.dsh_path, /\.zip$/)
  assert.equal(readFileSync(join(f.native, zip.dsh_path), 'utf8'), 'sample')
  assert.deepEqual(f.commands[2], [...args, '--output', f.commands[2][args.length + 1], '--wait', '60'])
  const picture = await f.call('wx_get_moments_cover', {})
  assert.match(picture.dsh_path, /\.jpg$/)
  assert.deepEqual(f.commands[3].slice(0, 4), ['me', 'cover', 'get', '--output'])
  assert.deepEqual(readdirSync(f.cwd), [])
  f.state.mode = 'workspace-write'
  const item = await f.call(media, { id: '12', item: 'data1', quality: 'original', cached_only: true, export_to_workspace: true })
  assert.deepEqual(f.commands[4].slice(0, -1),
    ['favorites', 'media', '12', '--item', 'data1', '--quality', 'original', '--cached-only', '--output'])
  assert.equal(readFileSync(join(f.cwd, item.file_path), 'utf8'), 'sample')
  assert.doesNotMatch(JSON.stringify(item), /PRIVATE/)
  const dir = await f.call(download, { ...select, format: 'dir', export_to_workspace: true })
  assert.equal(readFileSync(join(f.cwd, dir.files[0].file_path), 'utf8'), 'item')
  assert.deepEqual(readdirSync(f.directory), [])
})
