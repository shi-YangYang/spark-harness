import assert from 'node:assert/strict'
import test from 'node:test'
import { listPreview, messagePreview } from '../src/studio/wechat/previews.ts'
import { wechatActions, wechatToolProgress } from '../web/src/wechat/wechat-tool-progress.ts'
import { privateFields, setup } from './wechat-fixture.ts'

const target = { conversation_id: 'wxid_PRIVATE' }
const send = 'wx_send_message'
const post = { ...target, text: 'PRIVATE 正文' }
const accepted = { status: 'sent', retryable: false, message: '微信已受理，不代表对方已收到。' }
const text = (value: string) => ({ type: 'text' as const, text: value })
const result = (name: string, args: unknown, value: unknown) => ({
  call: { name, argsRaw: JSON.stringify(args) }, isError: false, content: [text(JSON.stringify(value))],
})
const show = (tool: string, args: unknown, value: unknown) =>
  wechatToolProgress(tool, { phase: 'result', block: result(tool, args, value) }).title
const running = (tool: string, args: unknown) =>
  wechatToolProgress(tool, { phase: 'start', block: { argsRaw: JSON.stringify(args) } })

test('desktop rows match every registered WeChat tool, action and domain without showing arguments', async t => {
  const f = setup(t)
  await f.start()
  assert.deepEqual(Object.keys(wechatActions).sort(), [...f.tools.keys()].sort())
  const titles = new Set<string>()
  const check = (tool: string, args: object) => {
    const progress = running(tool, { ...args, payload: { id: 'PRIVATE', path: '/PRIVATE' } })
    assert.notEqual(progress.kind, 'other', tool + JSON.stringify(args))
    assert.match(progress.title, /^正在.*微信/)
    assert.doesNotMatch(progress.title, /[a-zA-Z_/]/)
  }
  for (const [tool, definition] of f.tools) {
    const preparing = wechatToolProgress(tool, { phase: 'preparing' }).title
    const started = running(tool, post).title
    assert.match(preparing, /^准备.*微信/)
    assert.match(started, /^正在.*微信/)
    assert.doesNotMatch(started, /wx|PRIVATE|正文/)
    titles.add(started)
    if (tool === 'wx_native_protocol') continue
    const params = definition.parameters.properties as Record<string, { enum?: string[] }>
    for (const action of params?.action?.enum ?? [undefined]) check(tool, { action })
  }
  assert.equal(titles.size, 56)
  const { nativeExtensions } = await f.call('wx_social_capabilities', {})
  for (const actions of [nativeExtensions.domains, nativeExtensions.writes]) {
    for (const [domain, names] of Object.entries<string[]>(actions)) {
      for (const action of names) check('wx_native_protocol', { domain, action })
    }
  }
  assert.deepEqual(f.commands, [])
})

test('unread summaries show only conversation counts without requiring contact IDs', () => {
  const tool = 'wx_list_conversations'
  const args = { unread_only: true }
  const items = [{ name: 'PRIVATE', unread: 3 }]
  assert.equal(show(tool, args, { items, scope: 'PRIVATE' }), '查看微信会话 · 1 个未读会话')
  assert.equal(show(tool, args, { items, scope: '仅预览前 1 个' }), '查看微信会话 · 仅预览 1 个未读会话')
  assert.equal(show(tool, args, { items: [], scope: '未读数未知' }), '查看微信会话 · 已检查最近会话')
  const marked = [{ name: 'PRIVATE', unread: 0, marked_unread: true }, { marked_unread: true }]
  assert.equal(show(tool, args, { items: marked, scope: 'PRIVATE' }), '查看微信会话 · 2 个未读会话')
  assert.match(show(tool, args, { items: [{ unread: 0 }], scope: 'PRIVATE' }), /结果未确认/)
  for (const item of [{ unread: 0, marked_unread: false }, { unread: 0, marked_unread: 'true' },
    { unread: -1, marked_unread: true }, { unread: '0', marked_unread: true }, { marked_unread: false }]) {
    assert.match(show(tool, args, { items: [item], scope: 'PRIVATE' }), /结果未确认/)
  }
  assert.match(show(tool, {}, { items, scope: 'PRIVATE' }), /结果未确认/)
})

