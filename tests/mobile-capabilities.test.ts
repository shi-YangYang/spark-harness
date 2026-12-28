import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import sharp from 'sharp'
import { ownerUsageReport, ownerUsageSummary, usageReport } from '../src/plugins/usage-report.ts'
import { mobileAction, mobileOutput } from '../src/shared/mobile.ts'
import { MOBILE_BYTES } from '../src/shared/mobile-wire.ts'
import { TeamError, type AccessRequestInput, type Friend } from '../src/shared/team.ts'
import type { MobileScope } from '../src/studio/mobile-access.ts'
import { safeQuestion } from '../src/studio/mobile-approval.ts'
import { mobileFiles } from '../src/studio/mobile-files.ts'
import { mobileImage } from '../src/studio/mobile-image.ts'
import { mobileModels, modelId } from '../src/studio/mobile-models.ts'
import { mobileFriends, mobileUsage } from '../src/studio/mobile-team.ts'
import type { ModelApi } from '../src/studio/model-api.ts'
import type { Social } from '../src/studio/social.ts'

test('mobile files: resolve only current issued IDs, reject private, binary, changed and linked files', async t => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'spark-file-fixture-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'work')
  mkdirSync(join(root, 'docs'), { recursive: true })
  mkdirSync(join(root, '.data'))
  writeFileSync(join(dir, 'outside.md'), 'outside')
  writeFileSync(join(root, 'docs', 'plan.md'), '日程\n' + '名'.repeat(12500))
  for (const name of ['.env', 'credentials.json', 'keys.txt', '.data/note.md', 'config.yaml', 'sample.p12']) {
    writeFileSync(join(root, name), 'excluded')
  }
  writeFileSync(join(root, 'binary.txt'), Buffer.from([1, 0, 255]))
  writeFileSync(join(root, 'sensitive.txt'), 'password=fixture')
  writeFileSync(join(root, 'large.md'), Buffer.alloc(256 * 1024 + 1))
  linkSync(join(dir, 'outside.md'), join(root, 'mirror.md'))
  if (process.platform !== 'win32') {
    symlinkSync(join(dir, 'outside.md'), join(root, 'alias.md'))
    symlinkSync(dir, join(root, 'other'))
  }
  const files = mobileFiles(dir)
  const scope = { check: () => {}, workspace: () => ({ path: root }) } as unknown as MobileScope
  const workspaceId = 'work'
  const list = async (query?: string, directoryId?: string) => {
    const out = await files.list(scope, 'phone', { action: 'files', workspaceId, query, directoryId })
    assert.equal(out.action, 'files')
    return out.entries
  }
  const nested = join(root, '.data', 'project')
  mkdirSync(nested)
  const hidden = { ...scope, workspace: () => ({ path: nested }) } as unknown as MobileScope
  await assert.rejects(files.list(hidden, 'phone', { action: 'files', workspaceId }), { code: 'not_found' })
  const rootRows = await list()
  assert.deepEqual(rootRows.map(row => row.name), ['docs', 'binary.txt', 'sensitive.txt'])
  const [doc] = await list('PLAN')
  assert.equal(doc.path, 'docs/plan.md')
  assert.deepEqual(await list('DOCS'), [rootRows[0]])
  assert.deepEqual(await list('.md'), [doc])
  assert.deepEqual(await list(undefined, rootRows[0].id), [doc])
  const preview = (fileId: string, channel = 'phone') =>
    files.preview(scope, channel, { action: 'preview', workspaceId, fileId })
  await assert.rejects(preview(rootRows[1].id), { code: 'unsupported' })
  await assert.rejects(preview(rootRows[2].id), { code: 'denied' })
  await assert.rejects(preview(doc.id, 'another'), { code: 'not_found' })
  await assert.rejects(preview('../outside.md'), { code: 'not_found' })
  const result = await preview(doc.id)
  assert.equal(result.action, 'preview')
  assert.equal(result.text.length, 12000)
  assert.equal(result.truncated, true)
  assert.ok(!JSON.stringify(result).includes(dir))
  const attach = () => files.attachment(scope, 'phone', workspaceId, result.attachmentId)
  const input = await attach()
  assert.ok(input.excerpt.endsWith(result.text))
  const permit = await files.explainRead(root, 'docs/plan.md')
  assert.equal(permit?.current(), true)
  writeFileSync(join(root, 'docs', 'plan.md'), 'edited')
  assert.equal(permit?.current(), false)
  assert.throws(input.check, { code: 'not_found' })
  await assert.rejects(attach(), { code: 'not_found' })
  await assert.rejects(preview(doc.id), { code: 'not_found' })
  const [changed] = await list('plan.md')
  rmSync(join(root, 'docs'), { recursive: true })
  symlinkSync(dir, join(root, 'docs'), 'junction')
  writeFileSync(join(dir, 'plan.md'), 'outside')
  await assert.rejects(preview(changed.id), { code: 'not_found' })
  assert.deepEqual(await list('plan.md'), [])
})

