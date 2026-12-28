import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { UsageLedger } from '../src/plugins/usage.ts'
import { ownerUsageReport, ownerUsageSummary } from '../src/plugins/usage-report.ts'
import { dayKey } from '../src/plugins/vendor/token/shared/dates.ts'
import { totalTokens } from '../src/plugins/vendor/token/shared/model.ts'
import type { RawSessionEvent } from '../src/plugins/vendor/token/host/types.ts'
import { createSessionUsage, type UsageStore } from '../src/studio/session-usage.ts'

test('native usage combines pending live changes and persisted logs without replaying fork prefixes', async () => {
  const now = Date.now()
  const header = { id: 'private-parent', createdAt: now, cwd: '/private/work' }
  const child = { ...header, id: 'private-child', parentSession: header.id }
  const message = (seq: number, outputTokens: number, time = now): RawSessionEvent => ({
    type: 'assistant/message', seq, time, data: {
      turn: 0, step: 0, usage: { inputTokens: 5, outputTokens, cacheReadTokens: 2, cacheWriteTokens: 1 },
      message: { source: { kind: 'model', model: 'deepseek-chat', provider: 'private-provider' } },
      stream: [{ time: now - 50 }, { time: now - 10 }], prompt: 'private-prompt',
    },
  })
  const events: RawSessionEvent[] = [
    { type: 'session/title', seq: 0, time: now, data: { title: 'private-title' } },
    { type: 'step/start', seq: 1, time: now - 100, data: { turn: 0, step: 0 } },
    message(2, 90), message(3, 2),
  ]
  const fork = [...events, message(4, 3, now - 48 * 3600_000)]
  let live = true
  let fail = false
  let revision = 'a'
  let closed = 0
  const reads: (number | undefined)[] = []
  const store: UsageStore = {
    async list() { return [{ header, revision: '1' }, { header: child, revision }] },
    async open(id, access) {
      assert.equal(access, 'read')
      const own = id === header.id
      return {
        inheritedEventCount: own ? 0 : 4,
        async read() {
          if (fail) throw new Error('private-io-failure')
          return { events: own ? events : fork }
        },
        async close() { closed++ },
      }
    },
  }
  const report = createSessionUsage(store, {
    list: () => live ? [{
      header, seq: events.length, inheritedEventCount: 0,
      async readEvents(from, to) {
        reads.push(from)
        return events.slice(from, to)
      },
    }] : [],
  })

  const [all, today] = await Promise.all([report(0), report(1)])
  assert.equal(closed, 1)
  assert.equal(all.totals.requests, 2)
  assert.equal(all.totals.outputTokens, 5)
  assert.equal(all.totals.cacheWriteTokens, 2)
  assert.equal(all.sessions.length, 2)
  assert.equal(all.days.length, 2)
  assert.equal(all.models[0].requests, 2)
  assert.equal(today.totals.requests, 1)
  assert.equal(today.hours.length, 1)
  assert.equal(today.recent[0].firstToken, 50)
  assert.ok(today.recent[0].speed! > 0)
  assert.equal(today.totals.costUsd, (5 * 0.3 + 2 * 0.006 + 2 * 1.2) / 1_000_000)
  assert.doesNotMatch(JSON.stringify(all), /private/)
  assert.equal((await report(7)).totals.requests, 2)
  assert.equal(closed, 1)
  assert.deepEqual(reads, [undefined])

  events.push({ type: 'llm/retry-started', seq: 4, time: now, data: { turn: 0, step: 0 } }, message(5, 7))
  const retry = await report(0)
  assert.deepEqual(reads, [undefined, 4])
  assert.equal(retry.totals.outputTokens, 12)
  assert.equal(retry.totals.requests, 3)
  live = false
  assert.deepEqual(await report(0), retry)
  assert.equal(closed, 2)

  revision = 'b'
  fail = true
  const partial = await report(0)
  assert.equal(partial.partial, 1)
  assert.equal(partial.totals.outputTokens, 12)
  assert.doesNotMatch(JSON.stringify(partial), /private/)
  assert.equal(closed, 3)
  fail = false
  fork.push(message(5, 10))
  const refreshed = await report(0)
  assert.equal(refreshed.partial, 0)
  assert.equal(refreshed.totals.outputTokens, 19)
  assert.equal(closed, 4)
  const personalOnly = createSessionUsage(store, { list: () => [] }, id => id === child.id)
  assert.equal((await personalOnly(0)).totals.requests, 2)
  assert.equal((await personalOnly(0)).sessions.length, 1)
})