test('marking a thread read checks both local projection and phone receipt, including a manual mark', async t => {
  const f = setup(t)
  await f.start()
  const tool = 'wx_set_chat_state'
  const args = { ...target, action: 'read' }
  const projection = { sessionPresent: true, wholeThread: true, removedUnreadRows: 1, unreadCountBefore: 1, unreadCountAfter: 0 }
  const phoneNotification = { state: 'accepted', serviceCode: 0, retryable: false }
  const receipt = { threadId: target.conversation_id, readScope: 'thread', projection, phoneReceiptSent: true, phoneNotification }
  const completed = '将微信会话标为已读 · 已完成'
  for (const count of [1, 0]) {
    f.state.respond = command => command[1] === 'get' ? { id: receipt.threadId, readStateVersion: 'fresh' }
      : { ...receipt, projection: { ...projection, removedUnreadRows: count, unreadCountBefore: count }, ...privateFields }
    assert.equal(show(tool, args, await f.call(tool, args)), completed)
  }
  const progress = (change: object) => wechatToolProgress(tool, { phase: 'result',
    block: result(tool, args, { ...args, result: { ...receipt, ...change } }) })
  for (const [state, serviceCode, detail] of [
    ['rejected', -2, '手机同步被拒绝'], ['needs_review', null, '手机同步未确认'], ['expired', null, '手机同步未确认'],
  ]) {
    const row = progress({ phoneReceiptSent: false, phoneNotification: { state, serviceCode, retryable: false } })
    assert.equal(row.title, '将微信会话标为已读 · 本机已读，' + detail)
    assert.equal(row.tone, 'warning')
  }
  for (const change of [
    { threadId: 'other' }, { threadId: undefined }, { readScope: 'message' }, { markedUnread: true },
    { projection: null, phoneReceiptSent: false, phoneNotification: { state: 'needs_review', retryable: true } },
    { phoneReceiptSent: undefined }, { phoneNotification: undefined }, { phoneNotification: { ...phoneNotification, serviceCode: -2 } },
    { phoneNotification: { ...phoneNotification, state: 'rejected' } }, { phoneNotification: { ...phoneNotification, retryable: true } },
    ...[{ sessionPresent: false }, { wholeThread: false }, { unreadCountAfter: 1 }, { removedUnreadRows: -1 },
      { removedUnreadRows: '0' }].map(fields => ({ projection: { ...projection, ...fields } })),
  ]) assert.match(progress({ state: 'completed', ...change }).title, /结果未确认/)
  const unread = { ...target, action: 'unread' }
  assert.match(show(tool, args, { ...unread, result: receipt }), /结果未确认/)
  assert.match(show(tool, unread, { ...unread, result: receipt }), /结果未确认/)
  assert.match(show(tool, args, { ...args, conversation_id: 'other', result: receipt }), /结果未确认/)
  for (const legacy of [{ state: 'completed' }, { markedUnread: false }]) {
    assert.equal(show(tool, args, { ...args, result: legacy }), completed)
  }
  assert.equal(show(tool, unread, { ...unread, result: { markedUnread: true, remoteSync: 'accepted' } }), '将微信会话标为未读 · 已完成')
})