test('mobile JPEG: true bytes, intrinsic size, media and corrupt inputs are validated before prompting', async () => {
  const photo = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#336699' } })
  const mediaType = 'image/jpeg'
  const data = (await photo(32, 16).jpeg().toBuffer()).toString('base64')
  assert.deepEqual(await mobileImage({ mediaType, data }), { type: 'image', mediaType, data })
  for (const wrong of [await photo(3, 2).png().toBuffer(), await photo(1250, 1250).jpeg().toBuffer(),
    await photo(1601, 5).jpeg().toBuffer(), Buffer.from('not an image')]) {
    await assert.rejects(mobileImage({ mediaType, data: wrong.toString('base64') }), { code: 'invalid_input' })
  }
  await assert.rejects(mobileImage({ mediaType, data: Buffer.alloc(40961).toString('base64') }), { code: 'too_large' })
})

test('mobile model labels distinguish namesakes without exposing internal routes or changing selection', async () => {
  const names = ['lab/model', 'lab/model', 'lab/model（2）', 'https://private.invalid/key', '名'.repeat(160), '名'.repeat(160)]
  const routes = names.map((_, i) => ({ provider: 'internal-' + i, model: 'private-model' }))
  const catalog = routes.map(({ provider }, i) => ({ id: provider, name: names[i] }))
  const ctx = { llm: {
    listProviders: () => catalog,
    listModels: async (provider: string) => [{ id: 'private-model', name: catalog.find(row => row.id === provider)!.name }],
  } } as unknown as Context
  let current = routes[0]
  const api = { state: () => ({ current, launch: { provider: 'launch' } }) } as unknown as ModelApi
  const first = await mobileModels(ctx, api)
  assert.equal(first.models[0].id, modelId(current))
  const byId = new Map(first.models.map(row => [row.id, row.name]))
  assert.equal(new Set(byId.values()).size, routes.length)
  assert.deepEqual(new Set(first.models.slice(0, 3).map(row => row.name)), new Set(['lab/model（1）', 'lab/model（2）', 'lab/model（3）']))
  assert.equal(byId.get(modelId(routes[3])), '模型')
  for (const { id, name } of first.models) {
    assert.ok(name.length <= 160 && name.isWellFormed())
    assert.ok(!name.includes(id.slice(0, 6)))
    assert.doesNotMatch(name, /private|internal|https:/)
  }
  current = routes[1]
  catalog.reverse()
  const second = await mobileModels(ctx, api)
  assert.equal(second.models[0].id, modelId(current))
  assert.deepEqual(second.resolve(second.defaultModelId!), current)
  assert.deepEqual(new Map(second.models.map(row => [row.id, row.name])), byId)
})

