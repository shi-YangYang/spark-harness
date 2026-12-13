import { strict as assert } from 'node:assert'
import { EventEmitter, once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { createRelay } from '../src/relay/index.ts'
import { TeamClient, TeamError, type Message, type SendMessage } from '../src/shared/team.ts'
import type { Exchange } from '../src/studio/agent-history.ts'
import { friendConversations } from '../src/studio/friend-conversations.ts'
import type { Responder } from '../src/studio/responder.ts'
import { Social } from '../src/studio/social.ts'

const password = 'fixture-password'
const alice = { handle: 'alice', displayName: '阿莉', password }
const bob = { handle: 'bob', displayName: '鲍勃', password }

async function pair(t: TestContext, respond: Responder) {
  const server = createRelay({ database: ':memory:' })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const relay = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const events = new EventEmitter()
  const notify = () => { events.emit('change') }
  async function until(condition: () => boolean) {
    const signal = AbortSignal.timeout(5000)
    while (!condition()) await once(events, 'change', { signal })
  }
  const aliceDb = new DatabaseSync(':memory:')
  const bobDb = new DatabaseSync(':memory:')
  const owner = new Social({ relay, db: aliceDb, notify, respond: async () => '本机助手' })
  const open = () => new Social({ relay, db: bobDb, notify, respond })
  let peer = open()
  t.after(async () => {
    await Promise.all([owner.close(), peer.close()])
    await server[Symbol.asyncDispose]()
    aliceDb.close()
    bobDb.close()
  })
  await Promise.all([owner.register(alice), peer.register(bob)])
  await owner.friend({ action: 'request', handle: bob.handle })
  await until(() => peer.state().snapshot?.incoming[0]?.handle === alice.handle)
  await peer.friend({ action: 'accept', handle: alice.handle })
  await until(() => owner.state().snapshot?.friends[0]?.handle === bob.handle)
  const friendshipId = peer.state().snapshot!.friends[0].friendshipId
  const toBob = { peer: 'bob', friendshipId }
  const toAlice = { peer: 'alice', friendshipId }
  let index = 0
  const send = (text: string, kind: 'ask' | 'text' = 'ask') =>
    owner.send({ ...toBob, text, kind, clientId: 'id-' + ++index })
  const replied = async (replyTo: number) =>
    until(() => owner.state().snapshot?.friends[0].last?.replyTo === replyTo)
  return { owner, get peer() { return peer }, toAlice, toBob, until, send, replied,
    restart() { peer = open() }, bobDb }
}

test('friend context: only a live owner can import, and cancellation or logout ends a pending choice', async t => {
  const p = await pair(t, async () => '不应触发')
  const tools = friendConversations(p.bobDb, p.peer, id => id === 'peer')
  const controller = new AbortController()
  const scope = { sessionId: 'native', signal: controller.signal }
  await p.until(() => p.peer.status === 'online')
  assert.equal(tools.contextSignal({ ...scope, sessionId: 'peer' }), undefined)
  const cancelled = tools.contextSignal(scope)!
  assert.equal(cancelled.aborted, false)
  controller.abort()
  assert.equal(cancelled.aborted, true)
  const current = { sessionId: 'native', signal: new AbortController().signal }
  const previous = tools.contextSignal(current)!
  await p.peer.logout()
  assert.equal(previous.aborted, true)
  assert.equal(tools.contextSignal(current), undefined)
  await p.peer.login({ handle: bob.handle, password })
  await p.until(() => p.peer.status === 'online')
  assert.equal(tools.contextSignal(current)?.aborted, false)
  assert.equal(previous.aborted, true)
})

test('friend tools: a send approval never crosses login, cancellation or an access revocation', async t => {
  const p = await pair(t, async () => '不应触发')
  const tools = friendConversations(p.bobDb, p.peer, id => id === 'peer')
  const controller = new AbortController()
  const scope = { sessionId: 'native', signal: controller.signal }
  const ready = () => p.until(() => p.peer.status === 'online' && !!p.peer.state().snapshot)
  await ready()
  assert.throws(() => tools.list({ ...scope, sessionId: 'peer' }), { code: 'not_owner' })
  await assert.rejects(tools.ask(scope, 'a', 'alice', '登录过期', async () => {
    await p.peer.logout()
    await p.peer.login({ handle: bob.handle, password })
    return true
  }), { code: 'session_changed' })
  await ready()
  const denied = await tools.ask(scope, 'b', 'alice', '预览已失效', async () => {
    await p.owner.agentAccess({ ...p.toBob, allowed: false })
    await p.owner.agentAccess({ ...p.toBob, allowed: true })
    await p.until(() => p.peer.state().snapshot?.friends[0].agentAccess?.canAskRevision === 2)
    return true
  })
  assert.equal(denied.status, 'denied')
  await assert.rejects(tools.ask(scope, 'c', 'alice', '已停止', async () => {
    controller.abort()
    return true
  }), { name: 'AbortError' })
  assert.deepEqual((await p.owner.history(p.toBob)).messages, [])
})

test('friend tools: recover an uncertain send after restart without relaying it twice or leaking across sessions', async t => {
  const p = await pair(t, async () => '不应触发')
  const open = () => friendConversations(p.bobDb, p.peer, () => false)
  const scope = { sessionId: 'native', signal: new AbortController().signal }
  const dispatch = TeamClient.prototype.send
  let attempts = 0
  t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, message: SendMessage) {
    const receipt = await dispatch.call(this, message)
    if (message.kind !== 'ask') return receipt
    attempts++
    throw new TeamError(503, 'unreachable', 'receipt lost')
  })
  await p.until(() => p.peer.status === 'online')
  const text = '复用发送标识'
  const result = await open().ask(scope, 'call-1', 'alice', text, async () => true)
  assert.equal(result.status, 'unconfirmed')
  const { id } = (await p.owner.history(p.toBob)).messages[0]
  await p.peer.close()
  await p.owner.answer({ ...p.toBob, id })
  await p.until(() => p.owner.state().snapshot?.friends[0].last?.replyTo === id)
  p.restart()
  await p.until(() => p.peer.status === 'online' && !!p.peer.state().snapshot)
  const tools = open()
  const answered = { id, status: 'answered', text: '本机助手' }
  assert.deepEqual(await tools.reply(scope), answered)
  assert.deepEqual(await tools.reply(scope, id), answered)
  assert.deepEqual(await tools.ask(scope, 'call-1', 'alice', text, async () => assert.fail()), answered)
  assert.equal(attempts, 1)
  assert.equal((await tools.reply({ ...scope, sessionId: 'unrelated' }, id)).status, 'denied')
  assert.equal((await tools.ask(scope, 'call-2', 'other', text, async () => assert.fail())).status, 'denied')
  assert.doesNotMatch(JSON.stringify(p.bobDb.prepare('SELECT * FROM local_friend_asks').all()), /复用发送标识|本机助手/)
  await p.peer.logout()
  await p.peer.login({ handle: alice.handle, password })
  await p.until(() => p.peer.status === 'online')
  await assert.rejects(tools.reply(scope, id), { code: 'friendship_changed' })
})

