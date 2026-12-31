import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { chatNotFound } from '../src/studio/wechat/native.ts'
import { registerSending } from '../src/studio/wechat/sending.ts'
import { message, owner, post, room, setup, target } from './wechat-fixture.ts'

const link = { ...target, url: 'https://example.invalid/page', title: '链接' }
const sticker = { ...target, sticker_id: 'a'.repeat(32), sticker_pack: 'pack-1' }
const stickerReceipt = { state: 'available', threadId: room, serverMessageId: '123',
  result: { serverAcceptance: 'accepted', serverMessageId: '123' } }
const submission = ['--idempotency-key', 'server-request', '--wait', '30']
const card = (...options: string[]) => ['messages', 'send', room, ...options, ...submission]

test('wechat sending: every delivery and recall requires the current full permission, without extra options', async t => {
  const f = setup(t, true, registerSending)
  await f.start()
  const cases = {
    wx_reply_message: { ...message, text: '收到' },
    wx_send_sticker: sticker, wx_send_link: link, wx_send_music: link,
    wx_send_contact_card: { ...target, contact_id: 'self' },
    wx_send_location: { ...target, title: '公园', latitude: 30, longitude: 120 },
    wx_send_group_note: { ...post, title: '报名' }, wx_send_pat: { ...target, user_id: 'wxid_a' },
    wx_forward_message: { ...target, message_ids: ['msg-1'] },
    wx_send_media_batch: { ...target, files: ['a.jpg'] }, wx_recall_message: message,
  }
  for (const mode of ['read-only', 'workspace-write']) {
    f.state.mode = mode
    for (const [name, args] of Object.entries(cases)) assert.match((await f.call(name, args)).message, /完全权限/, name)
  }
  assert.deepEqual(f.commands, [])
  f.state.mode = 'danger-full-access'
  await assert.rejects(f.call('wx_send_link', { ...link, server: 'PRIVATE' }))
  await assert.rejects(f.call('wx_send_location', { ...cases.wx_send_location, coordinate_system: 'raw' }))
  await assert.rejects(f.call('wx_send_sticker', { sticker_id: sticker.sticker_id }))
  f.state.beforeDispatch = args => { if (args[1] === 'send') f.state.mode = 'read-only' }
  assert.notEqual((await f.call('wx_send_link', link)).status, 'sent')
  assert.deepEqual(f.sends(), [])
})

test('wechat sending: rich messages use the native flags, current recipient, message guards and outbox', async t => {
  const f = setup(t, true, registerSending)
  await f.start()
  const thumb = 'https://example.invalid/cover'
  const audio = 'https://example.invalid/audio'
  const cases: [string, object, string[]][] = [
    ['link', { ...link, title: '--server=example', description: '说明', thumbnail_url: thumb },
      ['--share', link.url, '--title=--server=example', '--description', '说明', '--thumbnail-url', thumb]],
    ['music', { ...link, singer: '歌手', album: '专辑', audio_url: audio, cover_url: thumb, lyric: '测试文本',
      app_id: 'app', video_object_id: 'v', video_nonce_id: 'n' },
    ['--music', link.url, '--title', link.title, '--singer', '歌手', '--album', '专辑', '--audio-url', audio,
      '--cover-url', thumb, '--lyric', '测试文本', '--app-id', 'app', '--video-object-id', 'v', '--video-nonce-id', 'n', '--music-video']],
    ['contact_card', { ...target, contact_id: 'self' }, ['--contact-card', 'self']],
    ['location', { ...target, title: '地点', latitude: -33.87, longitude: 151, address: '地址' },
      ['--location=-33.87,151', '--title', '地点', '--address', '地址', '--coordinate-system', 'wgs84']],
    ['group_note', { ...post, title: '报名', format: '姓名', extra: '补充' },
      ['--group-note-title', '报名', '--text', post.text, '--group-note-format', '姓名', '--group-note-extra', '补充']],
    ['group_note', { ...post, join_message_id: 'msg-1' }, ['--group-note-join', 'msg-1', '--text', post.text]],
    ['pat', { ...message, user_id: 'wxid_a' }, ['--pat', 'wxid_a', '--pat-message', 'msg-1']],
  ]
  for (const [name, args, expected] of cases) {
    assert.equal((await f.call('wx_send_' + name, args)).status, 'sent', name)
    assert.deepEqual(f.sends().at(-1), card(...expected))
  }
  assert.equal(new Set(f.queue().slice(1)).size, cases.length)
  assert.equal(f.commands.filter(args => args[0] === 'messages' && args[1] === 'get').length, 2)
  assert.equal((await f.call('wx_send_pat', { ...message, user_id: 'other' })).status, 'denied')
  assert.equal(f.sends().length, cases.length)
  f.state.send = { state: 'accepted', destination: 'wrong', serverId: '123' }
  assert.equal((await f.call('wx_send_link', link)).status, 'unknown')
})

