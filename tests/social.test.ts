import { strict as assert } from 'node:assert'
import { EventEmitter, once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { createRelay } from '../src/relay/index.ts'
import { TeamClient, type Message, type PendingMessage } from '../src/shared/team.ts'
import { Social } from '../src/studio/social.ts'

const password = 'fixture-password'
const alice = { handle: 'alice', displayName: '阿莉', password }
const bob = { handle: 'bob', displayName: '鲍勃', password }

async function pair(t: TestContext, respond: (message: PendingMessage, signal: AbortSignal) => Promise<string>) {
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