test('friend tools: signing out during delivery preserves the receipt lookup for the original owner', async t => {
  const p = await pair(t, async () => '不应触发')
  const tools = friendConversations(p.bobDb, p.peer, () => false)
  const scope = { sessionId: 'native', signal: new AbortController().signal }
  const dispatch = TeamClient.prototype.send
  t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, message: SendMessage) {
    const sent = await dispatch.call(this, message)
    await p.peer.logout()
    return sent
  })
  await p.until(() => p.peer.status === 'online')
  assert.equal((await tools.ask(scope, 'a', 'alice', '已投递', async () => true)).status, 'unconfirmed')
  await assert.rejects(tools.reply(scope), { code: 'signed_out' })
  await p.peer.login({ handle: bob.handle, password })
  await p.until(() => p.peer.status === 'online')
  const { id } = (await p.owner.history(p.toBob)).messages[0]
  assert.deepEqual(await tools.reply(scope), { id, status: 'pending' })
})

for (const change of ['logout', 'remove friend']) {
  test('friend tools: confirmed delivery stays sent after ' + change + ' before lookup', async t => {
    const p = await pair(t, async () => '不应触发')
    const tools = friendConversations(p.bobDb, p.peer, () => false)
    const scope = { sessionId: 'native', signal: new AbortController().signal }
    const lookup = t.mock.method(p.peer, 'agentReply')
    const receipt = p.bobDb.prepare('SELECT questionId FROM local_friend_asks')
    await p.until(() => p.peer.status === 'online')
    const sending = tools.ask(scope, 'a', 'alice', '已收到回执', async () => true)
    const id = await t.waitFor(() => {
      const value = receipt.get()?.questionId
      assert.ok(typeof value === 'number')
      return value
    })
    if (change === 'logout') await p.peer.logout()
    else await p.peer.friend({ action: 'remove', handle: 'alice', friendshipId: p.toAlice.friendshipId })
    const result = await sending
    assert.equal(result.status, 'sent')
    assert.ok('id' in result && result.id === id)
    assert.equal('text' in result, false)
    if (change === 'logout') {
      assert.equal(lookup.mock.callCount(), 0)
      await p.peer.login({ handle: bob.handle, password })
      await p.until(() => p.peer.status === 'online')
      assert.deepEqual(await tools.reply(scope), { id, status: 'pending' })
    }
  })
}

