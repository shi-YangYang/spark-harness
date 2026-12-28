import { ownerUsageReport, ownerUsageSummary, usageReport, usageStart, type Sample } from '../plugins/usage-report.ts'
import { createAggregate, foldInto, type SessionAggregate } from '../plugins/vendor/token/host/fold.ts'
import type { RawSessionEvent } from '../plugins/vendor/token/host/types.ts'
import type { UsageReport, UsageSummary } from '../shared/studio.ts'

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

type Start = { turn: number; time: number; seq: number }
type SessionData = {
  aggregate: SessionAggregate
  open?: Start
  turns: Map<number, { start: Start; end: number; seq: number }>
}

function sessionData(header: Header, inherited: number): SessionData {
  return { aggregate: createAggregate(header, inherited), turns: new Map() }
}

// Keep only the numeric boundaries from the same events as the token fold.
// A recovered crash or fork has a synthetic end, not a measured finish.
function collect(entry: SessionData, events: Events) {
  const { aggregate } = entry
  const first = Math.max(aggregate.inheritedEventCount, aggregate.processed)
  foldInto(aggregate, events)
  aggregate.title = null
  for (const { type, seq, time, data } of events) {
    if (seq < first || (type !== 'turn/start' && type !== 'turn/end')) continue
    const { turn, reason } = data as { turn?: number; reason?: { kind?: string } } ?? {}
    const start = entry.open
    entry.open = undefined
    if (turn === undefined || !Number.isInteger(turn) || !Number.isFinite(time)) continue
    if (type === 'turn/start') entry.open = { turn, time, seq }
    else if (start?.turn === turn && time >= start.time && reason?.kind !== 'interrupted' && reason?.kind !== 'forked') {
      entry.turns.set(turn, { start, end: time, seq })
    }
  }
}

// Native and ledger requests share the fold's seq:turn:step key. Match only
// retained billed attempts inside the corresponding turn of this very session.
function duration(entry: SessionData | undefined, key: string, time: number) {
  if (!entry?.turns.size) return
  const [seq, turn] = key.split(':', 2).map(Number)
  const span = entry.turns.get(turn)
  if (span && seq > span.start.seq && seq < span.seq && time >= span.start.time && time <= span.end) {
    return span.end - span.start.time
  }
}

type PeerSamples = (since: number) => Iterable<Sample & { key: string }>

/** One ephemeral, lazy cache per workbench. The original native logs remain authoritative. */
export function createSessionUsage<Offset extends number>(store: UsageStore, sessions: LiveSessions<Offset>, isPeer = (_id: string) => false) {
  type Entry = SessionData & { revision?: string; end?: Offset }
  type Scan = { entries: Map<string, Entry>; failed: Set<string> }
  let cache = new Map<string, Entry>()
  let pending: { owner: boolean; read: Promise<Scan> } | undefined

  async function scan(owner: boolean): Promise<Scan> {
    const persisted = await store.list()
    const entries = new Map<string, Entry>()
    const failed = new Set<string>()
    // Snapshot live sessions first. The persisted copy may lag behind or
    // still contain the attempt that a later message replaces in the same step.
    for (const live of sessions.list()) {
      const { header, seq, inheritedEventCount } = live
      if (!owner && isPeer(header.id)) continue
      const previous = cache.get(header.id)
      try {
        const reusable = previous?.end !== undefined
          && previous.aggregate.createdAt === header.createdAt
          && previous.aggregate.inheritedEventCount === inheritedEventCount
          && previous.end <= seq
        const entry = reusable ? previous : sessionData(header, inheritedEventCount)
        // Carry the service's own immutable SessionLogOffset, not an unbranded number.
        const from = reusable ? previous.end : undefined
        if (from !== seq) collect(entry, await live.readEvents(from, seq))
        entries.set(header.id, { ...entry, end: seq })
      } catch {
        failed.add(header.id)
        if (previous) entries.set(header.id, previous)
      }
    }
    for (const { header, revision } of persisted) {
      const { id, createdAt } = header
      if (entries.has(id) || (!owner && isPeer(id))) continue
      const previous = cache.get(id)
      if (previous?.revision === revision && previous.aggregate.createdAt === createdAt) {
        entries.set(id, previous)
        continue
      }
      try {
        const handle = await store.open(id, 'read')
        try {
          const { events } = await handle.read()
          const entry = sessionData(header, handle.inheritedEventCount)
          collect(entry, events)
          entries.set(id, { revision, ...entry })
        } finally {
          await handle.close()
        }
      } catch {
        failed.add(id)
        if (previous) entries.set(id, previous)
      }
    }
    cache = entries
    return { entries, failed }
  }

  // Classify after asynchronous reads, in the same synchronous pass as the
  // ledger query. A session newly marked as a peer cannot appear in both.
  function* samples(entries: Scan['entries'], since: number, peers?: PeerSamples) {
    for (const [session, entry] of entries) {
      if (isPeer(session)) continue
      for (const sample of entry.aggregate.requestSamples) {
        if (sample.time < since) continue
        const { time, speed, firstToken, model, buckets, key } = sample
        yield { session, time, speed, firstToken, model, ...buckets,
          durationMs: peers ? duration(entry, key, time) : undefined }
      }
    }
    if (peers) {
      for (const sample of peers(since)) {
        yield { ...sample, durationMs: duration(entries.get(sample.session), sample.key, sample.time) }
      }
    }
  }

  function report(days: number, peers?: PeerSamples): Promise<UsageReport>
  function report(days: number, peers: PeerSamples, projection: 'summary'): Promise<UsageSummary>
  async function report(days: number, peers?: PeerSamples, projection?: 'summary') {
    const owner = !!peers
    // A legacy personal scan skips peer logs. Finish it before requesting the
    // additional timing data; never mutate one session's fold concurrently.
    while (owner && pending && !pending.owner) await pending.read
    pending ??= { owner, read: scan(owner).finally(() => { pending = undefined }) }
    const { entries, failed } = await pending.read
    if (peers) {
      // A scan can cross midnight. Both sources and the projection share its completion time.
      const now = Date.now()
      const project = projection === 'summary' ? ownerUsageSummary : ownerUsageReport
      return project(samples(entries, usageStart(days, now), peers), days, failed.size, now)
    }
    const partial = [...failed].filter(id => !isPeer(id)).length
    return usageReport(samples(entries, usageStart(days)), partial)
  }
  return report
}