test('directory receipts show only counts and distinguish an empty search from an empty list or preview', () => {
  const contact = { ...target, name: 'PRIVATE 名称' }
  const chat = { ...contact, conversation_type: 'private' }
  assert.equal(show('wx_contacts', { search: 'PRIVATE' }, [contact]), '查找微信联系人 · 找到 1 位')
  assert.equal(show('wx_get_chat_info', target, chat), '查看微信会话信息 · 已获取')
  assert.equal(show('wx_list_conversations', {}, [chat]), '查看微信会话 · 1 个')
  assert.equal(show('wx_groups', {}, []), '查找微信群聊 · 列表为空')
  assert.equal(show('wx_groups', { search: 'PRIVATE' }, []), '查找微信群聊 · 无匹配项')
  const miss = { items: [], scope: 'PRIVATE' }
  assert.equal(show('wx_contacts', { search: 'PRIVATE' }, miss), '查找微信联系人 · 无匹配项')
  assert.equal(show('wx_get_group_members', { ...target, search: 'PRIVATE' }, miss), '查看微信群成员 · 无匹配项')
  const ambiguous = { items: [{ name: 'PRIVATE', ambiguous: true }], scope: 'PRIVATE' }
  assert.equal(show('wx_contacts', { search: 'PRIVATE' }, ambiguous), '查找微信联系人 · 仅预览 1 位')
  assert.match(show('wx_contacts', { search: 'PRIVATE' }, ambiguous.items), /结果未确认/)
  assert.match(show('wx_contacts', {}, ambiguous), /结果未确认/)
  assert.match(show('wx_get_group_members', { ...target, search: 'PRIVATE' }, ambiguous), /结果未确认/)
  const members = listPreview(Array.from({ length: 200 }, (_, i) => ({
    id: 'wxid_' + 'a'.repeat(120) + i, name: 'PRIVATE'.repeat(20),
  })))
  assert.ok(!Array.isArray(members))
  assert.equal(show('wx_get_group_members', { conversation_id: 'PRIVATE@chatroom' }, members),
    '查看微信群成员 · 仅预览 ' + members.items.length + ' 位')
  assert.match(show('wx_get_chat_info', { conversation_id: 'different' }, chat), /结果未确认/)
  assert.match(show('wx_contacts', {}, [{ name: 'PRIVATE' }]), /结果未确认/)
})

test('saved messages and attachments need real export receipts; no match and shortened previews stay scoped', () => {
  const scope = '本会话本次登录已同步的最近 10 条消息，PRIVATE'
  const saved = { dsh_path: 'wechat/PRIVATE/messages/file.json', scope }
  const exported = { ...saved, file_path: 'PRIVATE.json' }
  const item = { ...target, message_id: 'PRIVATE', kind: 'text', content: 'PRIVATE 正文' }
  const messages = 'wx_get_messages'
  const media = 'wx_get_media'
  const request = { ...target, export_to_workspace: true }
  assert.equal(show(messages, target, { ...saved, items: [item] }), '读取微信消息 · 1 条')
  const preview = messagePreview([{ item: { ...item, content: item.content.repeat(300) } }], exported)
  assert.equal(show(messages, request, preview), '读取微信消息 · 仅预览 1 条 · 已导出到工作区')
  assert.equal(show(messages, request, { items: [], scope }), '读取微信消息 · 最近同步的消息中无匹配项')
  assert.match(show(messages, target, { items: [], scope: '本会话本次登录暂无已同步消息' }), /暂无已同步消息/)
  assert.match(show(messages, request, { ...saved, items: [item] }), /结果未确认/)
  assert.match(show(messages, target, { ...saved, items: [null] }), /结果未确认/)
  const download = { bytes: 20, dsh_path: 'wechat/PRIVATE/attachments/image.png' }
  assert.equal(show(media, { ...target, latest: 'image' }, download), '下载微信附件 · 已保存到本机')
  assert.equal(show(media, { ...request, message_id: 'PRIVATE' }, { ...download, file_path: 'PRIVATE.png' }),
    '下载微信附件 · 已导出到工作区')
  assert.equal(show(media, { ...request, latest: 'image' }, { status: 'not_found', scope }),
    '下载微信附件 · 最近同步的消息中无匹配项')
  assert.match(show(media, request, { file_path: 'PRIVATE' }), /结果未确认/)
})