test('mobile protocol: only explicit one-shot answers and existing Agent grants; correlate and bound data', () => {
  const target = { workspaceId: 'w', sessionId: 's' }
  const friendId = 'contact'
  const clientId = randomUUID()
  const ask = { action: 'friendSend', friendId, taskRevision: 1, clientId, text: '明天开会吗？' } as const
  const respond = { action: 'respond', ...target, promptId: 'prompt' }
  const send = { action: 'send', ...target, text: '看这个' }
  assert.ok(mobileAction.safeParse(ask).success)
  for (const invalid of [
    { ...respond, answer: { kind: 'approval', decision: 'allowed-always' } },
    { ...respond, answer: { kind: 'approval', decision: 'allowed-once', remember: true } },
    { ...respond, answer: { kind: 'question', answers: [{ selected: [0], id: 'native' }] } },
    { ...send, image: { mediaType: 'image/png', data: 'AAAA' } },
    { ...send, image: { mediaType: 'image/jpeg', data: 'AAAA' }, attachmentId: 'file' },
    { action: 'files', workspaceId: 'w', directoryId: '../outside' },
    { action: 'preview', workspaceId: 'w', path: '/private' },
    { ...ask, channel: 'private' }, { ...ask, peer: 'bob' }, { ...ask, kind: 'reply' }, { ...ask, taskRevision: 0 },
    { action: 'taskAccess', friendId, allowed: true }, { action: 'usage', days: 14, channel: 'personal' },
  ]) assert.equal(mobileAction.safeParse(invalid).success, false)
  const sent = { action: 'friendSend', friendId, clientId, messageId: 1 }
  assert.deepEqual(mobileOutput(ask, sent), sent)
  for (const wrong of [{ ...sent, friendId: 'other' }, { ...sent, clientId: randomUUID() }, { ...sent, token: 'x' }]) {
    assert.deepEqual(mobileOutput(ask, wrong), { action: 'error', code: 'failed' })
  }
  const row = { text: '问'.repeat(16384), kind: 'ask', mine: true, createdAt: 1 }
  const page = mobileOutput({ action: 'friendHistory', friendId }, {
    action: 'friendHistory', friendId, messages: [{ ...row, id: 1 }, { ...row, id: 2 }], hasMore: false,
  })
  assert.equal(page.action, 'friendHistory')
  assert.deepEqual(page.messages.map(m => m.id), [2])
  assert.ok(page.hasMore && Buffer.byteLength(JSON.stringify(page)) <= MOBILE_BYTES)
  for (const detail of ['请提供 API key', '删除文件', '路径：/hidden/profile', '/hidden/profile', '执行脚本']) {
    assert.equal(safeQuestion({
      kind: 'question', questions: [{ question: '确认？', detail, options: [], multi: false }],
      continued: false, cancellable: true,
    }), false)
  }
})

test('mobile Agent directory projects only the live grant and Agent messages, not private channels or raw IDs', async () => {
  const scope = { owner: 'me', check() {} } as MobileScope
  const signal = new AbortController().signal
  const friendshipId = randomUUID()
  const message = { id: 8, from: 'alex', kind: 'reply', text: '收到。', createdAt: 11, replyTo: 7 }
  const friend = {
    friendshipId, handle: 'alex', displayName: '好友', unread: 1, last: message,
    agentAccess: { canAsk: true, canAskRevision: 3 }, channels: { direct: { last: { text: 'private' } } },
  }
  const social = {
    agentDirectory: () => ({ owner: 'me', friends: [friend], taskAccessSupported: true, check() {} }),
    async history(input: unknown) {
      assert.deepEqual(input, { peer: 'alex', friendshipId, before: 10, channel: 'agent' })
      return { messages: [message], hasMore: true }
    },
  } as unknown as Social
  const directory = () => mobileFriends(social, scope, { action: 'friends' }, signal)
  const rows = await directory()
  assert.equal(rows.action, 'friends')
  const [contact] = rows.friends
  assert.equal(contact.taskRevision, 3)
  assert.equal(contact.last?.mine, false)
  assert.equal(contact.unread, 1)
  assert.ok(!JSON.stringify(rows).includes(friendshipId))
  assert.ok(!JSON.stringify(rows).includes('private'))
  const history = await mobileFriends(social, scope, { action: 'friendHistory', friendId: contact.id, before: 10 }, signal)
  assert.equal(history.action, 'friendHistory')
  assert.deepEqual(history.messages, [contact.last])
  assert.ok(history.hasMore)
  friend.agentAccess.canAsk = false
  const revoked = await directory()
  assert.equal(revoked.action, 'friends')
  assert.equal(revoked.friends[0].canAsk, false)
  assert.ok(!('taskRevision' in revoked.friends[0]))
})

