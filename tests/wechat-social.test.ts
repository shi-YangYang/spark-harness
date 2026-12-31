import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { registerSocial } from '../src/studio/wechat/social.ts'
import { privateFields, room, setup } from './wechat-fixture.ts'

const user = 'wxid_one'
const other = 'wxid_two'
const request = 'fr_example'
const moment = '18300000000000000001'
const ok = { state: 'succeeded', ...privateFields }

test('微信社交工具保留名单快捷查询，按动作和实际权限查询或变更', async t => {
  const f = setup(t, true, registerSocial)
  f.state.mode = 'read-only'
  await f.start()
  const capabilities = await f.call('wx_social_capabilities', {})
  assert.equal(capabilities.friendRequestRemoteReject, true)
  assert.equal(capabilities.friendRequestRemoteCancel, false)
  assert.equal(capabilities.actions.moments['notices-read'], 'write')
  assert.equal(capabilities.actions.groups['members-list'], 'query')
  assert.equal(capabilities.events.includes('friend_request.updated'), true)
  assert.deepEqual(await f.call('wx_groups', { search: '项目', limit: 1 }), [{ conversation_id: room, name: '项目组' }])
  f.state.listed = [{ id: user, remark: '一号', ...privateFields }]
  assert.deepEqual(await f.call('wx_contacts', {}), [{ conversation_id: user, name: '一号', name_is_remark: true }])
  assert.deepEqual(f.commands, [['groups', 'find', '项目'], ['contacts', 'list', '--limit', '20']])
  f.state.respond = () => ({ items: [{ id: user, ...privateFields }], nextCursor: 'n-2', ...privateFields })
  for (const [name, action, payload, expected] of [
    ['contacts', 'list', { limit: 3, cursor: 'next' }, ['contacts', 'list', '--limit', '3', '--cursor', 'next']],
    ['groups', 'list', { search: '项目' }, ['groups', 'find', '项目']],
    ['contacts', 'lookup', { ids: [user, other] }, ['contacts', 'lookup', user, other]],
    ['contact_labels', 'refresh', {}, ['contacts', 'labels', 'refresh', '--wait', '30']],
    ['groups', 'members-list', { id: room, search: '林', cursor: 'n-1', limit: 1 },
      ['groups', 'members', 'list', room, '--limit', '1', '--search', '林', '--cursor', 'n-1']],
    ['groups', 'members-get', { id: room, member: user }, ['groups', 'members', 'get', room, user]],
    ['friend_requests', 'list', { direction: 'incoming', actionable: true, limit: 2 },
      ['contacts', 'requests', 'list', '--direction', 'incoming', '--actionable', '--limit', '2']],
    ['moments', 'notices', { unread: true }, ['moments', 'notices', '--limit', '20', '--unread']],
    ['moments', 'list', { author: user, pinned: true, refresh: true, before: moment },
      ['moments', 'list', '--limit', '20', '--author', user, '--before', moment, '--refresh', '--pinned']],
  ] as const) {
    const result = await f.call('wx_' + name, { action, payload })
    assert.deepEqual(result, { items: [{ id: user }], nextCursor: 'n-2' })
    assert.deepEqual(f.commands.at(-1), expected)
  }
  const before = f.commands.length
  f.state.mode = 'workspace-write'
  for (const [name, action, payload] of [
    ['contacts', 'remove', { id: user }], ['contact_labels', 'delete', { id: 5 }],
    ['friend_requests', 'accept', { id: request, expectedVersion: 'v' }], ['groups', 'leave', { id: room }],
    ['moments', 'read', {}], ['moments', 'notices-read', {}], ['moments', 'like', { id: moment }],
  ] as const) {
    assert.equal((await f.call('wx_' + name, { action, payload })).status, 'denied')
  }
  assert.equal(f.commands.length, before)
})

