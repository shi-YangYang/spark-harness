import { createHash } from 'node:crypto'
import type { UsageActivity, UsageReport, UsageRequest, UsageRow, UsageSummary } from '../shared/studio.ts'
import { snapshotRate } from './usage-rates.ts'
import { BUILTIN_PRICE_UPDATED } from './vendor/token/shared/builtin-prices.ts'
import { addDays, dayKey, hourKey, hourLabel, todayKey } from './vendor/token/shared/dates.ts'
import { addBuckets, cloneBuckets, emptyBuckets, totalTokens } from './vendor/token/shared/model.ts'
import { costOf } from './vendor/token/shared/pricing.ts'

export type Sample = Omit<UsageRequest, 'costUsd'>
type OwnerSamples = Iterable<Sample & { durationMs?: number }>

export function usageStart(days: number, now = Date.now()) {
  if (!days) return 0
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  start.setDate(start.getDate() - days + 1)
  return start.getTime()
}

function row(label: string): UsageRow {
  return { label, ...emptyBuckets(), requests: 0, costUsd: null, unpriced: 0 }
}

function group(rows: Map<string, UsageRow>, label: string) {
  if (!rows.has(label)) rows.set(label, row(label))
  return rows.get(label)!
}

// Only allow OpenRouter's rolling aliases, not arbitrary ~user/path strings.
const rollingAlias = /^~(?!sk-)[a-z0-9]+(?:-[a-z0-9]+)*\/(?!sk-)[a-z0-9]+(?:-[a-z0-9]+)*-latest(?::free|:tee)?$/

// Accept model ids (including vendor/model and model:version), never URLs or file paths.
function modelLabel(model: string) {
  if (model.startsWith('~')) return rollingAlias.test(model) ? model : '未知模型'
  return /^[\p{L}\d][\p{L}\d._+-]*(?:\/[\p{L}\d][\p{L}\d._+-]*)?(?::[\p{L}\d._+-]+)?$/u.test(model)
    && !/^sk-/i.test(model) ? model : '未知模型'
}

function record(current: UsageRow, sample: Sample, costUsd: number | null) {
  addBuckets(current, sample)
  current.requests++
  if (costUsd === null) current.unpriced++
  else current.costUsd = (current.costUsd ?? 0) + costUsd
}

const byUsage = (a: UsageRow, b: UsageRow) => totalTokens(b) - totalTokens(a) || a.label.localeCompare(b.label)

/** Only full reports collect details. Both projections price each request identically, including zero-token calls. */
function summarize(samples: Iterable<Sample>, detail?: (sample: Sample, model: string, costUsd: number | null) => void) {
  const totals = row('全部')
  const models = new Map<string, UsageRow>()
  const rates = new Map<string, ReturnType<typeof snapshotRate>>()
  for (const sample of samples) {
    const model = modelLabel(sample.model)
    if (!rates.has(model)) rates.set(model, snapshotRate(model))
    const costUsd = costOf(sample, rates.get(model))
    record(totals, sample, costUsd)
    record(group(models, model), sample, costUsd)
    detail?.(sample, model, costUsd)
  }
  return { totals, models: [...models.values()].sort(byUsage) }
}

/** Both sources cross the same allowlist. Never serialize a session header, event or SDK notification. */
export function usageReport(samples: Iterable<Sample>, partial = 0, today = todayKey()): UsageReport {
  const days = new Map<string, UsageRow>()
  const hours = new Map<string, UsageRow>()
  const sessions = new Map<string, UsageRow>()
  const recent: UsageRequest[] = []
  const aliases = new Map<string, string>()
  const { totals, models } = summarize(samples, (sample, model, costUsd) => {
    const { time, speed, firstToken } = sample
    if (!aliases.has(sample.session)) {
      aliases.set(sample.session, '会话 · ' + createHash('sha256').update(sample.session).digest('hex').slice(0, 12))
    }
    const session = aliases.get(sample.session)!
    recent.push({ time, speed, firstToken, session, model, costUsd, ...cloneBuckets(sample) })
    const day = dayKey(time)
    record(group(days, day), sample, costUsd)
    record(group(sessions, session), sample, costUsd)
    if (day === today) record(group(hours, hourLabel(hourKey(time))), sample, costUsd)
  })
  const byTime = (a: UsageRow, b: UsageRow) => b.label.localeCompare(a.label)
  return {
    totals, partial, pricingDate: BUILTIN_PRICE_UPDATED,
    days: [...days.values()].sort(byTime), hours: [...hours.values()].sort(byTime),
    models, sessions: [...sessions.values()].sort(byUsage),
    recent: recent.sort((a, b) => b.time - a.time),
  }
}

/** Both sources and all metrics share the same host-local reporting window.
 * Activity retains neither an identifier nor an individual timestamp. */
function withActivity<T>(samples: OwnerSamples, days: number, now: number,
  project: (selected: Iterable<Sample>, today: string) => T) {
  const today = todayKey(now)
  const since = usageStart(days, now)
  const activity: UsageActivity = {
    today, daily: {}, total: 0, peak: 0, longestTaskMs: null, longestStreak: 0, currentStreak: 0,
  }
  function* selected() {
    for (const sample of samples) {
      if (!(sample.time >= since && sample.time <= now)) continue
      const tokens = totalTokens(sample)
      if (tokens > 0) {
        const day = dayKey(sample.time)
        const sum = (activity.daily[day] ?? 0) + tokens
        activity.daily[day] = sum
        activity.total += tokens
        activity.peak = Math.max(activity.peak, sum)
        if (sample.durationMs !== undefined) {
          activity.longestTaskMs = Math.max(activity.longestTaskMs ?? 0, sample.durationMs)
        }
      }
      yield sample
    }
  }
  const report = project(selected(), today)
  let next = ''
  let streak = 0
  for (const day of Object.keys(activity.daily).sort()) {
    streak = day === next ? streak + 1 : 1
    activity.longestStreak = Math.max(activity.longestStreak, streak)
    if (day === today) activity.currentStreak = streak
    next = addDays(day, 1)
  }
  return { ...report, activity }
}

export function ownerUsageReport(samples: OwnerSamples, days: number, partial = 0, now = Date.now()): UsageReport {
  return withActivity(samples, days, now, (selected, today) => usageReport(selected, partial, today))
}

export function ownerUsageSummary(samples: OwnerSamples, days: number, partial = 0, now = Date.now()): UsageSummary {
  return withActivity(samples, days, now, selected => ({ ...summarize(selected), partial }))
}