test('studio social: explicit consent, manual answers, offline catch-up and fresh friendship identity', async t => {
  const calls: number[] = []
  const p = await pair(t, async message => { calls.push(message.id); return '答复：' + message.text })
  const { owner, toAlice, toBob, until, send, replied } = p
  const token = p.bobDb.prepare('SELECT token FROM local_team').get()!.token
  assert.ok(token && !JSON.stringify(p.peer.state()).includes(String(token)))
  await assert.rejects(owner.login({ handle: 'bob', password }), { code: 'signed_in' })
  await assert.rejects(p.peer.history({ ...toAlice, friendshipId: 'stale' }), { code: 'friendship_changed' })
  const before = await send('授权之前')
  await until(() => p.peer.state().pending.includes(before.id))
  assert.deepEqual(p.peer.state().auto, [])
  await p.peer.auto({ ...toAlice, enabled: true })
  await send('只发私信', 'text')
  const after = await send('授权之后')
  await replied(after.id)
  assert.deepEqual(calls, [after.id])
  assert.equal((await owner.history(toBob)).messages.at(-1)?.text, '答复：授权之后')
  await p.peer.read({ ...toAlice, through: after.id })
  assert.equal(p.peer.state().snapshot?.friends[0].unread, 0)
  await p.peer.answer({ ...toAlice, id: before.id })
  await replied(before.id)
  assert.deepEqual(calls, [after.id, before.id])
  await assert.rejects(p.peer.answer({ ...toAlice, id: before.id }), { code: 'unknown_request' })

  await p.peer.close()
  // Upgrade a pre-permission database: an unchanged relationship retains its consent cursor.
  p.bobDb.exec('ALTER TABLE local_grants DROP COLUMN revision')
  const offline = await send('掉线期间')
  p.restart()
  await replied(offline.id)
  assert.deepEqual(p.peer.state().auto, [toAlice.friendshipId])
  assert.deepEqual(calls, [after.id, before.id, offline.id])

  const remove = { action: 'remove', handle: bob.handle, friendshipId: toBob.friendshipId } as const
  await owner.friend(remove)
  await until(() => p.peer.state().snapshot?.friends.length === 0)
  await owner.friend({ action: 'request', handle: bob.handle })
  await until(() => p.peer.state().snapshot?.incoming.length === 1)
  await p.peer.friend({ action: 'accept', handle: alice.handle })
  await until(() => owner.state().snapshot?.friends.length === 1)
  assert.deepEqual(p.peer.state().auto, [])
  await assert.rejects(send('旧会话'), { code: 'friendship_changed' })
  assert.throws(() => p.peer.pendingQuestion({ ...toAlice, id: before.id }), { code: 'friendship_changed' })
  assert.notEqual(p.peer.state().snapshot?.friends[0].friendshipId, toAlice.friendshipId)
  const current = owner.state().snapshot!.friends[0].friendshipId
  await owner.auto({ peer: bob.handle, friendshipId: current, enabled: true })
  await assert.rejects(owner.friend(remove), { code: 'friendship_changed' })
  assert.deepEqual(owner.state().auto, [current])
})

test('studio social: only earlier completed turns from this direction and grant enter the next question', async t => {
  const contexts: Exchange[][] = []
  const p = await pair(t, async (request, _signal, prior) => {
    contexts.push(await prior())
    return '答复：' + request.text
  })
  const answer = async (message: Message) => {
    await p.peer.answer({ ...p.toAlice, id: message.id })
    await p.replied(message.id)
    await p.until(() => !p.peer.state().answering.length)
  }
  const first = await p.send('上次约在几点？')
  await answer(first)
  await p.send('私信内容', 'text')
  await p.send('未答提问')
  const reverse = await p.peer.send({ ...p.toAlice, kind: 'ask', clientId: 'back', text: '反向提问' })
  await p.owner.answer({ ...p.toBob, id: reverse.id })
  await p.until(() => p.peer.state().snapshot?.friends[0].last?.replyTo === reverse.id)
  const current = await p.send('接着上次讨论')
  await answer(await p.send('较晚发出却先答的问题'))
  await answer(current)
  const prior = [{ question: first.text, answer: '答复：' + first.text }]
  assert.deepEqual(contexts, [[], prior, prior])
  const input = { ...p.toBob, clientId: current.clientId }
  assert.deepEqual(await p.owner.agentReply(input), { id: current.id, status: 'answered', text: '答复：' + current.text })
  await p.peer.agentAccess({ ...p.toAlice, allowed: false })
  await p.peer.agentAccess({ ...p.toAlice, allowed: true })
  await p.until(() => p.owner.state().snapshot?.friends[0].agentAccess?.canAsk === true)
  await answer(await p.send('重新开始'))
  assert.deepEqual(contexts[3], [])
  await assert.rejects(p.owner.agentReply({ ...input, friendshipId: 'stale' }), { code: 'friendship_changed' })

  // A reply that has been fetched but not yet handed to the tool cannot survive account replacement.
  const fetched = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const get = TeamClient.prototype.agentReply
  t.mock.method(TeamClient.prototype, 'agentReply', async function (this: TeamClient, ...args: Parameters<typeof get>) {
    const reply = await get.call(this, ...args)
    fetched.resolve()
    await release.promise
    return reply
  })
  const late = p.owner.agentReply(input)
  await fetched.promise
  await p.owner.logout()
  release.resolve()
  await assert.rejects(late, { code: 'session_changed' })
  await assert.rejects(p.owner.agentReply(input), { code: 'signed_out' })
})

