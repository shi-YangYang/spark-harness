import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { profileDomains } from '../src/studio/wechat/profile.ts'
import { privateFields, setup } from './wechat-fixture.ts'

async function fixture(t: TestContext) {
  const f = setup(t, true, kit => {
    for (const [name, domain] of Object.entries(profileDomains)) {
      kit.tool(p => domain.actions[p.action], 'test_' + name, '协议域测试', {
        action: { type: 'string', required: true }, payload: { type: 'object', additionalProperties: true, required: true },
        export_to_workspace: { type: 'boolean' },
      }, (op, p) => domain.execute(kit, op, p.action, p.payload))
    }
  })
  await f.start()
  return {
    ...f,
    me: (action: string, payload = {}, export_to_workspace = false) => f.call('test_me', { action, payload, export_to_workspace }),
    favorites: (action: string, payload = {}) => f.call('test_favorites', { action, payload }),
  }
}

test('wechat profile protocol: me reads and mutations use distinct permissions and fixed CLI options', async t => {
  const f = await fixture(t)
  f.state.respond = args => {
    if (args.includes('--output')) {
      const output = args[args.indexOf('--output') + 1]
      writeFileSync(output, 'png')
      return { output, contentType: 'image/png', byteLength: 3, reset: args.includes('reset'),
        style: args.includes('--style=colorful') ? 'colorful' : 'classic', url: 'PRIVATE' }
    }
    return { nickname: '本人', username: 'PRIVATE', avatarAvailable: true, ...privateFields }
  }
  f.state.mode = 'read-only'
  assert.deepEqual(await f.me('get', { refresh: true }), { nickname: '本人', avatarAvailable: true })
  assert.deepEqual(f.commands[0], ['me', 'get', '--refresh'])
  const image = await f.me('avatar-get')
  assert.match(image.dsh_path, /\.png$/)
  assert.deepEqual(f.commands[1].slice(0, -1), ['me', 'avatar', 'get', '--output'])
  const code = await f.me('qr')
  assert.match(code.dsh_path, /\.png$/)
  assert.equal(code.reset, false)
  assert.doesNotMatch(JSON.stringify(code), /PRIVATE/)
  assert.deepEqual(f.commands[2].slice(0, -1), ['me', 'qr-code', '--style=classic', '--output'])
  assert.equal((await f.me('qr-reset')).status, 'denied')
  assert.equal((await f.me('set', { nickname: '昵称' })).status, 'denied')
  f.state.mode = 'workspace-write'
  const exported = await f.me('qr', { style: 'colorful' }, true)
  assert.equal(readFileSync(join(f.cwd, exported.file_path), 'utf8'), 'png')
  f.state.mode = 'danger-full-access'
  const reset = await f.me('qr-reset', { style: 'colorful', idempotencyKey: 'qr1' })
  assert.equal(reset.reset, true)
  assert.deepEqual(f.commands[4].slice(0, -1), ['me', 'qr-code', 'reset', '--style=colorful', '--output'])
  await f.me('set', { nickname: '本人', gender: 'male', country: 'CN', province: '广东', city: '深圳', clearSignature: true })
  assert.deepEqual(f.commands[5], ['me', 'set', '--nickname=本人', '--gender=male', '--country=CN', '--province=广东',
    '--city=深圳', '--clear-signature'])
  await f.me('set', { signature: '周末好', clearRegion: true })
  assert.deepEqual(f.commands[6], ['me', 'set', '--signature=周末好', '--clear-region'])
  writeFileSync(join(f.cwd, 'avatar.png'), 'image')
  assert.equal((await f.me('avatar-set', { filePath: 'avatar.png' })).avatarAvailable, true)
  for (const [action, payload] of [
    ['set', {}], ['set', { clearSignature: true, signature: '冲突' }], ['set', { clearRegion: true, province: '广东' }],
    ['get', { token: 'PRIVATE' }], ['qr-reset', { output: '/tmp/other' }], ['qr', { style: '--account' }],
    ['avatar-set', { path: 'avatar.png', offset: 0 }], ['cover-set', { mediaPath: 'avatar.png', offset: 0, clearOffset: true }],
  ] as const) assert.equal((await f.me(action, payload)).status, 'denied')
  assert.equal(f.commands.length, 8)
})