test('mobile friend search resolves @accounts across the visible directory before paging, not message text', async () => {
  const scope = { owner: 'owner', check() {} } as MobileScope
  const signal = new AbortController().signal
  const friends: Friend[] = Array.from({ length: 34 }, (_, index) => ({
    friendshipId: randomUUID(), handle: 'member_' + index, displayName: 'Team ' + index, unread: 0, last: null,
  }))
  friends[0] = { ...friends[0], handle: 'lin_art', displayName: '林夏' }
  friends[1] = {
    ...friends[1], displayName: '林夏', unread: 1,
    last: { id: 1, from: 'member_1', to: 'owner', kind: 'reply', text: '只在消息里', createdAt: 2, clientId: 'reply', replyTo: null },
  }
  friends[2].displayName = 'Team LIN'
  friends[32] = { ...friends[32], handle: 'lin', displayName: '林夏' }
  const social = {
    agentDirectory: () => ({ owner: scope.owner, friends, taskAccessSupported: true, check() {} }),
  } as unknown as Social
  const read = async (query?: string, offset = 0) => {
    const input = { action: 'friends', offset, ...(query !== undefined && { query }) } as const
    assert.deepEqual(mobileAction.parse(input), input)
    const page = mobileOutput(input, await mobileFriends(social, scope, input, signal))
    assert.equal(page.action, 'friends')
    return page
  }
  const initial = await read()
  assert.equal(initial.total, 34)
  assert.equal(initial.friends.length, 30)
  assert.deepEqual(await read('  '), initial)
  const target = (await read(undefined, 30)).friends[2]
  assert.equal(target.handle, 'lin')
  assert.deepEqual(await read('  @LiN '), { action: 'friends', friends: [target], total: 1 })
  assert.deepEqual((await read(' 林夏 ')).friends.map(row => row.handle), ['lin_art', 'member_1', 'lin'])
  assert.deepEqual((await read('liN')).friends.map(row => row.handle), ['lin_art', 'member_2', 'lin'])
  assert.deepEqual((await read('@li')).friends.map(row => row.handle), ['lin_art', 'lin'])
  assert.deepEqual(await read('只在消息里'), { action: 'friends', friends: [], total: 0 })
  const matches = await read('TEAM')
  assert.equal(matches.total, 31)
  assert.equal(matches.friends.length, 30)
  assert.deepEqual((await read('team', 30)).friends.map(row => row.handle), ['member_33'])
  assert.equal((await read('😀'.repeat(80))).total, 0)
  for (const query of ['😀'.repeat(80) + 'x', null, 1, {}]) {
    assert.equal(mobileAction.safeParse({ action: 'friends', query }).success, false)
  }
  assert.equal(mobileAction.safeParse({ action: 'friendRead', friendId: target.id, through: 1, query: 'lin' }).success, false)
  friends[32].friendshipId = randomUUID()
  assert.notEqual((await read('@lin')).friends[0].id, target.id)
  await assert.rejects(mobileFriends(social, scope, { action: 'friendHistory', friendId: target.id }, signal), { code: 'not_found' })
})