test('好友请求只用在线查找返回的 recipientRef 和申请版本；远端拒绝不降级成本地删除', async t => {
  const f = setup(t, true, registerSocial)
  await f.start()
  const ref = 'R'.repeat(1300)
  const version = 'v-current'
  f.state.respond = args => {
    if (args[1] === 'search') return { recipientRef: ref, ...privateFields }
    if (args[2] === 'get') return { id: request, version, ...privateFields }
    return { ...ok, result: { remoteOutcome: 'accepted' } }
  }
  const { recipientRef } = await f.call('wx_contacts', { action: 'search', payload: { query: 'external@openim', group: room } })
  assert.equal(recipientRef, ref)
  assert.deepEqual(f.commands.at(-1), ['contacts', 'search', 'external@openim', '--group', room])
  const call = (action: string, payload: object) => f.call('wx_friend_requests', { action, payload })
  await call('send', { recipientRef, message: '你好', chatsOnly: false, hideMyPosts: true, idempotencyKey: 'once' })
  assert.deepEqual(f.commands.at(-1), ['contacts', 'requests', 'send', ref, '--message', '你好', '--chats-only', 'false',
    '--hide-my-posts', 'true', '--idempotency-key', 'once', '--wait', '30'])
  const row = await call('get', { id: request })
  assert.deepEqual(row, { id: request, version })
  const checked = { id: row.id, expectedVersion: row.version }
  await call('accept', { ...checked, hideTheirPosts: false })
  assert.deepEqual(f.commands.at(-1)?.slice(0, 8), ['contacts', 'requests', 'accept', request, '--expected-version', version,
    '--hide-their-posts', 'false'])
  const rejected = await call('reject', checked)
  assert.equal(rejected.remoteRejected, true)
  assert.deepEqual(f.commands.at(-1)?.slice(0, 6), ['contacts', 'requests', 'reject', request, '--expected-version', version])
  for (const action of ['cancel', 'ignore']) {
    const result = await call(action, checked)
    assert.equal(result.localOnly, true)
    assert.equal(result.remoteApplied, false)
    assert.deepEqual(f.commands.at(-1), ['contacts', 'requests', 'delete', request, '--expected-version', version])
  }
  f.state.respond = () => ({ state: 'running', result: { remoteOutcome: 'unknown' } })
  assert.equal((await call('reject', checked)).status, 'unknown')
  f.state.respond = () => { throw new Error('PRIVATE') }
  assert.equal((await call('reject', checked)).status, 'unknown')
  assert.equal(f.commands.filter(args => args[2] === 'delete').length, 2)
  assert.equal((await call('reject', { id: request })).status, 'denied')
  assert.equal((await call('send', { id: user, message: '测试' })).status, 'denied')
  assert.equal(f.commands.length, 9)
})