test('wechat sending: invalid card combinations can be corrected without queuing a subset', async t => {
  const f = setup(t, true, registerSending)
  await f.start()
  for (const [name, args] of [
    ['link', { ...link, url: 'file:///PRIVATE' }], ['link', { ...link, title: '' }],
    ['music', { ...link, music_video: true }], ['music', { ...link, video_object_id: 'v' }],
    ['contact_card', { ...target, contact_id: '--config' }],
    ['location', { ...target, latitude: 91, longitude: 0, title: '地点' }],
    ['group_note', { ...post, title: '新', join_message_id: 'old' }],
    ['group_note', { ...post, extra: '新', join_message_id: 'old' }],
    ['group_note', { ...post, conversation_id: 'private', title: '报名' }],
    ['pat', { ...target, user_id: '--token-file' }], ['sticker', { ...sticker, sticker_pack: '--account' }],
  ] as const) {
    const reply = await f.call('wx_send_' + name, args)
    assert.equal(reply.retryable, true, name)
    assert.doesNotMatch(JSON.stringify(reply), /PRIVATE/)
  }
  assert.equal((await f.call('wx_send_link', { ...link, description: 'token=PRIVATE' })).status, 'denied')
  assert.deepEqual(f.commands, [])
  assert.equal((await f.call('wx_send_link', link)).status, 'sent')
})

test('wechat sending: a reply can derive only the quoted message’s own thread, never a recent chat', async t => {
  const f = setup(t, true, registerSending)
  await f.start()
  const id = 'msg_' + 'x'.repeat(240)
  f.state.message.id = id
  assert.equal((await f.call('wx_get_messages', target)).items[0].message_id, id)
  const reply = { message_id: id, text: '收到' }
  assert.equal((await f.call('wx_reply_message', reply)).status, 'sent')
  assert.deepEqual(f.commands.slice(1), [
    ['messages', 'get', id], ['chats', 'get', room],
    ['messages', 'send', room, '--text=收到', '--quote-message-id', id, '--idempotency-key', 'server-request'],
  ])
  f.state.message.threadId = 'other'
  assert.equal((await f.call('wx_reply_message', { ...target, ...reply })).status, 'denied')
  assert.equal(f.sends().length, 1)
})

test('wechat sending: all and only the explicitly named members must resolve uniquely in the same group', async t => {
  const f = setup(t, true, registerSending)
  const members = [{ id: 'wxid_a', displayName: '林夏' }, { id: 'wxid_b', displayName: '陈青' }]
  f.state.listed = [f.state.chat]
  f.state.memberPage = { items: members }
  const send = (mentions: string[]) => f.call('wx_send_message', { ...post, mentions })
  const ids = members.map(m => m.id)
  for (const address of ['@林夏、@陈青', '@林夏 @陈青', '@林夏和@陈青', '@林夏、陈青']) {
    await f.start(owner('在微信项目组里 ' + address + '，提醒他们明天开会。'))
    assert.equal((await send([...ids, ids[0]])).status, 'sent', address)
    assert.deepEqual(f.sends().at(-1), ['messages', 'send', room, '--text=' + post.text,
      '--mention', ids[0], '--mention', ids[1], '--idempotency-key', 'server-request'])
  }
  const request = owner('在微信项目组里 @林夏、@陈青，提醒他们明天开会。')
  for (const [input, requested] of [
    [request.content[0].text, [ids[0]]], [request.content[0].text, [ids[0], 'unlisted']],
    ['通知项目组开会', ids], ['项目组 @林夏，告诉他“@陈青 开会”', ids],
    ['项目组 @所有人，开会', ids], ['项目组 @林夏和@所有人，开会', ids],
  ] as const) {
    await f.start(owner(input))
    assert.equal((await send([...requested])).status, 'denied')
    assert.equal((await f.call('wx_send_message', post)).status, 'denied')
  }
  await f.start(request)
  f.state.memberPage = { items: [...members, { id: 'wxid_c', displayName: '陈青' }] }
  assert.equal((await send(ids)).status, 'denied')
  assert.equal(f.sends().length, 4)
})

