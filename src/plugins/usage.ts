import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { HarnessNotification } from '../sdk/index.ts'
import type { UsageReport } from '../shared/studio.ts'
import { transaction } from '../shared/database.ts'
import { usageReport, usageStart, type Sample } from './usage-report.ts'
import { createAggregate, foldInto, type SessionAggregate } from './vendor/token/host/fold.ts'
import type { RawSessionEvent } from './vendor/token/host/types.ts'

const prefix = { personal: '个人 · ', peer: '好友助手 · ' }

/** Only numeric samples, model names and opaque session identifiers are durable here. */
export class UsageLedger {
  readonly #db: DatabaseSync
  readonly #findPeer: StatementSync
  readonly #markPeer: StatementSync
  readonly #removeSample: StatementSync
  readonly #writeSample: StatementSync

  constructor(db: DatabaseSync) {
    this.#db = db
    db.exec(`
      CREATE TABLE IF NOT EXISTS peer_usage_sessions (sessionId TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS usage_samples (
        sessionId TEXT NOT NULL, sample TEXT NOT NULL, session TEXT NOT NULL,
        model TEXT NOT NULL, time INTEGER NOT NULL, speed REAL, firstToken REAL,
        uncachedInputTokens INTEGER NOT NULL, cacheReadTokens INTEGER NOT NULL,
        cacheWriteTokens INTEGER NOT NULL, outputTokens INTEGER NOT NULL,
        PRIMARY KEY(sessionId, sample)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS usage_time ON usage_samples(time DESC);
    `)
    this.#findPeer = db.prepare(`SELECT 1 FROM peer_usage_sessions WHERE sessionId=?
      UNION ALL SELECT 1 FROM usage_samples WHERE sessionId=? AND session GLOB ? LIMIT 1`)
    this.#markPeer = db.prepare('INSERT OR IGNORE INTO peer_usage_sessions (sessionId) VALUES (?)')
    this.#removeSample = db.prepare('DELETE FROM usage_samples WHERE sessionId=? AND sample=?')
    this.#writeSample = db.prepare(`
      INSERT OR REPLACE INTO usage_samples
      (sessionId, sample, session, model, time, speed, firstToken,
       uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
  }

  /** One fold per observed session, including children. A retry starts a new billing scope. */
  observe(model: string, channel: keyof typeof prefix) {
    const folds = new Map<string, SessionAggregate>()
    const observe = ({ method, params }: HarnessNotification) => {
      const id = params.sessionId
      if (method !== 'session.event' || typeof id !== 'string' || !params.event) return
      const event = params.event as RawSessionEvent
      let aggregate = folds.get(id)
      if (!aggregate) {
        aggregate = createAggregate({ id, createdAt: Date.now() }, 0)
        folds.set(id, aggregate)
      }
      const previous = aggregate.carry.own
      const requests = aggregate.requests
      foldInto(aggregate, [event])
      aggregate.title = null
      if (previous === aggregate.carry.own || !aggregate.carry.own) return
      // Each event emits at most one sample. SQLite owns the history; the fold's
      // carry and unchanged request count identify a replacement, not a retry.
      const sample = aggregate.requestSamples.pop()!
      const { uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens } = sample.buckets
      const label = prefix[channel] + id.slice(0, 8)
      transaction(this.#db, () => {
        if (previous && aggregate.requests === requests) this.#removeSample.run(id, previous.requestKey)
        this.#writeSample.run(id, sample.key, label, sample.model || model, sample.time, sample.speed, sample.firstToken,
          uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens)
      })
    }
    return Object.assign(observe, { release(id: string) { folds.delete(id) } })
  }

  /** Source labels classify usage only; they never select an execution profile. */
  markPeerSession(id: string) {
    this.#markPeer.run(id)
  }

  isPeerSession(id: string) {
    return Boolean(this.#findPeer.get(id, id, prefix.peer + '*'))
  }

  #samples(since: number, channel?: keyof typeof prefix) {
    // Legacy rows already carry this host-generated channel prefix. Only positively
    // identified peer rows belong on the responder dashboard, never old SDK personal rows.
    const pattern = channel ? prefix[channel] + '*' : '*'
    return this.#db.prepare(`SELECT time, model, sessionId AS session, sample AS key, speed, firstToken,
      uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens FROM usage_samples
      WHERE time >= ? AND session GLOB ? ORDER BY time DESC, rowid DESC`)
      .iterate(since, pattern) as Iterable<Sample & { key: string }>
  }

  peerSamples(since = 0) {
    return this.#samples(since, 'peer')
  }

  report(days: number, channel?: keyof typeof prefix): UsageReport {
    return usageReport(this.#samples(usageStart(days), channel))
  }
}