test('acceptance never means delivery; failed, denied and uncertain attempts have separate labels', () => {
  assert.equal(show(send, post, accepted), '发送微信消息 · 已受理')
  for (const [kind, description] of [['file', '文件'], ['image', '图片'], ['voice', '语音'], ['video', '视频']]) {
    const args = { ...target, [kind + '_path']: 'PRIVATE/path' }
    assert.equal(show('wx_send_' + kind, args, accepted), '发送微信' + description + ' · 已受理')
  }
  for (const [status, expected] of [
    ['blocked', '未发送'], ['deferred', '未发送，不会自动补发'], ['denied', '请求未获准'], ['unknown', '结果未确认，请在微信核实'],
  ]) {
    assert.equal(show(send, post, { status, retryable: false, message: 'PRIVATE 已送达' }), '发送微信消息 · ' + expected)
  }
  const failure = (error: string) => ({ status: 'error', error, message: 'PRIVATE 已受理' })
  assert.match(show(send, post, failure('invalid_input')), /未发送，参数有误/)
  assert.match(show(send, post, failure('attempt_limit')), /未发送，已达尝试上限/)
  assert.match(show(send, post, failure('read_attempt_limit')), /未发送，读取重试已达上限/)
  assert.equal(show('wx_contacts', {}, failure('read_attempt_limit')), '查找微信联系人 · 读取重试已达上限')
  assert.equal(show(send, post, { status: 'denied', message: '未发送。正文不符合安全要求，请勿重试。' }), '发送微信消息 · 未发送')
  assert.match(show(send, post, { status: 'denied', message: '微信发送未完成，请在本机微信核实，不要重试。' }), /结果未确认/)
})

test('interrupted, failed, mismatched and malformed calls cannot report a successful send', () => {
  const block = result(send, post, accepted)
  for (const override of [
    { meta: { stopped: true } }, { error: { name: 'PRIVATE', code: 'interrupted' } },
    { isError: true }, { error: { name: 'PRIVATE', code: 'error' } }, { call: null },
    { call: { name: 'wx_contacts', argsRaw: block.call.argsRaw } }, { call: { name: send, argsRaw: '{' } },
    { content: [] }, { content: [text('{"status":"sent"')] }, { content: [...block.content, text('PRIVATE')] },
    ...[{ data: accepted }, { status: 'sent' }, { ...accepted, retryable: true }, { ...accepted, error: 'PRIVATE' }]
      .map(value => result(send, post, value)),
  ]) {
    const row = wechatToolProgress(send, { phase: 'result', block: { ...block, ...override } })
    assert.match(row.title, /结果未确认/)
    assert.doesNotMatch(row.title, /已受理|已送达|未发送|PRIVATE|wx/)
  }
})

test('new send types and mentions use action-specific labels and require a matching acceptance receipt', () => {
  const message_id = 'PRIVATE'
  for (const [tool, args, label] of [
    [send, { ...post, mention_name: 'PRIVATE' }, '在微信群 @成员'],
    [send, { ...post, mentions: ['PRIVATE', 'PRIVATE2'] }, '在微信群 @多位成员'],
    [send, { ...post, mention_all: true }, '在微信群 @所有人'],
    ['wx_reply_message', { message_id, text: 'PRIVATE' }, '引用回复微信消息'],
    ['wx_send_group_note', { ...post, title: 'PRIVATE' }, '发起微信群接龙'],
    ['wx_send_group_note', { ...post, join_message_id: message_id }, '参与微信群接龙'],
    ['wx_forward_message', { ...target, message_ids: [message_id], mode: 'combine' }, '合并转发微信消息'],
    ['wx_send_media_batch', { ...target, files: ['PRIVATE.png', 'PRIVATE.mp4'] }, '批量发送微信图片或视频'],
    ['wx_send_link', { ...target, title: 'PRIVATE', url: 'https://PRIVATE' }, '发送微信链接'],
    ['wx_send_music', { ...target, title: 'PRIVATE', url: 'https://PRIVATE' }, '发送微信音乐卡片'],
    ['wx_send_location', { ...target, title: 'PRIVATE', latitude: 0, longitude: 1 }, '发送微信位置'],
    ['wx_send_sticker', { ...target, sticker_id: 'PRIVATE' }, '发送微信表情'],
    ['wx_send_contact_card', { ...target, contact_id: 'PRIVATE' }, '分享微信名片'],
    ['wx_send_pat', { ...target, user_id: 'PRIVATE' }, '发送微信拍一拍'],
  ] as const) {
    assert.equal(running(tool, args).title, '正在' + label)
    assert.equal(show(tool, args, accepted), label + ' · 已受理')
    assert.equal(show(tool, args, { ...accepted, status: 'unknown' }), label + ' · 结果未确认，请在微信核实')
    assert.match(show(tool, {}, accepted), /结果未确认/)
  }
  assert.match(show(send, { ...post, mention_all: true },
    { status: 'unknown', message: '微信返回权限限制。PRIVATE' }), /权限受限，结果未确认，请在微信核实$/)
  const file = { ...target, file_path: 'PRIVATE', caption: 'PRIVATE' }
  assert.match(show('wx_send_file', file, accepted), /结果未确认/)
  const receipt = { ...accepted, media_status: 'sent', caption_status: 'unknown' }
  assert.match(show('wx_send_file', file, { ...receipt, status: 'unknown' }), /附件已受理，附言结果未确认/)
  assert.equal(show('wx_send_file', file, { ...receipt, caption_status: 'sent' }), '发送微信文件 · 已受理')
})

