import assert from 'node:assert/strict'
import test from 'node:test'
import { listPreview, messagePreview } from '../src/studio/wechat/previews.ts'
import { wechatActions, wechatToolProgress } from '../web/src/wechat/wechat-tool-progress.ts'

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

test('all twelve WeChat rows identify the operation without showing partial or dispatched arguments', () => {
  const titles = new Set<string>()
  for (const tool of Object.keys(wechatActions)) {
    const preparing = wechatToolProgress(tool, { phase: 'preparing' }).title
    const running = wechatToolProgress(tool, { phase: 'start', block: { argsRaw: JSON.stringify(post) } }).title
    assert.match(preparing, /^准备.*微信/)
    assert.equal(running, preparing.replace('准备', '正在'))
    assert.doesNotMatch(running, /wx|PRIVATE|正文/)
    titles.add(running)
  }
  assert.equal(titles.size, 12)
})

test('unread summaries show only conversation counts without requiring contact IDs', () => {
  const tool = 'wx_list_conversations'
  const args = { unread_only: true }
  const items = [{ name: 'PRIVATE', unread: 3 }]
  assert.equal(show(tool, args, { items, scope: 'PRIVATE' }), '查看微信会话 · 1 个未读会话')
  assert.equal(show(tool, args, { items, scope: '仅预览前 1 个' }), '查看微信会话 · 仅预览 1 个未读会话')
  assert.equal(show(tool, args, { items: [], scope: '未读数未知' }), '查看微信会话 · 已检查最近会话')
  assert.match(show(tool, args, { items: [{ unread: 0 }], scope: 'PRIVATE' }), /结果未确认/)
  assert.match(show(tool, {}, { items, scope: 'PRIVATE' }), /结果未确认/)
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