test('wechat sending: a group reminder, independent attachment and another recipient do not share mention flags', async t => {
  const f = setup(t)
  f.state.listed = [f.state.chat]
  f.state.memberPage = { items: [{ id: 'wxid_a', displayName: '林夏' }] }
  const peer = { id: 'wxid_b', kind: 'private', displayName: '陈青' }
  f.state.respond = args => args[0] === 'chats' && args[2] === peer.id ? peer : undefined
  const request = '在微信项目组里 @林夏，提醒她下午开会。再给同一个群发送附件 notes.txt。再给陈青发“收到”。'
  const note = { ...target, text: '下午开会', mention_name: '林夏' }
  const file = { ...target, file_path: 'notes.txt' }
  writeFileSync(join(f.cwd, file.file_path), 'notes')
  await f.start(owner(request))
  const results = await Promise.all([
    f.call('wx_send_message', note), f.call('wx_send_file', file),
    f.call('wx_send_message', { conversation_id: peer.id, text: '收到' }),
  ])
  assert.deepEqual(results.map(r => r.status), ['sent', 'sent', 'sent'])
  assert.deepEqual(f.sends().map(c => c.slice(2, 4)), [[room, '--text=下午开会'], [room, '--file'], [peer.id, '--text=收到']])
  assert.deepEqual(f.sends().flatMap(c => c.includes('--mention') ? [c[c.indexOf('--mention') + 1]] : []), ['wxid_a'])
  assert.equal((await f.call('wx_send_message', { ...post, mention_all: true })).status, 'denied')

  await f.start(owner(request))
  assert.equal((await f.call('wx_send_message', { conversation_id: peer.id, text: '收到' })).status, 'sent')
  assert.equal((await f.call('wx_send_file', { ...file, file_path: '../notes.txt' })).status, 'denied')
  assert.equal((await f.call('wx_send_file', file)).status, 'sent')
  assert.equal((await f.call('wx_send_message', note)).status, 'sent')
  assert.equal(f.sends().at(-1)?.[4], '--mention')
})

test('wechat sending: separate files never clear a pending clarification or downgrade an uncertain reminder', async t => {
  const f = setup(t)
  const request = '在微信项目组里 @林夏，提醒她下午开会。再给同一个群发送附件 notes.txt。'
  const file = { ...target, file_path: 'notes.txt' }
  const plain = { ...target, text: '下午开会' }
  const note = { ...plain, mention_name: '林夏' }
  writeFileSync(join(f.cwd, file.file_path), 'notes')
  const member = { id: 'wxid_a', displayName: '林夏' }
  f.state.listed = [f.state.chat]
  f.state.memberPage = { items: [member, { ...member, id: 'wxid_b' }] }
  await f.start(owner(request))
  assert.match((await f.call('wx_send_message', note)).message, /完整群昵称/)
  assert.equal((await f.call('wx_send_file', file)).status, 'sent')
  assert.equal((await f.call('wx_send_message', plain)).status, 'denied')
  f.state.memberPage = { items: [{ ...member, displayName: '林夏-设计' }] }
  await f.start(owner('群昵称是林夏-设计'))
  assert.equal((await f.call('wx_send_message', { ...note, mention_name: '林夏-设计' })).status, 'sent')

  await f.start(owner(request + '再给陈青发“收到”。'))
  f.state.memberPage = { items: [member] }
  const peer = { id: 'wxid_b', kind: 'private', displayName: '陈青' }
  f.state.respond = args => args.includes('--mention') ? { state: 'pending' }
    : args[0] === 'chats' && args[2] === peer.id ? peer : undefined
  assert.equal((await f.call('wx_send_message', note)).status, 'unknown')
  assert.equal((await f.call('wx_send_file', file)).status, 'sent')
  assert.equal((await f.call('wx_send_message', plain)).status, 'denied')
  assert.equal((await f.call('wx_reply_message', { ...message, text: plain.text })).status, 'denied')
  assert.equal((await f.call('wx_send_file', { ...file, caption: plain.text })).status, 'denied')
  const personal = { conversation_id: peer.id, text: '收到' }
  assert.equal((await f.call('wx_send_message', { ...personal, text: plain.text })).status, 'denied')
  assert.equal((await f.call('wx_send_message', personal)).status, 'sent')
  await f.start(owner('在微信项目组里 @林夏，发原文：“下午开会。再给陈青发消息。”'))
  assert.equal((await f.call('wx_send_message', note)).status, 'unknown')
  assert.equal((await f.call('wx_send_message', personal)).status, 'denied')
  assert.deepEqual(f.sends().map(c => c[3]), ['--file', '--text=下午开会', '--text=下午开会', '--file', '--text=收到', '--text=下午开会'])
})