test('社交管理使用有名命令，联系人单类设置和群成员、公告、置顶的命令边界一致', async t => {
  const f = setup(t, true, registerSocial)
  await f.start()
  f.state.respond = () => ok
  for (const [name, action, payload, expected] of [
    ['contacts', 'set', { wxid: user, chatsOnly: false, hideTheirPosts: true },
      ['contacts', 'set', user, '--chats-only', 'false', '--hide-their-posts', 'true', '--wait', '30']],
    ['contacts', 'set', { id: user, starred: false }, ['contacts', 'set', user, '--starred', 'false', '--wait', '30']],
    ['contacts', 'set', { id: user, labels: [4, 8] }, ['contacts', 'set', user, '--labels', '4,8', '--wait', '30']],
    ['contact_labels', 'rename', { id: 4, name: '同事' }, ['contacts', 'labels', 'rename', '4', '同事', '--wait', '25']],
    ['groups', 'create', { members: [user, other], name: '群', idempotency_key: 'add' },
      ['groups', 'create', user, other, '--name', '群', '--idempotency-key', 'add', '--wait', '45']],
    ['groups', 'members-add', { id: room, members: user, idempotencyKey: 'join' },
      ['groups', 'members', 'add', room, user, '--idempotency-key', 'join', '--wait', '45']],
    ['groups', 'admins-remove', { id: room, wxid: other }, ['groups', 'admins', 'remove', room, other]],
    ['groups', 'remark', { id: room, clear: true }, ['groups', 'remark', room, '--clear', '--wait', '25']],
    ['groups', 'announce', { id: room, text: '公告', idempotencyKey: 'notice' },
      ['groups', 'announce', room, '公告', '--idempotency-key', 'notice', '--wait', '30']],
    ['groups', 'pins-add', { id: room, messageId: 'msg1', replaceEarliest: true },
      ['groups', 'pins', 'add', room, 'msg1', '--replace-earliest']],
    ['groups', 'pins-remove', { id: room, pinId: 4 }, ['groups', 'pins', 'remove', room, '4']],
    ['groups', 'pins-remove', { id: room, pinId: '4294967295' }, ['groups', 'pins', 'remove', room, '4294967295']],
    ['moments', 'notices-read', {}, ['moments', 'notices', 'read']],
    ['moments', 'comment', { id: moment, text: '你好', replyTo: 'c1', idempotencyKey: 'comment' },
      ['moments', 'comment', moment, '你好', '--reply-to', 'c1', '--idempotency-key', 'comment', '--wait', '45']],
  ] as const) {
    assert.deepEqual(await f.call('wx_' + name, { action, payload }), { state: 'succeeded' })
    assert.deepEqual(f.commands.at(-1), expected)
  }
  const before = f.commands.length
  for (const [name, action, payload] of [
    ['contacts', 'set', { id: user, starred: true, remark: '不合并' }], ['contacts', 'set', { id: user, blocked: 'false' }],
    ['contacts', 'get', { id: user, accountId: 'other' }], ['contacts', 'lookup', { ids: [user, other, user] }],
    ['groups', 'create', { members: [user] }], ['groups', 'members-remove', { id: room, members: ['--account'] }],
    ['groups', 'pins-remove', { id: room, pinId: 'msg1' }], ['groups', 'pins-remove', { id: room, pinId: '4294967296' }],
    ['groups', 'announce', { id: room, text: '--server=OTHER' }], ['groups', 'leave', { id: room, args: ['--detach'] }],
    ['moments', 'post', { text: '内容', onlyMe: true, mentions: [user] }], ['moments', 'download', { ids: ['--help'] }],
  ] as const) {
    assert.equal((await f.call('wx_' + name, { action, payload })).status, 'denied')
  }
  await assert.rejects(f.call('wx_groups', { action: 'constructor' }))
  assert.equal(f.commands.length, before)
})

test('朋友圈发布和联系人备注图片仅用工作区快照，卡片用私有 JSON，文件被替换时停止', async t => {
  const f = setup(t, true, registerSocial)
  await f.start()
  const image = join(f.cwd, '调研.png')
  writeFileSync(image, 'photo')
  const post = (payload: object) => f.call('wx_moments', { action: 'post', payload })
  const staged: string[] = []
  f.state.respond = args => {
    args.forEach((arg, i) => {
      if (['--card', '--image', '--remark-image', '--cover'].includes(arg)) staged.push(readFileSync(args[i + 1], 'utf8'))
    })
    return ok
  }
  await f.call('wx_contacts', { action: 'set', payload: { id: user, remarkImageMediaPath: '调研.png' } })
  const card = { kind: 'link', title: '项目', url: 'https://example.test/page' }
  await post({ card, cover: '调研.png' })
  await post({ text: '两张', images: ['调研.png', '调研.png'], visibleTo: [user], visibleToLabels: [4], mentions: [user] })
  assert.deepEqual(staged, ['photo', 'photo', JSON.stringify(card), 'photo', 'photo'])
  assert.deepEqual(f.commands.at(-1)?.slice(0, 10), ['moments', 'post', '--text', '两张', '--visible-to', user, '--visible-to-label', '4', '--mention', user])
  assert.equal(f.commands.some(args => args.includes(image)), false)
  for (const args of f.commands) {
    for (const path of args.filter(arg => arg.startsWith(f.directory))) assert.equal(existsSync(path), false)
  }
  await post({ images: ['../调研.png'] })
  await post({ card: 'other.json' })
  await post({ link: card.url, title: '测试', cover: '/tmp/input.png' })
  f.state.beforeDispatch = () => writeFileSync(image, 'changed')
  await post({ images: ['调研.png'] })
  assert.equal(f.commands.length, 3)
  assert.deepEqual(readdirSync(f.directory), [])
})