test('group, chat, friend and favorite changes keep refusals, partial outcomes and pending jobs distinct', () => {
  const payload = { id: 'PRIVATE', name: 'PRIVATE', path: '/PRIVATE' }
  const group = { action: 'admins-remove', payload }
  assert.equal(show('wx_groups', group, { state: 'succeeded' }), '移除微信群管理员 · 已完成')
  assert.equal(show('wx_groups', group, { state: 'succeeded', result: { remoteOutcome: 'unknown' } }),
    '移除微信群管理员 · 结果未确认，请在微信核实')
  assert.equal(show('wx_groups', group, { status: 'denied', message: '不能发送微信消息和附件，PRIVATE' }),
    '移除微信群管理员 · 需要「完全权限」')
  assert.equal(show('wx_groups', { action: 'members-list', payload }, { items: [payload] }), '查看微信群成员 · 1 项')
  assert.match(show('wx_friend_requests', { action: 'cancel', payload }, { localOnly: true, remoteCanceled: false }), /仅移除本机记录/)
  assert.equal(show('wx_moments', { action: 'post', payload }, { state: 'queued', id: 'PRIVATE' }), '发布微信朋友圈 · 待处理')
  assert.match(show('wx_set_chat_state', { ...target, action: 'unread' },
    { ...target, action: 'unread', status: 'partial', result: { remoteSync: 'failed' } }), /仅部分完成/)
  assert.equal(show('wx_manage_favorites', { action: 'add-note' }, { id: 1, outcome: 'applied' }),
    '新建微信收藏笔记 · 已完成')
  assert.equal(show('wx_manage_favorites', { action: 'edit-note', id: '1' }, { outcome: 'conflict_copy', conflictCopyId: 2 }),
    '编辑微信收藏笔记 · 已另存副本，未覆盖原笔记')
  assert.match(show('wx_native_protocol', { domain: 'favorites', action: 'remove', payload },
    { status: 'partial', items: [{ outcome: 'applied' }, { outcome: 'unconfirmed' }] }), /删除微信收藏 · 仅部分完成/)
  assert.match(show('wx_manage_media_jobs', { action: 'retry' }, { status: 'refused' }), /重试微信媒体任务 · 请求被拒绝/)
  assert.match(show('wx_recall_message', { message_id: 'PRIVATE' },
    { state: 'succeeded', recalled: true, local_message_id: 'different' }), /结果未确认/)
  for (const action of ['__proto__', 'constructor', '/PRIVATE', 'wx_send_message']) {
    assert.equal(show('wx_native_protocol', { domain: 'messages', action, payload }, { state: 'succeeded' }),
      '执行微信操作 · 结果未确认')
  }
})

test('group creation and its account operation report unconfirmed members despite a successful job', () => {
  const op = { id: 'op_1', state: 'succeeded', kind: 'group_mutation' }
  const group = { groupId: 'PRIVATE@chatroom', remoteOutcome: 'accepted' }
  for (const [tool, args, title] of [
    ['wx_groups', { action: 'create', payload: { members: ['one', 'other'] } }, '创建微信群聊'],
    ['wx_native_protocol', { domain: 'account-operations', action: 'get', payload: { operationId: op.id } }, '查看微信账号操作进度'],
  ] as const) {
    const partial = { ...op, result: { ...group, memberOutcome: 'partial', unconfirmedMembers: ['other'] } }
    const progress = wechatToolProgress(tool, { phase: 'result', block: result(tool, args, partial) })
    assert.equal(progress.title, title + ' · 仅部分完成，请核实')
    assert.equal(progress.tone, 'warning')
    assert.equal(show(tool, args, { ...op, result: { ...group, memberOutcome: 'accepted' } }), title + ' · 已完成')
  }
})