test('wechat sending: uncertain reminders cannot be repeated as normalized captions or forwarding notes', async t => {
  const f = setup(t, true, registerSending)
  f.state.listed = [f.state.chat]
  f.state.memberPage = { items: [{ id: 'wxid_a', displayName: '林夏' }] }
  f.state.respond = args => {
    if (args.includes('--mention')) return { state: 'pending' }
    if (args[1] === 'forward') return { id: 'op', kind: 'message_forward', state: 'succeeded', result: {
      destination: room, sourceThreadId: room, mode: 'separate', messageIds: [message.message_id],
      remoteOutcome: 'accepted', partial: false, items: [0, 1].map(index => ({ index, state: 'accepted' })),
    } }
  }
  await f.start(owner('在微信项目组里 @林夏，提醒她下午开会。再发附件并转发原消息，附言“请查收”。'))
  const file = { ...target, file_path: 'notes.txt' }
  writeFileSync(join(f.cwd, file.file_path), 'notes')
  const forward = (note: string) => f.call('wx_forward_message', { ...target, message_ids: [message.message_id], note })
  const reminder = { ...target, text: '下午\r\n开会', mention_name: '林夏' }
  assert.equal((await f.call('wx_send_message', reminder)).status, 'unknown')
  assert.equal((await forward(reminder.text)).status, 'denied')
  assert.equal((await forward(' 下午\n开会 ')).status, 'denied')
  assert.equal((await f.call('wx_send_file', { ...file, caption: '下午\n开会' })).status, 'denied')
  assert.equal((await forward('请查收')).status, 'sent')
  assert.equal((await f.call('wx_send_file', { ...file, caption: '请查收' })).status, 'sent')
  assert.deepEqual(f.commands.filter(c => c[1] === 'forward').map(c => c[c.indexOf('--note') + 1]), ['请查收'])
  assert.deepEqual(f.sends().map(c => c[3]), ['--text=下午\n开会', '--file', '--text=请查收'])
})

test('wechat sending: a separately addressed reply checks the quoted thread even without a conversation ID', async t => {
  const f = setup(t, true, registerSending)
  const peer = { id: 'wxid_b', kind: 'private', displayName: '陈青' }
  f.state.listed = [f.state.chat]
  f.state.memberPage = { items: [{ id: 'wxid_a', displayName: '林夏' }] }
  f.state.respond = args => args.includes('--mention') ? { state: 'pending' }
    : args[0] === 'chats' && args[2] === peer.id ? peer : undefined
  await f.start(owner('在微信项目组里 @林夏，提醒她下午开会。再回复陈青：“收到”。'))
  assert.equal((await f.call('wx_send_message', { ...target, text: '下午开会', mention_name: '林夏' })).status, 'unknown')
  const reply = { message_id: message.message_id, text: '收到' }
  assert.equal((await f.call('wx_reply_message', reply)).status, 'denied')
  assert.equal((await f.call('wx_reply_message', { ...reply, conversation_id: peer.id })).status, 'denied')
  f.state.message.threadId = peer.id
  assert.equal((await f.call('wx_reply_message', reply)).status, 'sent')
  assert.equal(f.sends().length, 2)
  assert.deepEqual(f.commands.slice(-3), [
    ['messages', 'get', reply.message_id], ['chats', 'get', peer.id],
    ['messages', 'send', peer.id, '--text=收到', '--quote-message-id', reply.message_id, '--idempotency-key', 'server-request'],
  ])
})

test('wechat sending: an opening remark protects that address without excluding a second named recipient', async t => {
  const f = setup(t)
  const peer = { id: 'wxid_a', kind: 'private', remark: '林夏-设计' }
  f.state.respond = args => args[0] === 'chats' && args[2] === peer.id ? peer : undefined
  await f.start(owner('用微信发给备注为「林夏-设计」的那位，说下午开会。再通知项目组开会。'))
  const personal = { conversation_id: peer.id, text: '下午开会' }
  assert.equal((await f.call('wx_send_message', personal)).status, 'sent')
  assert.equal((await f.call('wx_send_message', post)).status, 'sent')
  peer.remark = '其他人'
  assert.equal((await f.call('wx_send_message', personal)).status, 'denied')
  Object.assign(f.state.chat, { displayName: '林夏-设计' })
  assert.equal((await f.call('wx_send_message', post)).status, 'denied')
  assert.equal(f.sends().length, 2)
})

