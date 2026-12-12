import type { DatabaseSync } from 'node:sqlite'
import type { HarnessNotification } from '../sdk/index.ts'
import type { UsageReport, UsageRequest, UsageRow } from '../shared/studio.ts'
import { transaction } from '../shared/database.ts'
import { createAggregate, foldInto, type SessionAggregate } from './vendor/token/host/fold.ts'
import type { RawSessionEvent } from './vendor/token/host/types.ts'

const totals = `
  coalesce(sum(uncachedInputTokens),0) AS uncachedInputTokens,
  coalesce(sum(cacheReadTokens),0) AS cacheReadTokens,
  coalesce(sum(cacheWriteTokens),0) AS cacheWriteTokens,
  coalesce(sum(outputTokens),0) AS outputTokens, count(*) AS requests`

/** Only numeric samples, model names and opaque session identifiers are durable here. */
export class UsageLedger {
  readonly #db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.#db = db
    db.exec(`
      CREATE TABLE IF NOT EXISTS usage_samples (
        sessionId TEXT NOT NULL, sample TEXT NOT NULL, session TEXT NOT NULL,
        model TEXT NOT NULL, time INTEGER NOT NULL, speed REAL, firstToken REAL,
        uncachedInputTokens INTEGER NOT NULL, cacheReadTokens INTEGER NOT NULL,
        cacheWriteTokens INTEGER NOT NULL, outputTokens INTEGER NOT NULL,
        PRIMARY KEY(sessionId, sample)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS usage_time ON usage_samples(time DESC);
    `)
  }

  /** One fold per observed session, including children. A retry starts a new billing scope. */
  observe(model: string, channel: 'personal' | 'peer') {
    const folds = new Map<string, SessionAggregate>()
    return ({ method, params }: HarnessNotification) => {
      const id = params.sessionId
      if (method !== 'session.event' || typeof id !== 'string' || !params.event) return
      const event = params.event as RawSessionEvent
      let aggregate = folds.get(id)
      if (!aggregate) {
        aggregate = createAggregate({ id, createdAt: Date.now() }, 0)
        folds.set(id, aggregate)
      }
      const previous = aggregate.carry.own
      foldInto(aggregate, [event])
      if (previous === aggregate.carry.own || !aggregate.carry.own) return
      const sample = aggregate.requestSamples.at(-1)!
      const { uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens } = sample.buckets
      const label = (channel === 'peer' ? '好友助手 · ' : '个人 · ') + id.slice(0, 8)
      transaction(this.#db, () => {
        if (previous && !aggregate.requestSamples.some(row => row.key === previous.requestKey)) {
          this.#db.prepare('DELETE FROM usage_samples WHERE sessionId=? AND sample=?').run(id, previous.requestKey)
        }
        this.#db.prepare(`
          INSERT OR REPLACE INTO usage_samples
          (sessionId, sample, session, model, time, speed, firstToken,
           uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, sample.key, label, sample.model || model, sample.time, sample.speed, sample.firstToken,
          uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens)
      })
    }
  }

  report(days: number): UsageReport {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    start.setDate(start.getDate() - days + 1)
    const since = days === 0 ? 0 : start.getTime()
    const group = (label: string, by: string, order: string) =>
      this.#db.prepare(`SELECT ${label} AS label, ${totals}
        FROM usage_samples WHERE time >= ? GROUP BY ${by} ORDER BY ${order}`).all(since) as UsageRow[]
    return {
      totals: this.#db.prepare(`SELECT '全部' AS label, ${totals} FROM usage_samples WHERE time >= ?`)
        .get(since) as UsageRow,
      days: group("date(time/1000, 'unixepoch', 'localtime')", 'label', 'label'),
      sessions: group('session', 'sessionId', 'max(time) DESC'),
      models: group('model', 'model', 'requests DESC, model'),
      recent: this.#db.prepare(`SELECT time, model, session, speed, firstToken, uncachedInputTokens,
        cacheReadTokens, cacheWriteTokens, outputTokens FROM usage_samples
        WHERE time >= ? ORDER BY time DESC, rowid DESC LIMIT 200`).all(since) as UsageRequest[],
    }
  }
}