test('native writes without state match the requested target and action after projection', async t => {
  const f = setup(t)
  await f.start()
  const id = '9007199254740993'
  const group = { id: 'PRIVATE@chatroom' }
  const pin = { id: 42, messageId: 'msg_PRIVATE', serverId: '23', summary: 'PRIVATE' }
  const moment = (action: string) => ({ action, payload: { id } })
  const messages = (action: string, payload: object) => ({ domain: 'messages', action, payload })
  const translation = { provider: 'wechat', text: 'PRIVATE', to: 'zh_CN' }
  const reminder = { id: '7@nrid', threadId: 'PRIVATE', serverId: '23', remindAt: '2030-01-01T00:00:00Z' }
  for (const [tool, args, receipt, mismatch] of [
    ['wx_groups', { action: 'pins-add', payload: { ...group, messageId: pin.messageId } }, pin, { messageId: 'other' }],
    ['wx_groups', { action: 'pins-remove', payload: { ...group, pinId: '42' } }, { ...pin, messageId: null }, { id: 3 }],
    ['wx_moments', moment('like'), { id, likedByMe: true }, { likedByMe: false }],
    ['wx_moments', moment('unlike'), { id, likedByMe: false }, { id: '9007199254740992' }],
    ['wx_moments', moment('pin'), { id, pinned: true }, { id: 'other' }],
    ['wx_moments', moment('unpin'), { id, pinned: false }, { pinned: true }],
    ['wx_moments', moment('delete'), { id, profileError: null }, { id: 'other' }],
    ['wx_moments', { action: 'uncomment', payload: { id, commentId: '23' } }, { id, comments: [] }, { comments: [{ id: '23' }] }],
    ['wx_native_protocol', messages('translate', { messageId: pin.messageId, to: 'zh-cn' }), translation, { to: 'en' }],
    ['wx_native_protocol', messages('translate', { id: pin.messageId, clear: true }), { messageId: pin.messageId }, { messageId: 'other' }],
    ['wx_native_protocol', messages('reminder-add', { messageId: pin.messageId, at: '2030-01-01T08:00:00+08:00' }),
      reminder, { remindAt: '2030-01-01T01:00:00Z' }],
    ['wx_native_protocol', messages('reminder-remove', { reminderId: reminder.id }), { id: reminder.id }, { id: 'other' }],
  ] as const) {
    f.state.respond = () => ({ ...receipt, ...privateFields })
    const title = show(tool, args, await f.call(tool, args))
    assert.match(title, / · 已完成$/, args.action)
    assert.doesNotMatch(title, /PRIVATE|@nrid|9007199254740993/)
    assert.match(show(tool, args, { ...receipt, ...mismatch }), /结果未确认/, args.action)
    assert.match(show(tool, args, { state: 'succeeded' }), /结果未确认/, args.action)
  }
  assert.match(show('wx_moments', moment('delete'), { id, profileError: 'PRIVATE' }), /已删除，本机资料待同步$/)
  assert.match(show('wx_moments', moment('delete'), { id, deleted: false }), /结果未确认/)
  assert.match(show('wx_native_protocol', messages('translate', { id, to: 'zh_CN' }), { ...translation, text: '' }), /结果未确认/)
  assert.match(show('wx_native_protocol', messages('reminder-remove', { id: reminder.id }), reminder), /结果未确认/)
})