test('studio social: close during manual generation, discard queued questions and reopen without automatic consent', async t => {
  const started = Promise.withResolvers<AbortSignal>()
  const late = Promise.withResolvers<string>()
  const calls: number[] = []
  const p = await pair(t, async (request, signal) => {
    calls.push(request.id)
    started.resolve(signal)
    return late.promise
  })
  const first = await p.send('手动答复中')
  const second = await p.send('待答')
  const question = { ...p.toAlice, id: first.id }
  await p.peer.answer(question)
  const signal = await started.promise
  try {
    await p.peer.agentAccess({ ...p.toAlice, allowed: false, revision: 0 })
    assert.ok(signal.aborted)
    assert.deepEqual(p.peer.state().pending, [])
    await p.until(() => p.owner.state().snapshot?.friends[0].agentAccess?.canAsk === false)
    await assert.rejects(p.send('被拒'), { code: 'agent_access_denied' })
    await assert.rejects(p.peer.auto({ ...p.toAlice, enabled: true }), { code: 'agent_access_denied' })
    await assert.rejects(p.peer.agentAccess({ ...p.toAlice, allowed: true, revision: 0 }), { code: 'agent_access_changed' })
    const dm = await p.send('私信', 'text')
    assert.equal(dm.kind, 'text')
    assert.deepEqual((await p.owner.history(p.toBob)).messages, [first, second, dm])
    await p.peer.agentAccess({ ...p.toAlice, allowed: true, revision: 1 })
    await p.until(() => p.owner.state().snapshot?.friends[0].agentAccess?.canAsk === true)
    await assert.rejects(p.peer.answer(question), { code: 'unknown_request' })
    await assert.rejects(p.peer.auto({ ...p.toAlice, enabled: true, revision: 0 }), { code: 'agent_access_changed' })
  } finally { late.resolve('迟到的结果') }
  await p.until(() => !p.peer.state().answering.length)
  const next = await p.send('重新提问')
  await p.until(() => p.peer.state().pending.includes(next.id))
  assert.deepEqual(p.peer.state().pending, [next.id])
  assert.deepEqual(p.peer.state().auto, [])
  assert.deepEqual(p.peer.state().resendIds, {})
  assert.deepEqual(calls, [first.id])
  assert.equal((await p.owner.history(p.toBob)).messages.some(m => m.kind === 'reply'), false)
})

test('studio social: missing an entire revoke/reopen interval while offline still retires the grant', async t => {
  const calls: number[] = []
  const p = await pair(t, async request => { calls.push(request.id); return '答复' })
  const guest = new TeamClient(p.peer.relay)
  const other = new TeamClient(p.peer.relay, (await guest.login({ handle: bob.handle, password })).token)
  const { peer, friendshipId } = p.toAlice
  await p.peer.auto({ ...p.toAlice, enabled: true })
  await p.peer.close()
  // No messages at revocation: a comparison of message cursors alone could not detect this.
  await other.agentAccess(peer, friendshipId, false)
  await p.until(() => p.owner.state().snapshot?.friends[0].agentAccess?.canAsk === false)
  await other.agentAccess(peer, friendshipId, true)
  await p.until(() => p.owner.state().snapshot?.friends[0].agentAccess?.canAsk === true)
  const next = await p.send('新请求')
  p.restart()
  await p.until(() => p.peer.state().pending.includes(next.id))
  assert.deepEqual(p.peer.state().auto, [])
  assert.deepEqual(p.bobDb.prepare('SELECT * FROM local_grants').all(), [])
  await p.peer.auto({ ...p.toAlice, enabled: true, revision: 2 })
  await p.peer.close()
  const later = await p.send('重新授权后')
  p.restart()
  await p.replied(later.id)
  assert.deepEqual(calls, [later.id])
  assert.deepEqual(p.peer.state().pending, [next.id])
})