test('wechat sending: unsupported single media can be corrected before reaching the outbox', async t => {
  const f = setup(t)
  await f.start()
  for (const [kind, name] of [['image', 'picture.BMP'], ['video', 'clip.mov'], ['video', 'clip.3GP']]) {
    writeFileSync(join(f.cwd, name), 'sample')
    const tool = 'wx_send_' + kind
    assert.doesNotMatch(f.tools.get(tool)!.description, /bmp|mov|3gp/i)
    const result = await f.call(tool, { ...target, [kind + '_path']: name })
    assert.equal(result.error, 'invalid_input')
    assert.equal(result.retryable, true)
    assert.match(result.message, kind === 'image' ? /image_path.*jpeg/i : /video_path.*mp4/i)
  }
  assert.deepEqual(f.commands, [])
  assert.deepEqual(readdirSync(f.directory), [])
  assert.equal((await f.call('wx_send_file', { ...target, file_path: 'picture.BMP' })).status, 'sent')
  writeFileSync(join(f.cwd, 'movie.mp4'), 'sample')
  assert.equal((await f.call('wx_send_video', { ...target, video_path: 'movie.mp4' })).status, 'sent')
})

test('wechat sending: captioned attachments and saved stickers use two independent queue identities and receipts', async t => {
  const f = setup(t, true, registerSending)
  await f.start()
  f.state.respond = args => args[0] === 'stickers' ? stickerReceipt : undefined
  for (const [kind, path] of [['image', 'a.png'], ['video', 'b.mp4'], ['voice', 'c.wav'], ['file', 'd.txt'], ['sticker', '']]) {
    if (path) writeFileSync(join(f.cwd, path), 'sample')
    const args = { ...(path ? { ...target, [kind + '_path']: path } : sticker), caption: '--server=literal' }
    const receipt = await f.call('wx_send_' + kind, args, { callId: kind })
    assert.equal(receipt.status, 'sent')
    assert.equal(receipt.caption_status, 'sent')
    const [first, second] = f.sends().slice(-2)
    if (path) assert.equal(first[3], '--' + kind)
    else assert.deepEqual(first, ['stickers', 'send', '--to', room, sticker.sticker_id, '--pack', sticker.sticker_pack, ...submission])
    assert.deepEqual(second, ['messages', 'send', room, '--text=--server=literal', '--idempotency-key', 'server-request'])
    const keys = f.queue().slice(-2)
    assert.equal(keys[1], 'cap:' + keys[0])
    assert.equal((await f.call('wx_send_' + kind, args, { callId: kind })).status, 'denied')
  }
  assert.equal(f.sends().length, 10)
  assert.equal(new Set(f.queue()).size, 11)
  assert.deepEqual(readdirSync(f.directory), ['queue'])
})

test('wechat sending: a failed or uncertain item cannot trigger a caption, a repeated upload or false success', async t => {
  const f = setup(t, true, registerSending)
  await f.start()
  const args = { ...target, file_path: 'a.txt', caption: '附言' }
  writeFileSync(join(f.cwd, 'a.txt'), 'sample')
  const send = (caption: string) => f.call('wx_send_file', { ...args, caption })
  assert.equal((await send('token=PRIVATE')).status, 'denied')
  assert.equal((await send('x'.repeat(1801))).retryable, true)
  assert.deepEqual(f.commands, [])
  for (const result of [{ state: 'accepted', serverId: 'text-only' }, { state: 'running', serverMessageId: '123' },
    { state: 'accepted', serverMessageId: '123', result: { chunks: [{ state: 'failed' }] } }]) {
    f.state.send = result
    const reply = await send('附言')
    assert.equal(reply.status, 'unknown')
    assert.equal(reply.caption_status, 'skipped')
  }
  assert.equal(f.sends().length, 3)
  f.state.respond = args => args[3] === '--file' ? { state: 'accepted', serverMessageId: '123' } : undefined
  f.state.send = { state: 'pending', receiptPath: '/PRIVATE' }
  const reply = await send('附言')
  assert.equal(reply.status, 'unknown')
  assert.equal(reply.media_status, 'sent')
  assert.equal(reply.caption_status, 'unknown')
  assert.equal(reply.retryable, false)
  assert.doesNotMatch(JSON.stringify(reply), /PRIVATE/)
  assert.equal(f.sends().length, 5)
})