test('owner usage counts native 30 plus ledger 10 once, with measured local turns and no legacy SDK samples', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const ledger = new UsageLedger(db)
  const now = Date.now() - 120_000
  const peer = { id: 'private-peer', createdAt: now }
  const self = { id: 'private-owner', createdAt: now }
  const turn = (type: 'turn/start' | 'turn/end', seq: number, time: number, turn = 1, kind = 'completed') =>
    ({ type, seq, time, data: { turn, reason: { kind } } })
  const message = (seq: number, outputTokens: number, turn = 1, step = 1) => ({
    type: 'assistant/message', time: now + seq, seq, data: {
      turn, step, usage: { outputTokens }, text: 'private-text',
      message: { source: { kind: 'model', model: 'deepseek-chat' } },
    },
  })
  const incoming = [turn('turn/start', 0, now), message(1, 90), message(2, 10)]
  const emit = ledger.observe('', 'peer')
  for (const event of incoming) emit({ method: 'session.event', params: { sessionId: peer.id, event } })
  ledger.observe('', 'personal')({ method: 'session.event', params: {
    sessionId: 'private-retired', event: message(0, 999),
  } })
  const logs = [
    turn('turn/start', 0, now - 99_000, 0), message(1, 333, 0), turn('turn/end', 2, now + 2, 0), // inherited
    turn('turn/start', 3, now), message(4, 99), message(5, 21),
    { type: 'llm/retry-started', seq: 6, time: now + 6, data: { turn: 1, step: 1 } },
    message(7, 8), turn('turn/end', 8, now + 3000),
    turn('turn/start', 9, now - 99_000, 2), turn('turn/end', 10, now + 10, 2), // no sample
    turn('turn/start', 11, now - 99_000, 3), message(12, 1, 3), turn('turn/end', 13, now + 13, 4), // mismatch
    turn('turn/start', 14, now - 99_000, 5), message(15, 0, 5), turn('turn/end', 16, now + 16, 5),
  ]
  const reads: (number | undefined)[] = []
  let fail = false
  const report = createSessionUsage({
    async list() { return [{ header: self, revision: '1' }, { header: peer, revision: '2' }] },
    async open(id) {
      assert.equal(id, self.id)
      return { inheritedEventCount: 3, async read() { return { events: logs } }, async close() {} }
    },
  }, {
    list: () => [{
      header: peer, seq: incoming.length, inheritedEventCount: 0,
      async readEvents(from, to) {
        if (fail) throw new Error('private-io-failure')
        reads.push(from)
        return incoming.slice(from, to)
      },
    }],
  }, id => ledger.isPeerSession(id))
  const peers = (since: number) => ledger.peerSamples(since)
  const [owner, personal] = await Promise.all([report(7, peers), report(7)])
  assert.equal(totalTokens(personal.totals), 30)
  assert.equal(totalTokens(ledger.report(7, 'peer').totals), 10)
  assert.equal(totalTokens(owner.totals), 40)
  assert.equal(owner.totals.requests, 5)
  assert.equal(owner.sessions.length, 2)
  assert.deepEqual(owner.models.map(row => [row.label, totalTokens(row)]), [['deepseek-chat', 40]])
  assert.equal(owner.activity?.total, 40)
  assert.equal(owner.activity?.longestTaskMs, 3000)
  assert.equal(owner.totals.costUsd, personal.totals.costUsd! + ledger.report(7, 'peer').totals.costUsd!)
  assert.doesNotMatch(JSON.stringify(owner), /private|durationMs|"key"/)
  assert.ok(!('activity' in personal))
  incoming.push(turn('turn/end', 3, now + 9000))
  const closed = await report(7, peers)
  assert.equal(closed.activity?.longestTaskMs, 9000)
  assert.equal(closed.activity?.total, 40)
  assert.deepEqual(reads, [undefined, 3])
  incoming.push(turn('turn/start', 4, now + 10_000, 2))
  fail = true
  const [partial, unaffected, summary] = await Promise.all([report(7, peers), report(7), report(7, peers, 'summary')])
  assert.equal(partial.partial, 1)
  assert.equal(partial.activity?.total, 40)
  assert.equal(unaffected.partial, 0)
  assert.deepEqual(summary, { activity: partial.activity, models: partial.models, totals: partial.totals, partial: 1 })
})