test('studio social: pending questions are scoped, independent of reads and answered only once', async t => {
  const calls: number[] = []
  const gate = Promise.withResolvers<string>()
  const { peer, send, until, toAlice, toBob } = await pair(t, async request => {
    calls.push(request.id)
    return gate.promise
  })
  const { relay } = peer.state()
  const { token } = await new TeamClient(relay).register({ handle: 'carol', displayName: '卡萝', password })
  const carol = new TeamClient(relay, token)
  await carol.friend('request', bob.handle)
  await until(() => peer.state().snapshot?.incoming[0]?.handle === 'carol')
  await peer.friend({ action: 'accept', handle: 'carol' })
  const friendshipId = peer.state().snapshot!.friends.find(f => f.handle === 'carol')!.friendshipId
  const first = await send('最早的提问')
  const other = await carol.send({ to: bob.handle, friendshipId, text: '另一会话', kind: 'ask', clientId: 'other' })
  const second = await send('第二条提问')
  const latest = await send('后续私信', 'text')
  await until(() => peer.state().snapshot?.friends[0].last?.id === latest.id && peer.state().pending.length === 3)
  await peer.read({ ...toAlice, through: latest.id })

  const state = peer.state()
  assert.deepEqual(state.pending, [first.id, other.id, second.id])
  assert.deepEqual(state.pendingByFriend, { [toAlice.friendshipId]: [first.id, second.id], [friendshipId]: [other.id] })
  assert.doesNotMatch(JSON.stringify(state), /最早的提问|第二条提问/)
  const input = { ...toAlice, id: first.id }
  assert.deepEqual(peer.pendingQuestion(input), { id: first.id, text: first.text, createdAt: first.createdAt })
  for (const id of [other.id, latest.id]) {
    assert.throws(() => peer.pendingQuestion({ ...toAlice, id }), { code: 'unknown_request' })
  }
  assert.deepEqual(calls, [])
  try {
    await Promise.all([peer.answer(input), peer.answer(input)])
    assert.deepEqual(calls, [first.id])
    assert.deepEqual(peer.state().answering, [first.id])
  } finally {
    gate.resolve('答复')
  }
  await until(() => !peer.state().pending.includes(first.id))
  assert.throws(() => peer.pendingQuestion(input), { code: 'unknown_request' })
  assert.deepEqual(peer.state().pendingByFriend, { [toAlice.friendshipId]: [second.id], [friendshipId]: [other.id] })
  await peer.logout()
  assert.deepEqual(peer.state().pendingByFriend, {})
  assert.throws(() => peer.pendingQuestion({ ...toAlice, id: second.id }), { code: 'signed_out' })
  await peer.login({ handle: alice.handle, password })
  assert.throws(() => peer.pendingQuestion({ ...toBob, id: second.id }), { code: 'unknown_request' })
})

test('studio social: failed automatic calls are not replayed; revocation and logout abort jobs', async t => {
  const attempts: string[] = []
  const slow = Promise.withResolvers<AbortSignal>()
  const logout = Promise.withResolvers<AbortSignal>()
  const p = await pair(t, async (request, signal) => {
    attempts.push(request.text)
    if (attempts.length === 1) throw new Error('private provider details')
    if (request.text === '撤销' || request.text === '退出') {
      const gate = request.text === '撤销' ? slow : logout
      gate.resolve(signal)
      await once(signal, 'abort', { signal: AbortSignal.timeout(5000) })
    }
    return '替代回复'
  })
  const { owner, toAlice, toBob, until, send, replied } = p
  await p.peer.auto({ ...toAlice, enabled: true })
  const failed = await send('首次失败')
  await until(() => Boolean(p.peer.state().failures[failed.id]))
  assert.doesNotMatch(p.peer.state().failures[failed.id], /private provider/)
  await p.peer.close()
  p.restart()
  await until(() => p.peer.state().pending.includes(failed.id))
  const next = await send('另一条')
  await replied(next.id)
  assert.deepEqual(attempts, ['首次失败', '另一条'])
  await p.peer.answer({ ...toAlice, id: failed.id })
  await replied(failed.id)
  const revoked = await send('撤销')
  const signal = await slow.promise
  await p.peer.auto({ ...toAlice, enabled: false })
  assert.equal(signal.aborted, true)
  await until(() => !p.peer.state().answering.length)
  await p.peer.auto({ ...toAlice, enabled: true })
  const last = await send('退出')
  const pending = await logout.promise
  await p.peer.logout()
  assert.equal(pending.aborted, true)
  assert.equal(p.peer.state().status, 'signed-out')
  assert.equal(p.bobDb.prepare('SELECT * FROM local_team').get(), undefined)
  await p.peer.login({ handle: 'bob', password })
  assert.deepEqual(p.peer.state().auto, [])
  assert.deepEqual(p.peer.state().pending, [revoked.id, last.id])
  assert.equal((await owner.history(toBob)).messages.at(-1)?.id, last.id)
})