test('wechat profile protocol: favorites reads, note aliases, tags, stars and removal bind only their declared fields', async t => {
  const f = await fixture(t)
  f.state.respond = () => ({ id: 23, outcome: 'applied', ...privateFields })
  f.state.mode = 'read-only'
  for (const [action, payload, args] of [
    ['list', { type: 'link', tag: '参考', limit: 200, cursor: 'next' },
      ['list', '--limit', '200', '--type', 'link', '--tag', '参考', '--cursor', 'next']],
    ['get', { id: 23 }, ['get', '23']], ['article', { id: '23' }, ['article', '23']],
    ['tags', {}, ['tags', 'list']], ['download', { favoriteId: 23, dryRun: true }, ['download', '23', '--format', 'zip', '--dry-run']],
  ] as const) {
    const result = await f.favorites(action, payload)
    assert.equal(result.id, 23)
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
    assert.deepEqual(f.commands.at(-1), ['favorites', ...args])
  }
  const changes = [
    ['add-text', { text: '正文' }, ['add', '--text=正文']],
    ['add-message', { messageId: 'msg_id' }, ['add', 'msg_id']],
    ['add-note', { text: '笔记', messageIds: ['m1', 'm2'] }, ['add', '--note=笔记', '--from-message', 'm1', '--from-message', 'm2']],
    ['edit-note', { favoriteId: 23, keep: ['data1'] }, ['set', '23', '--keep', 'data1']],
    ['tags-rename', { tagId: '23', name: '新名称' }, ['tags', 'rename', '23', '新名称']],
    ['tags-remove', { id: '23' }, ['tags', 'remove', '23']], ['remove', { id: '23' }, ['remove', '23']],
  ] as const
  for (const [action, payload] of changes) assert.equal((await f.favorites(action, payload)).status, 'denied')
  assert.equal(f.commands.length, 5)
  f.state.mode = 'danger-full-access'
  for (const [action, payload, args] of changes) {
    assert.deepEqual(await f.favorites(action, payload), { id: 23, outcome: 'applied' })
    assert.deepEqual(f.commands.at(-1), ['favorites', ...args])
  }
  f.state.respond = () => ({ id: 23, starred: false, tags: [], ...privateFields })
  assert.deepEqual(await f.favorites('star', { id: 23, starred: false }), { id: 23, starred: false })
  assert.deepEqual(f.commands.at(-1), ['favorites', 'set', '23', '--starred=false'])
  const tags = [{ action: 'add', name: '旅行', outcome: 'applied' }, { action: 'remove', name: '暂存', outcome: 'applied' }]
  f.state.respond = () => ({ id: 23, tags, ...privateFields })
  assert.deepEqual(await f.favorites('set-tags', { id: 23, addTags: ['旅行'], removeTags: ['暂存'] }), { id: 23, tags })
  assert.deepEqual(f.commands.at(-1), ['favorites', 'set', '23', '--add-tag=旅行', '--remove-tag=暂存'])
  const count = f.commands.length
  for (const [action, payload] of [
    ['article', { id: 'https://example.org/' }], ['list', { limit: 201 }], ['get', { id: '5', server: 'PRIVATE' }],
    ['media', { id: 23, path: '/tmp/other' }], ['add-message', { id: '--token-file' }],
    ['star', { id: 23, starred: 'false' }], ['set-tags', { id: 23 }], ['tags-remove', { tagId: 7, id: 23 }],
    ['remove', { ids: [23, 'invalid'] }], ['add-note', { note: 'test', argv: ['--config'] }],
  ] as const) assert.equal((await f.favorites(action, payload)).status, 'denied')
  assert.equal(f.commands.length, count)
})

test('wechat profile protocol: multi-remove stops on native refusal or uncertainty and checks ordered receipts', async t => {
  const f = await fixture(t)
  const ids = ['1', '2', '3', '1']
  const applied = { id: 1, outcome: 'applied' }
  f.state.respond = () => ({ items: [applied, { id: 2, outcome: 'unconfirmed', ...privateFields }] })
  const partial = await f.favorites('remove', { ids, idempotencyKey: 'batch1' })
  assert.equal(partial.status, 'partial')
  assert.equal(partial.retryable, false)
  assert.deepEqual(partial.items, [applied, { id: 2, outcome: 'unconfirmed' }])
  assert.deepEqual(partial.not_attempted, ['3'])
  assert.deepEqual(f.commands, [['favorites', 'remove', '1', '2', '3']])
  assert.equal((await f.favorites('remove', { ids, idempotencyKey: 'batch1' })).status, 'denied')
  f.state.respond = () => ({ items: [{ id: 1, outcome: 'refused' }] })
  assert.equal((await f.favorites('remove', { ids })).status, 'refused')
  f.state.respond = () => ({ items: [applied, { id: 3, outcome: 'applied' }] })
  assert.equal((await f.favorites('remove', { ids })).status, 'unknown')
  f.state.respond = () => ({ items: [applied] })
  assert.equal((await f.favorites('remove', { ids })).status, 'unknown')
  assert.equal(f.commands.length, 4)
})