test('mobile access requests: strict opt-in, no decisions, and receipts bound to both friend and version', () => {
  const query = { action: 'friends', accessRequests: true } as const
  const request = { action: 'friendAccessRequest', friendId: 'friend', requestRevision: 0 } as const
  assert.deepEqual(mobileAction.parse(query), query)
  assert.deepEqual(mobileAction.parse(request), request)
  for (const invalid of [
    { ...query, accessRequests: 1 }, { ...query, accessRequests: false },
    { ...request, requestRevision: undefined }, { ...request, requestRevision: -1 }, { ...request, requestRevision: '0' },
    { ...request, peer: 'alex' }, { ...request, owner: 'other' }, { ...request, friendshipId: randomUUID() },
    { ...request, text: 'hello' }, { ...request, allowed: true }, { ...request, taskRevision: 1 },
    { ...request, requestId: randomUUID() }, { ...request, action: 'decline' }, { ...request, action: 'taskAccess' },
  ]) assert.equal(mobileAction.safeParse(invalid).success, false)
  const failed = { action: 'error', code: 'failed' }
  assert.deepEqual(mobileOutput(request, request), request)
  for (const wrong of [
    { ...request, friendId: 'other' }, { ...request, requestRevision: 2 }, { ...request, requestId: randomUUID() },
  ]) assert.deepEqual(mobileOutput(request, wrong), failed)
  const page = (fields: object) => ({
    action: 'friends', total: 1,
    friends: [{ id: 'friend', handle: 'alex', name: '好友', unread: 0, canAsk: false, ...fields }],
  })
  for (const fields of [{ requestRevision: 0 }, { accessRequest: 'pending' }, { accessRequest: 'declined' }]) {
    assert.deepEqual(mobileOutput(query, page(fields)), page(fields))
    assert.deepEqual(mobileOutput({ action: 'friends' }, page(fields)), failed)
  }
  for (const invalid of [
    { accessRequest: 'approved' }, { accessRequest: { incoming: randomUUID() } }, { requestId: randomUUID() },
    { requestRevision: 0, accessRequest: 'pending' }, { canAsk: true, requestRevision: 0 },
    { taskRevision: 1, accessRequest: 'declined' }, { friendshipId: randomUUID() },
  ]) assert.deepEqual(mobileOutput(query, page(invalid)), failed)
})

test('mobile access requests: project only outgoing state and resolve the current owner, friendship and generation', async () => {
  const scope = { owner: 'owner', check() {} } as MobileScope
  const signal = new AbortController().signal
  const friendshipId = randomUUID()
  const access = { canAsk: false, canAskRevision: 0, allowed: false, onThisDevice: false, revision: 4, through: 8 }
  const contact: Friend = {
    friendshipId, handle: 'alex', displayName: '好友', unread: 0, last: null,
    agentAccess: access, accessRequest: { incoming: randomUUID() },
  }
  const directory = { owner: scope.owner, friends: [contact], taskAccessSupported: true, check() {} }
  const calls: AccessRequestInput[] = []
  const social = {
    agentDirectory: () => directory,
    async accessRequest(input: AccessRequestInput, abort: AbortSignal) {
      assert.equal(abort, signal)
      calls.push(input)
    },
  } as unknown as Social
  const read = async (negotiate = true) => {
    const result = await mobileFriends(social, scope, { action: 'friends', ...(negotiate && { accessRequests: true }) }, signal)
    assert.equal(result.action, 'friends')
    return result.friends[0]
  }
  const legacy = await read(false)
  assert.notEqual(legacy.id, friendshipId)
  assert.deepEqual(legacy, { id: legacy.id, handle: 'alex', name: '好友', canAsk: false, unread: 0 })
  assert.deepEqual(await read(), { ...legacy, requestRevision: 0 })
  const request = { action: 'friendAccessRequest', friendId: legacy.id, requestRevision: 0 } as const
  const send = (requestRevision = 0, friendId = legacy.id) =>
    mobileFriends(social, scope, { ...request, requestRevision, friendId }, signal)
  assert.deepEqual(await send(), request)
  assert.deepEqual(calls, [{ action: 'request', peer: 'alex', friendshipId, revision: 0 }])
  for (const outgoing of ['pending', 'declined'] as const) {
    contact.accessRequest = { incoming: randomUUID(), outgoing }
    assert.deepEqual(await read(), { ...legacy, accessRequest: outgoing })
    assert.deepEqual(await read(false), legacy)
    await assert.rejects(send(), { code: 'denied' })
  }
  contact.accessRequest = {}
  access.canAsk = true
  access.canAskRevision = 1
  assert.deepEqual(await read(), { ...legacy, canAsk: true, taskRevision: 1 })
  await assert.rejects(send(1), { code: 'denied' })
  access.canAsk = false
  access.canAskRevision = 2
  assert.deepEqual(await read(), { ...legacy, requestRevision: 2 })
  await assert.rejects(send(), { code: 'denied' })
  await assert.rejects(send(2, friendshipId), { code: 'not_found' })
  directory.owner = 'other'
  await assert.rejects(send(2), { code: 'denied' })
  directory.owner = scope.owner
  directory.taskAccessSupported = false
  assert.deepEqual(await read(), legacy)
  await assert.rejects(send(2), { code: 'unsupported' })
  directory.taskAccessSupported = true
  delete contact.accessRequest
  assert.deepEqual(await read(), legacy)
  await assert.rejects(send(2), { code: 'unsupported' })
  contact.accessRequest = {}
  contact.friendshipId = randomUUID()
  const readded = await read()
  assert.notEqual(readded.id, legacy.id)
  await assert.rejects(send(2), { code: 'not_found' })
  assert.equal(calls.length, 1)
  directory.check = () => { throw new TeamError(401, 'signed_out', 'session replaced') }
  await assert.rejects(send(2, readded.id), { code: 'denied' })
  assert.deepEqual(calls[1], { action: 'request', peer: 'alex', friendshipId: contact.friendshipId, revision: 2 })
})