const friend = { id: 'sim_daniel', username: 'sim_daniel', displayName: 'Daniel Park', relation: 'friend',
  blocked: false, classification: { namespace: 'wechat', category: 'unknown' } }

test('wechat sending: a new direct thread uses a verified contact without replacing the original forward or reminder', async t => {
  const f = setup(t)
  const { id } = friend
  const ids = [message.message_id]
  f.state.respond = args => {
    if (args[0] === 'chats' && args[2] === id) return { state: chatNotFound }
    if (args[0] === 'contacts') return friend
    if (args[1] === 'forward') return { id: 'op', kind: 'message_forward', state: 'succeeded', result: {
      destination: id, sourceThreadId: room, mode: 'separate', messageIds: ids,
      remoteOutcome: 'accepted', partial: false, items: [{ index: 0, state: 'accepted' }],
    } }
  }
  await f.start()
  const forward = () => f.call('wx_forward_message', { conversation_id: id, from_chat: room, message_ids: ids }, { callId: 'first' })
  assert.equal((await forward()).status, 'sent')
  assert.equal((await forward()).status, 'denied')
  assert.deepEqual(f.commands, [
    ['chats', 'get', id], ['contacts', 'get', id], ['messages', 'get', room, ...ids],
    ['messages', 'forward', id, ...ids, '--from', room, '--mode', 'separate', ...submission],
  ])

  await f.start(owner('在微信项目组里 @林夏，提醒她下午开会。再给 Daniel Park 发“收到”。'))
  f.state.send = { state: 'pending' }
  const send = () => f.call('wx_send_message', { conversation_id: id, text: '收到' }, { callId: 'plain' })
  assert.equal((await send()).status, 'unknown')
  assert.equal((await send()).status, 'denied')
  assert.deepEqual(f.sends(), [['messages', 'send', id, '--text=收到', '--idempotency-key', 'server-request']])
})

test('wechat sending: a missing chat does not authorize an unverified, blocked or stale recipient', async t => {
  const f = setup(t)
  let contact: object = friend
  f.state.respond = args => args[0] === 'chats' ? { state: chatNotFound } : args[0] === 'contacts' ? contact : undefined
  const send = (conversation_id = friend.id) => f.call('wx_send_message', { conversation_id, text: '你好' })
  await f.start()
  for (const id of [room, 'filehelper', 'weixin']) assert.equal((await send(id)).status, 'denied')
  assert.equal(f.commands.some(args => args[0] === 'contacts'), false)
  for (const invalid of [
    { id: 'wrong' }, { username: 'wrong' }, { relation: 'non_contact' }, { relation: 'unknown' },
    { blocked: true }, { displayName: friend.id }, { classification: undefined },
    { classification: { namespace: 'wechat', category: 'system' } }, { error: 'PRIVATE' },
  ]) {
    contact = { ...friend, ...invalid }
    const rejected = await send()
    assert.equal(rejected.status, 'denied')
    assert.match(rejected.message, /^未发送/)
    assert.doesNotMatch(rejected.message, /结果未确认|PRIVATE|sim_daniel/)
  }
  contact = friend
  await f.start(owner('微信发给备注为「Daniel Park」的那位，说你好。'))
  assert.match((await send()).message, /备注无法核实/)
  await f.start()
  f.state.onCommand = args => { if (args[0] === 'contacts') f.replaceWechat() }
  assert.equal((await send()).status, 'denied')
  assert.deepEqual(f.sends(), [])
  assert.deepEqual(readdirSync(f.directory), [])
})