test('owner projections push the post-scan local day boundary into the peer ledger', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const ledger = new UsageLedger(db)
  const emit = ledger.observe('demo', 'peer')
  const midnight = new Date(2025, 0, 2).getTime()
  const week = new Date(2024, 11, 27).getTime()
  const month = new Date(2024, 11, 4).getTime()
  const now = midnight + 1000
  const times = [now + 1, now, midnight, midnight - 1, week, week - 1, month, month - 1]
  times.toReversed().forEach((time, seq) => {
    emit({ method: 'session.event', params: { sessionId: 'peer', event: {
      seq, time, type: 'assistant/message', data: { turn: 0, step: seq, usage: { outputTokens: 1 } },
    } } })
  })
  assert.deepEqual([...ledger.peerSamples()].map(row => row.time), times)
  const report = createSessionUsage({
    async list() { return [] },
    async open() { throw new Error('unexpected session') },
  }, { list: () => [] })
  let clock = midnight - 1
  t.mock.method(Date, 'now', () => clock)
  for (const [days, start] of [[1, midnight], [7, week], [30, month], [0, 0]]) {
    const peers = (since: number) => {
      assert.equal(since, start)
      const rows = [...ledger.peerSamples(since)]
      assert.deepEqual(rows.map(row => row.time), times.filter(time => time >= start))
      return rows
    }
    clock = midnight - 1
    const pending = Promise.all([report(days, peers), report(days, peers, 'summary')])
    clock = now
    const [{ recent, activity, totals, models, partial }, summary] = await pending
    assert.deepEqual(recent.map(row => row.time), times.filter(time => time >= start && time <= now))
    assert.deepEqual(summary, { activity, totals, models, partial })
  }
})

test('owner summary matches all reporting windows without reading session or request details', () => {
  const now = new Date('2025-01-02T12:00:00').getTime()
  const sample = (daysAgo: number, model: string, tokens: number) => ({
    time: new Date(2025, 0, 2 - daysAgo, 12).getTime(), model, session: 'private-' + daysAgo,
    uncachedInputTokens: tokens, outputTokens: tokens, cacheReadTokens: tokens * 3, cacheWriteTokens: tokens,
    speed: 7, firstToken: 15, durationMs: tokens * 500,
  })
  const logs = [
    sample(40, 'deepseek-chat', 5), sample(8, 'unlisted', 1), sample(3, 'deepseek-chat', 4),
    sample(0, 'unlisted', 0), sample(0, '/private/path', 2), sample(-1, 'future', 99),
  ]
  const summaryOnly = logs.map(item => ({
    ...item,
    get session(): string { throw new Error('unexpected session alias') },
    get speed(): number { throw new Error('unexpected request detail') },
  }))
  for (const days of [0, 1, 7, 30]) {
    const { activity, totals, models, partial } = ownerUsageReport(logs, days, 2, now)
    assert.deepEqual(ownerUsageSummary(summaryOnly, days, 2, now), { activity, totals, models, partial })
  }
})

test('owner activity shares the local date window, clips streaks and ignores zero and future usage', () => {
  const at = (day: string) => new Date(day + 'T12:00:00').getTime()
  const sample = (day: string, outputTokens = 1) => ({
    time: at(day), outputTokens, model: 'demo', session: 'opaque',
    speed: null, firstToken: null, uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
  })
  const logs = [
    { ...sample('2024-02-28'), durationMs: 9000 }, sample('2024-02-29'), sample('2024-03-01'), sample('2024-03-02', 0),
    sample('2024-12-31', 10), { ...sample('2024-12-31', 20), durationMs: 8000 },
    sample('2025-01-01', 4), sample('2025-01-02', 999),
  ]
  const now = at('2025-01-01')
  const today = ownerUsageReport(logs, 1, 0, now)
  assert.deepEqual(today.activity, {
    today: dayKey(now), total: 4, peak: 4, longestTaskMs: null, longestStreak: 1, currentStreak: 1,
    daily: { '2025-01-01': 4 },
  })
  assert.equal(today.recent.length, 1)
  assert.equal(today.totals.outputTokens, 4)
  assert.deepEqual(ownerUsageReport(logs, 7, 0, now).activity, {
    today: dayKey(now), total: 34, peak: 30, longestTaskMs: 8000, longestStreak: 2, currentStreak: 2,
    daily: { '2024-12-31': 30, '2025-01-01': 4 },
  })
  assert.deepEqual(ownerUsageReport(logs, 0, 0, now).activity, {
    today: dayKey(now), total: 37, peak: 30, longestTaskMs: 9000, longestStreak: 3, currentStreak: 2,
    daily: { '2024-02-28': 1, '2024-02-29': 1, '2024-03-01': 1, '2024-12-31': 30, '2025-01-01': 4 },
  })
  for (const days of [1, 7, 30]) {
    const start = new Date(2025, 0, 2 - days).getTime()
    const edges = [start - 1, start, now, now + 1].map((time, i) => ({ ...logs[0], time, outputTokens: 2 ** i }))
    const report = ownerUsageReport(edges, days, 0, now)
    assert.equal(report.activity?.total, 6)
    assert.equal(report.totals.outputTokens, 6)
    assert.equal(report.activity?.peak, days === 1 ? 6 : 4)
    assert.equal(report.activity?.daily[dayKey(start)], days === 1 ? 6 : 2)
  }
  assert.equal(ownerUsageReport(logs, 7, 0, at('2025-01-03')).activity?.currentStreak, 0)
})