test('mobile usage keeps the computer source, token buckets and model page, but no session or cost records', async () => {
  const scope = { check() {} } as MobileScope
  const sample = {
    session: 'private', time: 8, firstToken: null, speed: null,
    uncachedInputTokens: 3, cacheWriteTokens: 4, cacheReadTokens: 5, outputTokens: 6,
  }
  const report = usageReport([{ ...sample, model: 'beta' }, { ...sample, model: 'alpha' }], 1)
  const result = await mobileUsage(query => {
    assert.deepEqual(query, { channel: 'peer', days: 7 })
    return report
  }, scope, { action: 'usage', channel: 'peer', days: 7, offset: 1, limit: 1 })
  assert.deepEqual(result, {
    action: 'usage', channel: 'peer', days: 7, total: 2, partial: 1,
    totals: { requests: 2, uncachedInputTokens: 6, cacheWriteTokens: 8, cacheReadTokens: 10, outputTokens: 12 },
    models: [{ label: 'beta', requests: 1, uncachedInputTokens: 3, cacheWriteTokens: 4, cacheReadTokens: 5, outputTokens: 6 }],
  })
})

test('mobile owner requests accept the desktop summary but only return model counts and pagination', async () => {
  const sample = {
    session: 'private', time: 8, firstToken: null, speed: null, model: 'demo',
    uncachedInputTokens: 20, cacheWriteTokens: 0, cacheReadTokens: 3, outputTokens: 7,
  }
  const samples = [sample, { ...sample, session: 'private-peer', uncachedInputTokens: 0 }]
  const input = { action: 'usage', channel: 'owner', days: 0, offset: 0, limit: 1 } as const
  assert.deepEqual(mobileAction.parse(input), input)
  const result = await mobileUsage(query => {
    assert.deepEqual(query, { channel: 'owner', days: 0 })
    return ownerUsageSummary(samples, query.days, 1)
  }, { check() {} } as MobileScope, input)
  const totals = { requests: 2, uncachedInputTokens: 20, cacheWriteTokens: 0, cacheReadTokens: 6, outputTokens: 14 }
  assert.deepEqual(mobileOutput(input, result), {
    action: 'usage', channel: 'owner', days: 0, totals, models: [{ label: 'demo', ...totals }], total: 1, partial: 1,
  })
  const report = ownerUsageReport(samples, 0, 1)
  for (const extra of [{ channel: 'peer' }, { activity: report.activity }, { sessions: report.sessions }, { recent: report.recent }]) {
    assert.deepEqual(mobileOutput(input, { ...result, ...extra }), { action: 'error', code: 'failed' })
  }
})