test('wechat sending: forwarding verifies the source of each unique message and the whole operation, including notes', async t => {
  const f = setup(t, true, registerSending)
  await f.start()
  const args = { ...target, message_ids: ['m1', 'm1', 'm2'], mode: 'combine', title: '记录', note: '查收' }
  const items = [0, 1].map(index => ({ index, state: 'accepted' }))
  const result = { destination: room, sourceThreadId: 'source', mode: 'combine', messageIds: ['m1', 'm2'],
    remoteOutcome: 'accepted', partial: false, items }
  let source = 'source'
  let changes: object = {}
  f.state.respond = cmd => {
    if (cmd[0] === 'messages' && cmd[1] === 'get') return {
      id: cmd.at(-1), threadId: cmd.at(-1) === 'm1' ? 'source' : source,
    }
    if (cmd[1] === 'forward') return { id: 'op', kind: 'message_forward', state: 'succeeded', result: { ...result, ...changes } }
  }
  const send = () => f.call('wx_forward_message', args)
  assert.equal((await f.call('wx_forward_message', { ...args, mode: 'separate' })).retryable, true)
  assert.equal((await send()).status, 'sent')
  assert.deepEqual(f.commands, [
    ['chats', 'get', room], ['messages', 'get', 'm1'], ['messages', 'get', 'source', 'm2'],
    ['messages', 'forward', room, 'm1', 'm2', '--from', 'source', '--mode', 'combine',
      '--title', '记录', '--note', '查收', ...submission],
  ])
  source = 'other'
  assert.equal((await send()).status, 'denied')
  assert.equal((await f.call('wx_forward_message', { ...args, from_chat: 'other' })).status, 'denied')
  source = 'source'
  for (changes of [{ partial: true }, { remoteOutcome: 'unknown' }, { items: [items[0]] }, { destination: 'wrong' }]) {
    assert.equal((await send()).status, 'unknown')
  }
  assert.equal(f.commands.filter(c => c[1] === 'forward').length, 5)
})

test('wechat sending: mixed batch ordering, one-file CLI semantics, private snapshots and partial outcomes', async t => {
  const f = setup(t, true, registerSending)
  await f.start()
  const files = ['a.jpg', 'b.mp4', 'c.PNG']
  files.forEach(name => writeFileSync(join(f.cwd, name), name))
  const args = { ...target, files, as_set: true, image_quality: 'original', video_quality: 'normal', quote_message_id: 'msg-1' }
  const items = ['image', 'video', 'image'].map((kind, index) => ({ kind, index, state: 'accepted', serverMessageId: 'id' + index }))
  let partial = false
  const seen: string[] = []
  f.state.respond = cmd => {
    if (cmd[1] !== 'send' || cmd[5] !== '--video') return
    for (const i of [4, 6, 8]) {
      assert.notEqual(cmd[i], join(f.cwd, basename(cmd[i])))
      seen.push(readFileSync(cmd[i], 'utf8'))
    }
    return { state: 'accepted', threadId: room, result: { items: partial ? items.slice(0, 2) : items } }
  }
  const send = (extra: object) => f.call('wx_send_media_batch', { ...args, ...extra })
  assert.equal((await send({ idempotency_key: 'batch' })).status, 'sent')
  assert.deepEqual(seen, files)
  const actual = f.sends()[0]
  assert.deepEqual(actual.slice(3, 9).map(arg => basename(arg)), ['--image', files[0], '--video', files[1], '--image', files[2]])
  assert.deepEqual(actual.slice(9), ['--as-set', '--image-quality', 'original', '--video-quality', 'normal',
    '--quote-message-id', 'msg-1', ...submission])
  assert.equal((await send({ idempotency_key: 'batch' })).status, 'denied')
  partial = true
  assert.equal((await send({})).status, 'unknown')
  assert.equal((await f.call('wx_send_media_batch', { ...target, files: [files[0]] })).status, 'sent')
  assert.equal(f.sends().length, 3)
  assert.deepEqual(readdirSync(f.directory), ['queue'])
})