test('payments need an explicit matching result; a dispatched or already settled action is not a new success', () => {
  const messageId = 'PRIVATE'
  const done = { messageId, outcome: 'done', sent: true, retryable: false }
  for (const [action, title] of [
    ['transfer-accept', '收取微信转账'], ['transfer-refuse', '退回微信转账'], ['red-packet-open', '拆微信红包'],
  ]) {
    for (const [tool, args] of [
      ['wx_manage_messages', { action, message_id: messageId }],
      ['wx_native_protocol', { action, domain: 'messages', payload: { messageId } }],
    ] as const) {
      assert.equal(show(tool, args, done), title + ' · 已完成')
      assert.equal(show(tool, args, { ...done, sent: false, outcome: 'settled' }), title + ' · 已结束，请在微信核实')
      assert.equal(show(tool, args, { ...done, outcome: 'refused' }), title + ' · 请求被拒绝')
      for (const value of [{ sent: true }, { ...done, messageId: 'wrong' }, { ...done, sent: false },
        { ...done, outcome: 'unknown' }, { ...done, status: 'unknown' }]) {
        const row = wechatToolProgress(tool, { phase: 'result', block: result(tool, args, value) })
        assert.equal(row.tone, 'warning')
        assert.equal(row.title, title + ' · 结果未确认，请在微信核实')
      }
    }
  }
})

test('downloads distinguish previews, running jobs, partial files, private saves and verified workspace exports', () => {
  const download = 'wx_download_messages'
  const args = { message_ids: ['PRIVATE'] }
  const file = { dsh_path: 'wechat/PRIVATE', bytes: 10 }
  const exported = { ...file, file_path: 'PRIVATE' }
  const request = { ...args, export_to_workspace: true }
  assert.equal(show(download, { ...args, dry_run: true }, { summary: { files: 2 } }), '下载微信消息 · 仅预览，未保存')
  assert.equal(show(download, args, { id: 'PRIVATE', state: 'preparing', clientWaitExpired: true }), '下载微信消息 · 处理中')
  assert.equal(show(download, args, file), '下载微信消息 · 已保存到本机')
  assert.equal(show(download, request, { files: [exported, exported], bytes: 20 }), '下载微信消息 · 已导出到工作区')
  assert.equal(show('wx_native_protocol', { domain: 'favorites', action: 'media', payload: { id: 7 } }, file),
    '下载微信收藏附件 · 已保存到本机')
  for (const [tool, input] of [
    ['wx_get_favorite_media', { id: '7', cached_only: true }],
    ['wx_native_protocol', { domain: 'favorites', action: 'media', payload: { id: 7, cachedOnly: true } }],
  ] as const) {
    assert.equal(show(tool, input, { state: 'not_cached', favoriteId: 7 }), '下载微信收藏附件 · 没有缓存，未下载')
  }
  assert.match(show('wx_download_sticker_pack', { pack_id: 'PRIVATE' },
    { status: 'partial', files: [file], bytes: 10 }), /仅部分完成/)
  for (const value of [
    file, { files: [exported, file], bytes: 20 }, { files: [exported], bytes: 15 }, { files: [], bytes: 0 },
    { state: 'ready' }, { ...exported, status: 'unknown' }, { ...exported, bytes: 0 },
  ]) assert.equal(show(download, request, value), '下载微信消息 · 结果未确认')
})

