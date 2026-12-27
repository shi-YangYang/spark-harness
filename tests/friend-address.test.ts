import assert from 'node:assert/strict'
import test from 'node:test'
import { friendAddressSpan, friendDraftAddress, keptAddressSpan } from '../web/src/friends/handoff/friend-address.ts'

const friends = ['beta', 'coco'].map(handle => ({ handle, displayName: '林夏' }))
const input = { draftRev: 7, occurrences: [], phase: 'plain' } as const

test('draft hints follow a single plain @handle and disappear on conflicts or removal', () => {
  const hint = (draft: string) => friendDraftAddress({ ...input, draft }, friends)
  assert.deepEqual(hint(' @BETA  '), { friend: friends[0], hasBody: false })
  assert.deepEqual(hint('@coco 请查一下时间'), { friend: friends[1], hasBody: true })
  for (const draft of ['', '@bet', '@unknown ', '@beta @coco', '@beta 和林夏', '请联系 @beta']) {
    assert.equal(hint(draft), undefined, draft)
  }
  assert.equal(friendDraftAddress({ ...input, draft: '@beta ', occurrences: [{ offset: 0, length: 5 }] }, friends), undefined)
  assert.equal(friendDraftAddress({ ...input, draft: '@beta ' }, friends.slice(1)), undefined)
})

test('Chinese salutations and line breaks leave the separator and task outside a recipient change', () => {
  const people = [...friends, { handle: 'beta2', displayName: '林夏' }]
  for (const separator of ['，', '：', '\n', '\r\n', '\t', '　']) {
    const body = separator + '核对一下会议安排。\n保留这行。'
    const draft = ' @BETA' + body
    const span = friendAddressSpan({ ...input, draft }, people)
    assert.deepEqual(span, { start: 1, end: 6, draftRev: 7, keepSeparator: true })
    assert.equal(draft.slice(span.end), body)
    assert.deepEqual(friendDraftAddress({ ...input, draft }, people), { friend: people[0], hasBody: true })
    assert.equal(keptAddressSpan({ ...input, draft, attachmentIds: [] }, people), undefined)
  }
  assert.deepEqual(friendDraftAddress({ ...input, draft: '@beta2\n' }, people), { friend: people[2], hasBody: false })
})

test('new address boundaries do not turn partial handles, conflicting greetings or references into recipients', () => {
  const people = [...friends, { handle: 'kid', displayName: '小夏' }]
  for (const draft of [
    '@bet，核对', '@beta2：核对', '@beta.abc 核对', '@Kid，核对', '@beta，English', '@beta：', '@beta，/help',
    '@beta，@coco 核对', '@beta：请联系林夏', '@beta，和小夏核对', '@beta\n/help', '@beta　交给 coco', '> @beta，核对',
  ]) {
    assert.equal(friendAddressSpan({ ...input, draft }, people), undefined, draft)
    assert.equal(friendDraftAddress({ ...input, draft }, people), undefined, draft)
  }
  const quoted = { ...input, draft: '@beta，核对', occurrences: [{ offset: 0, length: 5 }] }
  assert.equal(friendDraftAddress(quoted, people), undefined)
})

test('friend address only targets a plain opening, never a reference or the body', () => {
  const span = (draft: string, occurrences: { offset: number; length: number }[] = []) =>
    friendAddressSpan({ ...input, draft, occurrences }, friends)
  assert.deepEqual(span('  \n '), { start: 0, end: 4, draftRev: 7 })
  assert.deepEqual(span('请整理资料'), { start: 0, end: 0, draftRev: 7 })
  assert.deepEqual(span(' @beta 请看 @资料', [{ offset: 10, length: 3 }]), { start: 1, end: 7, draftRev: 7 })
  assert.deepEqual(span('@beta 提要', [{ offset: 0, length: 5 }]), { start: 0, end: 0, draftRev: 7 })
})

test('a kept draft shortcut can only prepend to an unaddressed plain question', () => {
  const kept = { ...input, attachmentIds: [] }
  const span = (draft: string) => keptAddressSpan({ ...kept, draft }, friends)
  assert.deepEqual(span('  帮我问一下开门时间？'), { start: 0, end: 0, draftRev: 7 })
  for (const draft of ['', '   ', '@beta 时间？', '@coco 时间？', '让林夏问问', '/help', '参考> 原文']) {
    assert.equal(span(draft), undefined, draft)
  }
  assert.equal(keptAddressSpan({ ...kept, draft: '参考文件', occurrences: [{ offset: 2, length: 2 }] }, friends), undefined)
})

test('ambiguous manual addresses, commands and in-flight prompts stay untouched', () => {
  for (const draft of ['@beta 和 @coco', '@beta 和林夏', '请问问林夏', '给 beta 做摘要', '@beta，交给 coco', '@unknown ', '/help', '请联系 @beta']) {
    assert.equal(friendAddressSpan({ ...input, draft }, friends), undefined, draft)
  }
  for (const phase of ['sending', 'submitting', 'adjudicating', 'claimed'] as const) {
    assert.equal(friendAddressSpan({ ...input, phase, draft: '' }, friends), undefined)
  }
})

test('an opening name can start with a conjunction or a whole introductory word', () => {
  const people = [
    { handle: 'beta', displayName: '小夏' }, { handle: 'coco', displayName: '和风' },
    { handle: 'duoduo', displayName: '小李' }, { handle: 'momo', displayName: '麻烦精' },
  ]
  for (const draft of ['请和风整理清单', '请和风和小李整理清单', '@beta 和和风整理清单', '请麻烦精整理清单']) {
    assert.equal(friendAddressSpan({ ...input, draft }, people), undefined, draft)
  }
})

test('a short nickname or a name in the task body does not block a safe prefix', () => {
  const people = [...friends, { handle: 'yiyi', displayName: '一' }]
  for (const draft of ['帮我问一下明天几时集合', '请问一下明天几时集合', '请总结林夏的文章', '看看 beta 版本的演示稿']) {
    assert.deepEqual(friendAddressSpan({ ...input, draft }, people), { start: 0, end: 0, draftRev: 7 })
  }
})