test('studio social: stop just one automatic generation, discard its late result and drain the queue', async t => {
  const started = Promise.withResolvers<AbortSignal>()
  const late = Promise.withResolvers<string>()
  const calls: number[] = []
  const p = await pair(t, async (request, signal) => {
    calls.push(request.id)
    if (calls.length > 1) return '继续答复'
    started.resolve(signal)
    return late.promise
  })
  await p.peer.auto({ ...p.toAlice, enabled: true })
  const first = await p.send('请停止这一条')
  const signal = await started.promise
  const next = await p.send('下一条')
  await p.until(() => p.peer.state().pending.includes(next.id))
  try {
    const stage = p.peer.state().answerStage
    assert.ok(stage?.phase === 'generating')
    const input = { ...p.toAlice, id: first.id, runId: stage.runId }
    assert.throws(() => p.peer.cancelAnswer({ ...input, friendshipId: 'old' }), { code: 'friendship_changed' })
    assert.throws(() => p.peer.cancelAnswer({ ...input, peer: 'carol' }), { code: 'friendship_changed' })
    assert.throws(() => p.peer.cancelAnswer({ ...input, id: next.id }), { code: 'answer_changed' })
    assert.equal(signal.aborted, false)
    p.peer.cancelAnswer(input)
    assert.equal(signal.aborted, true)
    assert.deepEqual(p.peer.state().answerStage, { phase: 'stopping' })
    assert.throws(() => p.peer.cancelAnswer(input), { code: 'answer_changed' })
    assert.deepEqual(calls, [first.id])
  } finally { late.resolve('迟到的结果') }
  await p.replied(next.id)
  await p.until(() => !p.peer.state().answering.length)
  assert.deepEqual(p.peer.state().auto, [p.toAlice.friendshipId])
  assert.deepEqual(p.peer.state().pending, [first.id])
  assert.deepEqual(p.peer.state().stopped, [first.id])
  assert.deepEqual(p.peer.state().resendIds, {})
  await p.peer.close()
  const last = await p.send('重启后继续')
  p.restart()
  await p.replied(last.id)
  assert.deepEqual(calls, [first.id, next.id, last.id])
  const { messages } = await p.owner.history(p.toBob)
  assert.deepEqual(messages.filter(m => m.kind === 'reply').map(m => m.replyTo), [next.id, last.id])
})

test('studio social: a stale stop cannot cancel a manual retry, delivery or resend', async t => {
  const started = Promise.withResolvers<void>()
  const generated = Promise.withResolvers<string>()
  const sending = Promise.withResolvers<void>()
  const fail = Promise.withResolvers<void>()
  const resend = Promise.withResolvers<void>()
  let calls = 0
  const p = await pair(t, async (_, signal) => {
    if (++calls > 1) return generated.promise
    started.resolve()
    await once(signal, 'abort', { signal: AbortSignal.timeout(5000) })
    signal.throwIfAborted()
    return '不应送达'
  })
  const { id } = await p.send('手动答复')
  const question = { ...p.toAlice, id }
  await p.peer.answer(question)
  await started.promise
  const first = p.peer.state().answerStage
  assert.ok(first?.phase === 'generating')
  const old = { ...question, runId: first.runId }
  p.peer.cancelAnswer(old)
  await p.until(() => !p.peer.state().answering.length)
  assert.deepEqual(p.peer.state().stopped, [id])
  const send = TeamClient.prototype.send
  let attempts = 0
  t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, body: SendMessage) {
    if (++attempts === 1) {
      sending.resolve()
      await fail.promise
      throw new Error('offline')
    }
    await resend.promise
    return send.call(this, body)
  })
  try {
    await p.peer.answer(question)
    const second = p.peer.state().answerStage
    assert.ok(second?.phase === 'generating' && second.runId !== first.runId)
    assert.throws(() => p.peer.cancelAnswer(old), { code: 'answer_changed' })
    assert.deepEqual(p.peer.state().stopped, [])
    const current = { ...question, runId: second.runId }
    generated.resolve('只发一次')
    await sending.promise
    assert.deepEqual(p.peer.state().answerStage, { phase: 'sending' })
    assert.throws(() => p.peer.cancelAnswer(current), { code: 'answer_changed' })
    fail.resolve()
    await p.until(() => !!p.peer.state().resendIds[id])
    await p.peer.answer({ ...question, resendId: p.peer.state().resendIds[id] })
    assert.deepEqual(p.peer.state().answerStage, { phase: 'sending' })
    assert.throws(() => p.peer.cancelAnswer(current), { code: 'answer_changed' })
  } finally {
    generated.resolve('只发一次')
    fail.resolve()
    resend.resolve()
  }
  await p.replied(id)
  assert.equal(attempts, 2)
  assert.equal(calls, 2)
})

