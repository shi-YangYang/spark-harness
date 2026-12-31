import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { commandKind, commandTimeout } from '../src/studio/wechat/commands.ts'
import { privateFields, setup } from './wechat-fixture.ts'

// wx-bridge 3823896 registry.ts and native_protocol.py. No neighboring checkout in CI.
const registry = `
send_message social_capabilities native_protocol contacts contact_labels friend_requests moments groups
list_conversations get_media get_messages get_user_profile remember update_profile send_image send_file
send_voice send_video list_stickers send_sticker reply_message get_chat_info set_chat_state get_group_members
recall_message get_avatar get_sticker_preview get_prepared_sticker_preview get_moment_media download_moments
get_group_qr get_favorite_media send_link send_music send_contact_card send_location send_group_note send_pat
forward_message download_messages manage_messages download_miniprogram manage_chats manage_stickers
download_sticker download_sticker_pack manage_calls set_my_avatar get_moments_cover set_moments_cover
get_remark_image download_favorites manage_favorites manage_message_downloads manage_media_jobs send_media_batch
`.trim().split(/\s+/).map(name => 'wx_' + name)
const domains = {
  me: 'get qr avatar-get cover-get', favorites: 'list get tags article media download', transfers: 'list',
  miniprogram: 'info fetch', chats: 'list find', calls: 'status devices', 'media-jobs': 'get', 'account-operations': 'get',
  messages: 'transcribe article reminders download sync sends-get send-status sends-lookup red-packet-show downloads-get downloads-save voice-get',
  stickers: 'list show download packs-list packs-browse packs-show packs-items packs-download',
}
const writes = {
  me: 'set qr-reset avatar-set cover-set', chats: 'typing fold unfold', 'media-jobs': 'cancel retry repair-writeback',
  favorites: 'add-text add-message add-note edit-note remove star set-tags tags-rename tags-remove',
  messages: 'translate reminder-add reminder-remove download-detach downloads-cancel sends-cancel red-packet-open transfer-accept transfer-refuse voice-cancel voice-retry',
  stickers: 'prepare add remove move sync packs-add packs-remove', 'account-operations': 'cancel',
}
const protocol = 'wx_native_protocol'

test('wechat default registry exposes the upstream tools and exact action permissions only after login', async t => {
  const f = setup(t)
  f.connected(false)
  await f.start()
  assert.equal(f.tools.size, 0)
  f.connected(true)
  f.state.mode = 'read-only'
  await f.start()
  assert.deepEqual([...f.tools.keys()].sort(), registry.toSorted())
  const { nativeExtensions } = await f.call('wx_social_capabilities', {})
  const all = new Set<string>()
  for (const [kind, expected] of Object.entries({ domains, writes })) {
    const actual = nativeExtensions[kind]
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort())
    for (const [domain, names] of Object.entries(expected)) {
      const actions = names.split(' ')
      assert.deepEqual(actual[domain].toSorted(), actions.toSorted(), domain)
      for (const action of actions) {
        all.add(action)
        if (kind === 'writes') {
          const denied = await f.call(protocol, { domain, action })
          assert.match(denied.message, /完全权限/, domain + '/' + action)
        }
      }
    }
  }
  const parameters = f.tools.get(protocol)!.parameters
  const fields = parameters.properties as Record<string, { enum: string[]; description: string }>
  assert.deepEqual(parameters.required, ['domain', 'action'])
  assert.deepEqual(fields.domain.enum.toSorted(), Object.keys(domains).sort())
  assert.deepEqual(fields.action.enum.toSorted(), [...all].sort())
  assert.match(fields.payload.description, /me.*nickname.*favorites.*数字 id.*messages.*messageId.*sendId.*jobId.*operationId/)
  assert.deepEqual(f.commands, [])
})

test('wechat protocol resolves the selected domain before accepting payload fields or dispatching', async t => {
  const f = setup(t)
  await f.start()
  for (const args of [
    { domain: 'constructor', action: 'get' }, { domain: 'me', action: 'toString' },
    { domain: 'auth', action: 'login' }, { domain: 'me', action: 'get', flags: ['--server'] },
  ]) await assert.rejects(f.call(protocol, args))
  for (const [domain, action, payload] of [
    ['me', 'cancel', {}], ['calls', 'set', {}], ['me', 'get', { server: 'PRIVATE' }],
    ['me', 'get', { token: 'PRIVATE' }], ['me', 'get', { args: ['auth', 'login'] }],
    ['me', 'avatar-set', { path: join(f.cwd, 'private.png') }], ['favorites', 'get', { id: 'msg-1' }],
    ['messages', 'translate', { messageId: '--config', to: 'en' }], ['chats', 'list', { flags: ['--help'] }],
    ['messages', 'sends-lookup', {}], ['messages', 'sends-lookup', { idempotencyKey: 'a', key: 'b' }],
  ] as const) {
    const result = await f.call(protocol, { domain, action, payload })
    assert.equal(result.status, 'denied', domain + '/' + action)
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
  }
  assert.deepEqual(f.commands, [])
  f.state.mode = 'read-only'
  f.state.respond = () => ({ nickname: '林', id: 7, ...privateFields })
  assert.deepEqual(await f.call(protocol, { domain: 'me', action: 'get' }), { nickname: '林' })
  assert.equal((await f.call(protocol, { domain: 'favorites', action: 'get', payload: { id: 7 } })).id, 7)
  await f.call(protocol, { domain: 'media-jobs', action: 'get', payload: { jobId: 'job_1' } })
  await f.call(protocol, { domain: 'account-operations', action: 'get', payload: { operationId: 'op_1' } })
  assert.deepEqual(f.commands, [['me', 'get'], ['favorites', 'get', '7'], ['media-jobs', 'get', 'job_1'],
    ['account-operations', 'get', 'op_1']])
})