test('message bundles show missing or reduced quality items on save and status without overstating readiness', () => {
  const id = 'bundle_PRIVATE'
  const summary = { totalItems: 2, includedItems: 2, fallbackItems: 1 }
  const file = { bytes: 10, dsh_path: 'wechat/PRIVATE', summary }
  const args = { message_ids: ['one', 'two'] }
  assert.equal(show('wx_download_messages', args, file), '下载微信消息 · 已保存到本机，部分文件清晰度降低')
  assert.equal(show('wx_manage_message_downloads', { action: 'save', bundle_id: id, export_to_workspace: true },
    { ...file, file_path: 'PRIVATE' }), '保存微信消息下载包 · 已导出到工作区，部分文件清晰度降低')
  assert.match(show('wx_download_messages', args, { ...file, status: 'partial' }), /仅部分完成，部分文件清晰度降低/)
  assert.match(show('wx_download_messages', args, { summary }), /结果未确认/)
  assert.match(show('wx_download_messages', { ...args, dry_run: true }, { summary }), /仅预览，未保存$/)
  for (const [tool, get] of [
    ['wx_manage_message_downloads', { action: 'get', bundle_id: id }],
    ['wx_native_protocol', { domain: 'messages', action: 'downloads-get', payload: { bundleId: id } }],
  ] as const) {
    const ready = { id, state: 'ready', items: [{ messageId: 'PRIVATE' }] }
    assert.equal(show(tool, get, ready), '查看微信消息下载进度 · 已就绪')
    assert.equal(show(tool, get, { ...ready, summary }), '查看微信消息下载进度 · 已就绪，部分文件清晰度降低')
    for (const missing of [{ skippedItems: 1 }, { failedItems: 1 }, { totalItems: 2, includedItems: 1 }]) {
      assert.equal(show(tool, get, { ...ready, summary: missing }), '查看微信消息下载进度 · 仅部分完成，请核实')
    }
    for (const [state, detail] of [['failed', '任务失败'], ['cancelled', '已取消'], ['preparing', '处理中']]) {
      assert.equal(show(tool, get, { ...ready, state, summary }), '查看微信消息下载进度 · ' + detail)
    }
  }
})

test('cancellation receipts describe the matching original task, not a successful new write', async t => {
  const f = setup(t)
  await f.start()
  const native = 'wx_native_protocol'
  for (const [tool, args, id, state, detail] of [
    ['wx_manage_media_jobs', { action: 'cancel', job_id: 'job_1' }, 'job_1', 'available', '原任务已完成，未取消'],
    ['wx_manage_messages', { action: 'sends-cancel', send_id: 'send_1' }, 'send_1', 'accepted', '原任务已受理，未取消'],
    ['wx_manage_message_downloads', { action: 'cancel', bundle_id: 'bundle_1' }, 'bundle_1', 'cancelled', '已取消'],
    [native, { domain: 'account-operations', action: 'cancel', payload: { operationId: 'op_1' } },
      'op_1', 'succeeded', '原任务已完成，未取消'],
    [native, { domain: 'media-jobs', action: 'cancel', payload: { id: 'job_2' } }, 'job_2', 'accepted', '原任务已受理，未取消'],
    [native, { domain: 'messages', action: 'voice-cancel', payload: { jobId: 'job_3' } },
      'job_3', 'running', '已请求取消，结果未确认'],
    [native, { domain: 'messages', action: 'sends-cancel', payload: { sendId: 'send_2' } },
      'send_2', 'submitting', '原任务仍在处理，取消未确认'],
    [native, { domain: 'messages', action: 'downloads-cancel', payload: { bundleId: 'bundle_2' } },
      'bundle_2', 'ready', '原任务已就绪，未取消'],
  ] as const) {
    f.state.respond = () => ({ id, state, cancelRequested: state === 'running', ...privateFields })
    const block = result(tool, args, await f.call(tool, args))
    const row = wechatToolProgress(tool, { phase: 'result', block })
    assert.equal(row.title, running(tool, args).title.slice(2) + ' · ' + detail)
    assert.equal(row.tone, 'warning')
    assert.match(show(tool, args, { id: 'other', state: 'cancelled' }), /结果未确认/)
    assert.match(show(tool, args, { id, result: { state: 'cancelled' } }), /结果未确认/)
  }
})

test('status queries distinguish pending cancellation from final states and active submissions', () => {
  const tool = 'wx_manage_media_jobs'
  const args = { action: 'get', job_id: 'job_PRIVATE' }
  const job = { id: args.job_id, state: 'running', cancelRequested: true }
  assert.match(show(tool, args, job), /已请求取消，结果未确认$/)
  assert.match(show(tool, args, { ...job, state: 'cancelled' }), /已取消$/)
  assert.match(show(tool, args, { ...job, state: 'failed' }), /任务失败$/)
  for (const [state, detail] of [['queued', '待处理'], ['submitting', '处理中'], ['needs_review', '结果未确认']]) {
    assert.equal(show('wx_manage_messages', { action: 'sends-get', send_id: 'PRIVATE' }, { state }), '查询微信发送状态 · ' + detail)
  }
})
