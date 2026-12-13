import { usageReport, usageStart, type Sample } from '../plugins/usage-report.ts'
import { createAggregate, foldInto, foldSession, type SessionAggregate } from '../plugins/vendor/token/host/fold.ts'
import type { RawSessionEvent } from '../plugins/vendor/token/host/types.ts'

// Narrow, read-only views of the native services. The dashboard never observes
// projections with rolled-up child usage or needs access to workspace names.
type Header = { id: string; createdAt: number }
type Events = readonly RawSessionEvent[]
type LiveSessions<Offset extends number> = {
  list(): readonly {
    header: Header
    seq: Offset
    inheritedEventCount: number
    readEvents(from?: Offset, to?: Offset): Promise<Events>
  }[]
}
export type UsageStore = {
  list(): Promise<readonly { header: Header; revision: string }[]>
  open(id: string, access: 'read'): Promise<{
    inheritedEventCount: number
    read(): Promise<{ events: Events }>
    close(): Promise<void>
  }>
}

function* samples(entries: ReadonlyMap<string, { aggregate: SessionAggregate }>, since: number): Iterable<Sample> {
  for (const [session, { aggregate }] of entries) {
    for (const { time, speed, firstToken, model, buckets } of aggregate.requestSamples) {
      if (time >= since) yield { session, time, speed, firstToken, model, ...buckets }
    }
  }
}

/** One ephemeral, lazy cache per workbench. The original native logs remain authoritative. */
export function createSessionUsage<Offset extends number>(store: UsageStore, sessions: LiveSessions<Offset>, exclude = (_id: string) => false) {
  type Entry = { revision?: string; end?: Offset; aggregate: SessionAggregate }
  type Scan = { entries: Map<string, Entry>; partial: number }
  let cache = new Map<string, Entry>()
  let pending: Promise<Scan> | undefined

  async function scan(): Promise<Scan> {
    const persisted = await store.list()
    const entries = new Map<string, Entry>()
    let partial = 0
    // Snapshot live sessions first. The persisted copy may lag behind or
    // still contain the attempt that a later message replaces in the same step.
    for (const live of sessions.list()) {
      const { header, seq, inheritedEventCount } = live
      if (exclude(header.id)) continue
      const previous = cache.get(header.id)
      try {
        const reusable = previous?.end !== undefined
          && previous.aggregate.createdAt === header.createdAt
          && previous.aggregate.inheritedEventCount === inheritedEventCount
          && previous.end <= seq
        const aggregate = reusable ? previous.aggregate : createAggregate(header, inheritedEventCount)
        // Carry the service's own immutable SessionLogOffset, not an unbranded number.
        const from = reusable ? previous.end : undefined
        if (from !== seq) foldInto(aggregate, await live.readEvents(from, seq))
        aggregate.title = null
        entries.set(header.id, { aggregate, end: seq })
      } catch {
        partial++
        if (previous) entries.set(header.id, previous)
      }
    }
    for (const { header, revision } of persisted) {
      const { id, createdAt } = header
      if (entries.has(id) || exclude(id)) continue
      const previous = cache.get(id)
      if (previous?.revision === revision && previous.aggregate.createdAt === createdAt) {
        entries.set(id, previous)
        continue
      }
      try {
        const handle = await store.open(id, 'read')
        try {
          const { events } = await handle.read()
          const aggregate = foldSession({ id, createdAt }, events, handle.inheritedEventCount)
          aggregate.title = null
          entries.set(id, { revision, aggregate })
        } finally {
          await handle.close()
        }
      } catch {
        partial++
        if (previous) entries.set(id, previous)
      }
    }
    cache = entries
    return { entries, partial }
  }

  return async (days: number) => {
    pending ??= scan().finally(() => { pending = undefined })
    const { entries, partial } = await pending
    return usageReport(samples(entries, usageStart(days)), partial)
  }
}
