import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { mobileAction, mobileOutput } from '../src/shared/mobile.ts'
import { MOBILE_DEVICES } from '../src/shared/mobile-wire.ts'
import { reference } from '../src/studio/mobile-access.ts'
import { mobileEvents } from '../src/studio/mobile-events.ts'

const session = 'local' as SessionId
const focus = { sessionId: reference('session', session), workspaceId: reference('workspace', 'home') }
const action = 'watch' as const
const scope = (signal: AbortSignal) => ({
  check: () => signal.throwIfAborted(),
  target: (id: SessionId) => id === session ? focus : undefined,
})

test('mobile watch is closed, read-only and carries no payload or offscreen deltas', () => {
  const input = { action, cursor: 'prior', focus }
  const event = { ...focus, kind: 'output' }
  const result = { action, cursor: 'next', reset: false, events: [event] }
  const failure = { action: 'error', code: 'failed' }
  assert.equal(mobileAction.safeParse({ ...input, background: true }).success, false)
  assert.equal(mobileAction.safeParse({ ...input, answer: 'yes' }).success, false)
  assert.deepEqual(mobileOutput(input, result), result)
  assert.deepEqual(mobileOutput({ action }, result), failure)
  assert.deepEqual(mobileOutput({ action, cursor: 'prior', background: true }, result), failure)
  assert.deepEqual(mobileOutput(input, { ...result, reset: true }), failure)
  for (const invalid of [{ sessionId: 'someone_else' }, { workspaceId: 'other' }, { text: 'hello' }, { kind: 'allow' }]) {
    assert.deepEqual(mobileOutput(input, { ...result, events: [{ ...event, ...invalid }] }), failure)
  }
})

test('mobile watch keeps no idle transcript, coalesces changes, filters by scope and resyncs on overflow', async t => {
  const feed = mobileEvents()
  t.after(feed.clear)
  const watch = (cursor?: string, background = false) =>
    feed.watch(scope(t.signal), { action, cursor, focus: background ? undefined : focus, background }, t.signal, 'phone')
  assert.equal(feed.needsText(session, 0), false)
  feed.emit(session, 'completed')
  const start = await watch()
  assert.deepEqual(start.events, [])
  assert.equal(feed.needsText(session, 1), true)
  const update = watch(start.cursor)
  feed.emit('friend' as SessionId, 'completed')
  feed.emit(session, 'output')
  assert.deepEqual((await update).events, [{ ...focus, kind: 'output' }])
  const next = watch(start.cursor, true)
  assert.equal(feed.needsText(session, 1), false)
  feed.emit(session, 'changed')
  feed.emit(session, 'question')
  feed.emit(session, 'settled')
  feed.emit(session, 'completed')
  feed.emit(session, 'changed')
  const complete = await next
  assert.deepEqual(complete.events, [{ ...focus, kind: 'completed' }])
  const other = await feed.watch(scope(t.signal), { action, cursor: complete.cursor }, t.signal, 'new')
  assert.equal(other.reset, true)
  assert.deepEqual(other.events, [])
  for (let i = 0; i < 60; i++) feed.emit(session, 'changed')
  const reset = await watch(complete.cursor)
  assert.equal(reset.reset, true)
  assert.deepEqual(reset.events, [])
})

test('mobile watch supports cancellation, reserves foreground capacity and invalidates old leases', async t => {
  const feed = mobileEvents()
  t.after(feed.clear)
  const stop = new AbortController()
  const pending = []
  for (let i = 0; i <= MOBILE_DEVICES / 2; i++) {
    const channel = String(i)
    const { cursor } = await feed.watch(scope(t.signal), { action }, t.signal, channel)
    const wait = feed.watch(scope(stop.signal), { action, cursor }, stop.signal, channel)
    if (i < MOBILE_DEVICES / 2) pending.push(assert.rejects(wait, { name: 'AbortError' }))
    else assert.equal((await wait).deferred, true)
  }
  stop.abort()
  await Promise.all(pending)
  const { cursor } = await feed.watch(scope(t.signal), { action }, t.signal, '0')
  const closed = feed.watch(scope(t.signal), { action, cursor }, t.signal, '0')
  feed.clear()
  await assert.rejects(closed, { code: 'unavailable' })
})