test('头像、群二维码、备注图和朋友圈媒体共用私存与导出，预览无落盘，单文件不冒充压缩包', async t => {
  const f = setup(t, true, registerSocial)
  f.state.mode = 'read-only'
  await f.start()
  let cached = false
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  f.state.respond = args => {
    if (args[1] === 'avatar' && args[0] === 'contacts' && !cached) {
      if (!args.includes('--refresh')) throw new Error('cache miss')
      cached = true
      return ok
    }
    if (args.includes('--dry-run')) return { summary: { totalItems: 2 }, ...privateFields }
    const output = args[args.indexOf('--output') + 1]
    if (args.includes('dir')) {
      mkdirSync(join(output, 'post'), { recursive: true })
      writeFileSync(join(output, 'post', 'a.png'), png)
      return { output, state: 'partial', summary: { failedItems: 1 } }
    }
    writeFileSync(output, png)
    return { output, byteLength: png.length, mediaType: 'image/png', packaging: 'single_file', ...privateFields }
  }
  for (const [name, args, prefix] of [
    ['wx_get_avatar', { target: user }, ['contacts', 'avatar', user]],
    ['wx_get_avatar', { target: room, kind: 'group' }, ['contacts', 'avatar', room]],
    ['wx_get_avatar', { kind: 'self' }, ['me', 'avatar', 'get']],
    ['wx_get_group_qr', { group_id: room }, ['groups', 'qr-code', room]],
    ['wx_get_remark_image', { contact_id: user }, ['contacts', 'remark-image', '--output']],
    ['wx_get_moment_media', { id: moment, index: 1, thumb: true }, ['moments', 'media', moment, '1']],
    ['wx_download_moments', { ids: [moment] }, ['moments', 'download', moment]],
  ] as const) {
    const saved = await f.call(name, args)
    assert.equal(saved.file_path, undefined)
    assert.match(saved.dsh_path, /\.png$/)
    assert.deepEqual(readFileSync(join(f.native, saved.dsh_path)), png)
    assert.deepEqual(f.commands.at(-1)?.slice(0, prefix.length), prefix)
  }
  assert.equal(f.commands.filter(args => args.includes('--refresh')).length, 1)
  const preview = await f.call('wx_download_moments', { ids: [moment], dry_run: true })
  assert.deepEqual(preview, { dry_run: true, summary: { totalItems: 2 } })
  assert.deepEqual(f.commands.at(-1), ['moments', 'download', moment, '--format', 'zip', '--dry-run'])
  const qr = { action: 'qr-code', payload: { id: room }, export_to_workspace: true }
  assert.equal((await f.call('wx_groups', qr)).status, 'denied')
  assert.deepEqual(readdirSync(f.cwd), [])
  f.state.mode = 'workspace-write'
  const result = await f.call('wx_groups', qr)
  assert.deepEqual(readFileSync(join(f.cwd, result.file_path)), png)
  const bundle = await f.call('wx_moments', { action: 'download', payload: { ids: [moment], format: 'dir' }, export_to_workspace: true })
  assert.equal(bundle.status, 'partial')
  assert.equal(bundle.summary.failedItems, 1)
  assert.deepEqual(readFileSync(join(f.cwd, bundle.files[0].file_path)), png)
  assert.deepEqual(readdirSync(f.directory), [])
})
