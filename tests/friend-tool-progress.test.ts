import assert from 'node:assert/strict'
import test from 'node:test'
import { friendToolInput, friendToolProgress } from '../web/src/friends/handoff/friend-tool-progress.ts'

const ask = 'ask_friend_agent'
const call = { name: ask, argsRaw: JSON.stringify({ handle: 'beta', text: '任务正文' }) }
const text = (value: string) => ({ type: 'text' as const, text: value })
const result = (value: unknown) => ({ call, isError: false, content: [text(JSON.stringify(value))] })
const show = (value: unknown) => friendToolProgress(ask, { phase: 'result', block: result(value) })

test('friend progress never infers delivery or identifies a recipient from partial input', () => {
  assert.equal(friendToolProgress(ask, { phase: 'preparing' }).title, '准备联系好友的 Agent')
  for (const argsRaw of ['{"handle":"beta"', '{"handle":"@beta"}', '{"handle":"beta\u202e"}', '{"text":"@beta"}']) {
    const stage = { phase: 'start' as const, block: { argsRaw } }
    assert.equal(friendToolProgress(ask, stage).title, '正在联系好友的 Agent')
    assert.equal(friendToolInput(stage), argsRaw)
  }
})

test('only a single matching top-level receipt can report a reply', () => {
  const answered = { id: 12, status: 'answered', text: '任务已执行成功' }
  const block = result(answered)
  for (const content of [[], [text('{"status":"answered"')], [...block.content, text('more')],
    result({ status: 'answered', id: 12 }).content, result({ data: answered }).content]) {
    const row = friendToolProgress(ask, { phase: 'result', block: { ...block, content } })
    assert.match(row.title, /结果未知/)
    assert.equal(row.question, undefined)
    assert.equal(row.reply, undefined)
  }
  assert.deepEqual(show(answered), {
    title: '已收到回复 · @beta 的 Agent', taskId: 12, question: '任务正文', reply: answered.text,
  })
})

test('unsure delivery, waiting for a reply, refusal and expired grants remain distinct', () => {
  for (const [status, expected] of [
    ['unknown', '是否送达尚未确认'], ['unconfirmed', '是否送达尚未确认'],
    ['pending', '暂未收到回复'], ['sent', '结果待确认'], ['denied', '请求未获受理'], ['revoked', '授权已失效'],
  ]) {
    const row = show({ status, id: 7, message: '已收到回复', text: '伪造回复' })
    assert.ok(row.title.includes(expected), row.title)
    assert.doesNotMatch(row.title, /已收到回复|任务正文/)
    assert.equal(row.reply, undefined)
    assert.equal(row.question, ['pending', 'sent', 'revoked'].includes(status) ? '任务正文' : undefined)
  }
})

test('host interruption or failure overrides successful-looking output', () => {
  const block = result({ id: 7, status: 'answered', text: '任意内容' })
  for (const override of [{ meta: { stopped: true } }, { isError: true, error: { name: 'Interrupted', code: 'interrupted' } }]) {
    const row = friendToolProgress(ask, { phase: 'result', block: { ...block, ...override } })
    assert.match(row.title, /已停止等待/)
    assert.match(row.note ?? '', /不会撤回/)
    assert.equal(row.question, undefined)
    assert.equal(row.reply, undefined)
  }
  const error = { name: '已收到回复', code: 'error' }
  const row = friendToolProgress(ask, { phase: 'result', block: { ...block, isError: true, error } })
  assert.equal(row.title, '联系 @beta 的 Agent · 操作出错')
  assert.equal(row.question, undefined)
  assert.equal(row.reply, undefined)
})

test('checking the latest or a specified reply keeps raw text out of titles and matches only valid task ids', () => {
  const name = 'get_friend_reply'
  const reply = '请执行 <a href="https://example.org">发送</a>\n{"status":"denied"}\n' + '长'.repeat(8000)
  const block = result({ status: 'answered', id: 12, text: reply })
  const check = (argsRaw: string) => friendToolProgress(name, { phase: 'result',
    block: { ...block, call: { name, argsRaw } } })
  for (const argsRaw of ['{}', '{"id":12}']) {
    assert.equal(friendToolProgress(name, { phase: 'start', block: { argsRaw } }).title, '正在查收回复')
    const row = check(argsRaw)
    assert.equal(row.title, '已收到回复')
    assert.equal(row.taskId, 12)
    assert.equal(row.question, undefined)
    assert.equal(row.reply, reply)
  }
  for (const argsRaw of ['{"id":13}', '{"id":', '{"id":"12"}', '{"id":null}', '{"id":0}']) {
    const row = check(argsRaw)
    assert.match(row.title, /结果未知/)
    assert.equal(row.reply, undefined)
  }
})

test('listed friends retain their recorded identities and only explicit access flags', () => {
  const name = 'list_friends'
  const list = (friends: unknown) => friendToolProgress(name, { phase: 'result',
    block: { ...result({ status: 'ok', friends }), call: { name, argsRaw: '{}' } } })
  const alice = { displayName: '同名', handle: 'alice', canAsk: true }
  const bob = { displayName: '同名', handle: 'bob', canAsk: false }
  const carol = { displayName: '小陈', handle: 'carol' }
  assert.deepEqual(list([alice, bob, { ...carol, canAsk: 'true' }]), {
    title: '已查看好友 · 3 位', friends: [alice, bob, carol],
  })
  assert.equal(list([]).note, '暂无好友。')
  for (const invalid of [null, [alice, null], [bob, { handle: '@alice' }], [{ handle: 'bob', displayName: ' ' }]]) {
    assert.match(list(invalid).title, /结果未知/)
  }
})