for (const change of ['disable auto', 'failed removal', 'confirmed removal', 'deny agent access']) {
  test('studio social: delivery fails during ' + change, async t => {
    let calls = 0
    const p = await pair(t, async () => '答复 ' + ++calls)
    const attempts: SendMessage[] = []
    const sending = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const send = TeamClient.prototype.send
    t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, body: SendMessage) {
      if (body.kind !== 'reply') return send.call(this, body)
      attempts.push(body)
      if (attempts.length === 1) {
        sending.resolve()
        await release.promise
        throw new TeamError(503, 'unreachable', 'offline')
      }
      return send.call(this, body)
    })
    await p.peer.auto({ ...p.toAlice, enabled: true })
    const { id } = await p.send('投递中撤权')
    const remove = () => p.peer.friend({ action: 'remove', handle: p.toAlice.peer, friendshipId: p.toAlice.friendshipId })
    try {
      await sending.promise
      if (change === 'disable auto') await p.peer.auto({ ...p.toAlice, enabled: false })
      else if (change === 'deny agent access') await p.peer.agentAccess({ ...p.toAlice, allowed: false })
      else if (change === 'failed removal') {
        t.mock.method(TeamClient.prototype, 'friend', async () => { throw new TeamError(503, 'unreachable', 'offline') })
        await assert.rejects(remove(), { code: 'unreachable' })
      } else await remove()
    } finally {
      release.resolve()
    }
    await p.until(() => !p.peer.state().answering.length)
    const { auto, pending, resendIds } = p.peer.state()
    assert.deepEqual(auto, [])
    assert.equal(attempts.length, 1)
    if (change === 'confirmed removal' || change === 'deny agent access') {
      assert.deepEqual(pending, [])
      assert.deepEqual(resendIds, {})
      return
    }
    assert.deepEqual(pending, [id])
    assert.ok(resendIds[id])
    await p.peer.answer({ ...p.toAlice, id, resendId: resendIds[id] })
    await p.replied(id)
    assert.equal(attempts.length, 2)
    assert.deepEqual(attempts[1], attempts[0])
    assert.equal(calls, 1)
  })
}

test('studio social: retry the original delivery without re-running inference or exposing unsent text', async t => {
  let calls = 0
  const p = await pair(t, async () => 'private-answer-' + ++calls)
  const attempts: SendMessage[] = []
  const send = TeamClient.prototype.send
  t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, body: SendMessage) {
    if (body.kind !== 'reply') return send.call(this, body)
    attempts.push(body)
    if (attempts.length === 1) throw new TeamError(503, 'unreachable', body.text)
    const delivered = await send.call(this, body)
    if (attempts.length === 3) throw new Error('lost acknowledgment')
    return delivered
  })

  await p.peer.auto({ ...p.toAlice, enabled: true })
  const first = await p.send('第一次投递未到达')
  await p.until(() => Boolean(p.peer.state().resendIds[first.id]))
  const state = p.peer.state()
  const resendId = state.resendIds[first.id]
  assert.doesNotMatch(JSON.stringify(state), /private-answer/)
  assert.ok(state.failures[first.id])
  await p.send('其他消息不触发重发', 'text')
  assert.equal(attempts.length, 1)
  await p.peer.answer({ ...p.toAlice, id: first.id, resendId })
  await p.replied(first.id)
  await p.until(() => !p.peer.state().answering.length)
  assert.deepEqual(attempts[1], attempts[0])
  assert.equal(calls, 1)
  assert.deepEqual(p.peer.state().resendIds, {})

  const second = await p.send('中转已写入，但响应丢失')
  await p.replied(second.id)
  await p.until(() => !p.peer.state().pending.includes(second.id) && !p.peer.state().answering.length)
  await assert.rejects(p.peer.answer({ ...p.toAlice, id: second.id }), { code: 'unknown_request' })
  assert.equal(calls, 2)
  assert.equal(attempts.length, 3)
  assert.deepEqual(p.peer.state().failures, {})
  assert.deepEqual(p.peer.state().resendIds, {})
})

