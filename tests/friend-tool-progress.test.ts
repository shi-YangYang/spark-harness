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
    assert.match(friendToolProgress(ask, { phase: 'result', block: { ...block, content } }).title, /结果未知/)
  }
  const name = 'get_friend_reply'
  assert.match(friendToolProgress(name, { phase: 'result',
    block: { ...block, call: { name, argsRaw: '{"id":13}' } } }).title, /结果未知/)
  assert.deepEqual(show(answered), { title: '已收到回复 · @beta 的 Agent', taskId: 12 })
})

test('unsure delivery, waiting for a reply, refusal and expired grants remain distinct', () => {
  for (const [status, expected] of [
    ['unknown', '是否送达尚未确认'], ['unconfirmed', '是否送达尚未确认'],
    ['pending', '暂未收到回复'], ['sent', '结果待确认'], ['denied', '请求未获受理'], ['revoked', '授权已失效'],
  ]) {
    const { title } = show({ status, id: 7, message: '已收到回复' })
    assert.ok(title.includes(expected), title)
    assert.doesNotMatch(title, /已收到回复|任务正文/)
  }
})

test('host interruption or failure overrides successful-looking output', () => {
  const block = result({ id: 7, status: 'answered', text: '任意内容' })
  for (const override of [{ meta: { stopped: true } }, { isError: true, error: { name: 'Interrupted', code: 'interrupted' } }]) {
    const row = friendToolProgress(ask, { phase: 'result', block: { ...block, ...override } })
    assert.match(row.title, /已停止等待/)
    assert.match(row.note ?? '', /不会撤回/)
  }
  const error = { name: '已收到回复', code: 'error' }
  const row = friendToolProgress(ask, { phase: 'result', block: { ...block, isError: true, error } })
  assert.equal(row.title, '联系 @beta 的 Agent · 操作出错')
})