test('wechat sending: both lookup routes resolve the original batch submission even after a lost receipt, only for this login', async t => {
  for (const lost of [false, true]) {
    const f = setup(t)
    const batch = { ...target, files: ['a.png', 'b.mp4'], idempotency_key: 'batch-1' }
    const lookup = { action: 'sends-lookup', idempotency_key: batch.idempotency_key }
    batch.files.forEach(name => writeFileSync(join(f.cwd, name), name))
    let native: string | undefined
    f.state.respond = args => {
      if (args[1] === 'send') {
        native = args[args.indexOf('--idempotency-key') + 1]
        if (lost) throw new Error('PRIVATE')
        const items = ['image', 'video'].map((kind, index) => ({ index, kind, state: 'accepted', serverMessageId: 'id' + index }))
        return { state: 'accepted', threadId: room, result: { items } }
      }
      if (args[1] === 'sends') return { state: args.at(-1) === native ? 'accepted' : 'not_found', token: 'PRIVATE' }
    }
    await f.start()
    for (const idempotency_key of ['--account', 'invalid key', 'token=PRIVATE']) {
      const invalid = await f.call('wx_send_media_batch', { ...batch, idempotency_key })
      assert.equal(invalid.retryable, true)
      assert.doesNotMatch(JSON.stringify(invalid), /PRIVATE/)
    }
    assert.equal(f.commands.length, 0)
    const result = await f.call('wx_send_media_batch', batch)
    assert.equal(result.status, lost ? 'unknown' : 'sent')
    assert.equal(result.retryable, false)
    assert.match(result.idempotency_key, /^[a-f0-9]{64}$/)
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|server-request/)
    assert.equal(native, 'server-request')
    assert.equal((await f.call('wx_send_media_batch', batch)).status, 'denied')
    assert.equal((await f.call('wx_send_media_batch', { ...batch, idempotency_key: result.idempotency_key })).status, 'denied')
    await f.start()
    f.state.mode = 'read-only'
    assert.deepEqual(await f.call('wx_manage_messages', lookup), { state: 'accepted' })
    assert.deepEqual(await f.call('wx_native_protocol', {
      domain: 'messages', action: lookup.action, payload: { key: batch.idempotency_key },
    }), { state: 'accepted' })
    assert.deepEqual(await f.call('wx_manage_messages', { ...lookup, idempotency_key: result.idempotency_key }), { state: 'accepted' })
    assert.deepEqual(f.commands.slice(-3), Array(3).fill(['messages', 'sends', 'lookup', '--idempotency-key', native]))
    f.replaceWechat()
    await f.start()
    assert.deepEqual(await f.call('wx_manage_messages', lookup), { state: 'not_found' })
    assert.equal(f.commands.at(-1)?.at(-1), 'batch-1')
    assert.equal(f.sends().length, 1)
    assert.equal(f.queue().length, 2)
  }
})

test('wechat sending: batch staging refuses wrong paths, mixed invalid options, changed sources and crossed quotes', async t => {
  const f = setup(t, true, registerSending)
  await f.start()
  const files = ['a.png', 'b.jpg']
  files.forEach(name => writeFileSync(join(f.cwd, name), name))
  const send = (extra: object) => f.call('wx_send_media_batch', { ...target, files, ...extra })
  for (const bad of [{ files: [] }, { files: new Array(11).fill('a.png') }, { files: ['a.txt'] },
    { as_set: true }, { video_quality: 'normal' }, { files: ['a.png', 'missing.png'] }]) {
    assert.equal((await send(bad)).retryable, true)
  }
  assert.equal((await send({ files: ['a.png', '../b.jpg'] })).status, 'denied')
  f.state.message.threadId = 'another'
  assert.equal((await send({ quote_message_id: 'msg-1' })).status, 'denied')
  f.state.beforeDispatch = args => { if (args[1] === 'send') writeFileSync(join(f.cwd, files[0]), 'changed') }
  assert.notEqual((await send({})).status, 'sent')
  assert.deepEqual(f.sends(), [])
  assert.deepEqual(readdirSync(f.directory).filter(name => name.startsWith('transfer-')), [])
})

test('wechat sending: recall binds the exact outgoing message and unsigned 64-bit server ID to the receipt', async t => {
  const f = setup(t, true, registerSending)
  await f.start()
  const serverId = '18446744073709551615'
  const result = { serverId, threadId: room, messageId: 'msg-1', remoteOutcome: 'accepted', status: 'recalled' }
  let changes: object = {}
  f.state.respond = args => args[1] === 'recall'
    ? { id: 'op', kind: 'message_recall', state: 'succeeded', result: { ...result, ...changes } } : undefined
  const recall = () => f.call('wx_recall_message', { message_id: 'msg-1' })
  for (const props of [{ direction: 'incoming', serverId }, { direction: 'outgoing', serverId: '' },
    { serverId: '18446744073709551616' }, { serverId: '001' }, { serverId: 123 }]) {
    Object.assign(f.state.message, props)
    assert.equal((await recall()).status, 'denied')
  }
  Object.assign(f.state.message, { direction: 'outgoing', serverId })
  assert.deepEqual(await recall(), { state: 'succeeded', recalled: true, local_message_id: 'msg-1' })
  const cmd = f.commands.at(-1)!
  assert.deepEqual(cmd.slice(0, 6), ['messages', 'recall', 'msg-1', '--server-id', serverId, '--idempotency-key'])
  assert.match(cmd[6], /^[a-f0-9]{64}$/)
  for (changes of [{ serverId: '2' }, { messageId: 'other' }, { remoteOutcome: 'unknown' }, { threadId: 'wrong' }]) {
    const response = await recall()
    assert.equal(response.status, 'unknown')
    assert.equal(response.retryable, false)
  }
  assert.equal(f.commands.filter(c => c[1] === 'recall').length, 5)
})