test('wechat protocol and dedicated tools share mutation keys; lookups require the original key and never consume it', async t => {
  const f = setup(t)
  await f.start()
  const lookup = { domain: 'messages', action: 'sends-lookup', idempotency_key: 'original' }
  const change = { domain: 'stickers', action: 'add', payload: { prepared: 'prepared_1' }, idempotency_key: 'original' }
  for (const args of [
    { ...lookup, payload: { key: 'other' } }, { ...lookup, payload: { idempotencyKey: 'other' } },
    { ...change, payload: { ...change.payload, idempotencyKey: 'other' } },
  ]) assert.equal((await f.call(protocol, args)).status, 'denied')
  f.state.respond = () => ({ state: 'pending', ...privateFields })
  assert.deepEqual(await f.call(protocol, lookup), { state: 'pending' })
  f.state.respond = () => ({ state: 'needs_review', ...privateFields })
  const result = await f.call(protocol, change)
  assert.equal(result.status, 'unknown')
  assert.equal(result.retryable, false)
  assert.equal((await f.call('wx_manage_stickers', { action: 'add', prepared: 'prepared_1', idempotency_key: 'original' })).status, 'denied')
  f.state.mode = 'read-only'
  f.state.respond = () => ({ state: 'found' })
  assert.equal((await f.call(protocol, { ...lookup, payload: { key: 'original' } })).state, 'found')
  const original = ['messages', 'sends', 'lookup', '--idempotency-key', 'original']
  assert.deepEqual(f.commands, [original,
    ['stickers', 'add', '--prepared', 'prepared_1', '--idempotency-key', 'original', '--wait', '30'], original])
})

test('wechat protocol: explicit exports never downgrade QR resets to workspace writes', async t => {
  const f = setup(t)
  await f.start()
  const read = { domain: 'me', action: 'qr', export_to_workspace: true }
  const reset = { ...read, action: 'qr-reset' }
  f.state.respond = args => {
    const output = args[args.indexOf('--output') + 1]
    writeFileSync(output, '名片')
    return { output, contentType: 'image/png', style: 'classic', reset: args.includes('reset') }
  }
  f.state.mode = 'read-only'
  assert.equal((await f.call(protocol, read)).status, 'denied')
  const saved = await f.call(protocol, { domain: 'me', action: 'qr' })
  assert.equal(saved.file_path, undefined)
  assert.equal(readFileSync(join(f.native, saved.dsh_path), 'utf8'), '名片')
  f.state.mode = 'workspace-write'
  assert.equal((await f.call(protocol, reset)).status, 'denied')
  const exported = await f.call(protocol, read)
  assert.equal(readFileSync(join(f.cwd, exported.file_path), 'utf8'), '名片')
  f.state.mode = 'danger-full-access'
  const changed = await f.call(protocol, reset)
  assert.equal(changed.reset, true)
  assert.equal(readFileSync(join(f.cwd, changed.file_path), 'utf8'), '名片')
  assert.deepEqual(f.commands.map(args => args.includes('reset')), [false, false, true])
})

test('wechat native timeout budgets cover note media, downloads and explicit waits without sleeping', () => {
  for (const [seconds, ...commands] of [
    [300, 'favorites add --note=文字', 'favorites set 7 --keep a', 'favorites add --image a', 'favorites download 7', 'messages download m'],
    [180, 'messages downloads save b', 'stickers add --prepared p', 'stickers prepare img', 'stickers packs download p'],
    [120, 'stickers sync', 'stickers packs add p', 'stickers download s', 'moments download p', 'miniprogram fetch app', 'messages forward c m'],
    [110, 'moments post'], [90, 'favorites set 7 --starred=true'], [60, 'chats list'],
    [315, 'stickers sync --wait 300', 'messages download m --wait=300'],
  ] as const) {
    for (const command of commands) {
      const args = command.split(' ')
      assert.equal(commandTimeout(args, commandKind(args)), seconds * 1000, command)
    }
  }
})