test('studio social: invalid answers never enter delivery; a stale resend cannot generate after login', async t => {
  let calls = 0
  const p = await pair(t, async () => ++calls === 1 ? 'x'.repeat(16385) : '有效答复')
  const send = TeamClient.prototype.send
  let deliveries = 0
  t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, body: SendMessage) {
    if (body.kind !== 'reply') return send.call(this, body)
    deliveries++
    throw new Error('offline')
  })
  const { id } = await p.send('请答复')
  const question = { ...p.toAlice, id }
  await p.peer.answer(question)
  await p.until(() => Boolean(p.peer.state().failures[id]))
  assert.equal(deliveries, 0)
  assert.deepEqual(p.peer.state().resendIds, {})
  await p.peer.answer(question)
  await p.until(() => Boolean(p.peer.state().resendIds[id]))
  const resend = { ...question, resendId: p.peer.state().resendIds[id] }
  await p.peer.logout()
  await p.peer.login({ handle: bob.handle, password })
  assert.deepEqual(p.peer.state().resendIds, {})
  await assert.rejects(p.peer.answer(resend), { code: 'delivery_expired' })
  assert.equal(calls, 2)
  assert.equal(deliveries, 1)
})

test('studio social: a burst is limited to six automatic calls; explicit manual replies are available', async t => {
  let calls = 0
  const p = await pair(t, async () => '答复 ' + ++calls)
  await p.peer.auto({ ...p.toAlice, enabled: true })
  const requests: Message[] = []
  for (let i = 0; i < 7; i++) requests.push(await p.send('提问 ' + i))
  await p.until(() => p.peer.state().pending.length === 1 &&
    p.peer.state().pending[0] === requests[6].id && !p.peer.state().answering.length)
  assert.equal(calls, 6)
  await p.peer.answer({ ...p.toAlice, id: requests[6].id })
  await p.replied(requests[6].id)
  assert.equal(calls, 7)
})

test('studio social: a manual reply during cooldown survives restart without skipping older questions', async t => {
  const calls: number[] = []
  const p = await pair(t, async request => {
    calls.push(request.id)
    return '答复 ' + calls.length
  })
  await p.peer.auto({ ...p.toAlice, enabled: true })
  for (let i = 0; i < 6; i++) await p.replied((await p.send('提问 ' + i)).id)
  const older = await p.send('先到，仍应自动答复')
  const manual = await p.send('后到，手动答复')
  const send = TeamClient.prototype.send
  let offline = true
  t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, body: SendMessage) {
    if (body.replyTo === manual.id && offline) throw new Error('offline')
    return send.call(this, body)
  })
  const question = { ...p.toAlice, id: manual.id }
  await p.peer.answer(question)
  await p.until(() => Boolean(p.peer.state().resendIds[manual.id]))
  assert.deepEqual(calls.slice(6), [manual.id])
  await p.peer.close()
  const claimed = () => p.bobDb.prepare('SELECT messageId FROM local_manual_claims').all().map(row => row.messageId)
  assert.deepEqual(claimed(), [manual.id])
  offline = false
  const newer = await p.send('重启后继续自动答复')
  p.restart()
  await p.replied(newer.id)
  assert.deepEqual(calls.slice(6), [manual.id, older.id, newer.id])
  await p.until(() => !p.peer.state().answering.length)
  assert.deepEqual(p.peer.state().pending, [manual.id])
  assert.deepEqual(p.peer.state().resendIds, {})
  await p.peer.answer(question)
  await p.replied(manual.id)
  await p.until(() => !claimed().length)
  assert.deepEqual(calls.slice(6), [manual.id, older.id, newer.id, manual.id])
})

test('studio social: a pending grant cannot race a manual start and replay it on restart', async t => {
  const calls: number[] = []
  const p = await pair(t, async request => { calls.push(request.id); return '答复' })
  // Hold only the consent snapshot. Subsequent inbox refreshes can see the new question.
  const captured = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const snapshot = TeamClient.prototype.snapshot
  t.mock.method(TeamClient.prototype, 'snapshot', async function (this: TeamClient, ...options: Parameters<typeof snapshot>) {
    const before = await snapshot.call(this, ...options)
    captured.resolve()
    await resume.promise
    return before
  }, { times: 1 })
  const grant = p.peer.auto({ ...p.toAlice, enabled: true })
  await captured.promise
  const { id } = await p.send('授权请求已发出，响应尚未返回')
  const send = TeamClient.prototype.send
  t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, body: SendMessage) {
    if (body.replyTo === id) throw new Error('offline')
    return send.call(this, body)
  })
  try {
    await assert.rejects(p.peer.answer({ ...p.toAlice, id }), { status: 409, code: 'grant_pending' })
    assert.deepEqual(calls, [])
  } finally {
    resume.resolve()
    await grant
  }
  await p.until(() => Boolean(p.peer.state().resendIds[id]))
  await p.peer.close()
  const newer = await p.send('下一条')
  p.restart()
  await p.replied(newer.id)
  await p.until(() => !p.peer.state().answering.length)
  assert.deepEqual(calls, [id, newer.id])
  assert.deepEqual(p.peer.state().pending, [id])
})
