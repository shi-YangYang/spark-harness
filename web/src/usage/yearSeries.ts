import type { UsageActivity } from '../../../src/shared/studio.ts'
import { enumerateDays, lastDays } from '../../../src/plugins/vendor/token/shared/dates.ts'

export type Mode = 'day' | 'week' | 'cumulative'
type Point = { date: string; end: string; value: number }

/** Keep host calendar keys even when the browser uses a different time zone.
 * Weeks start on Monday and are clipped to the visible range and today. */
export function yearSeries({ daily, today }: UsageActivity, year: string, mode: Mode, count: number) {
  const days = count ? lastDays(today, count) : enumerateDays(year + '-01-01', year + '-12-31')
  const calendar = !count && mode === 'day'
  const offset = (new Date(days[0] + 'T12:00:00Z').getUTCDay() + 6) % 7
  const weeks = Math.ceil((offset + days.length) / 7)
  const points: Point[] = []
  let baseline = 0
  if (!count && mode === 'cumulative') {
    for (const [date, value] of Object.entries(daily)) if (date < days[0]) baseline += value
  }
  let sum = baseline
  for (const [index, date] of days.entries()) {
    if (date > today) break
    const value = daily[date] ?? 0
    sum += value
    if (mode === 'week' && index && (offset + index) % 7 !== 0) {
      const last = points[points.length - 1]
      last.end = date
      last.value += value
    } else points.push({ date, end: date, value: mode === 'cumulative' ? sum : value })
  }
  const max = Math.max(...points.map(p => p.value))
  const ratio = (value: number) => (value - baseline) / (max - baseline || 1)
  return {
    points, ratio,
    rows: calendar ? 7 : 1,
    columns: calendar || mode === 'week' ? weeks : days.length,
    lead: calendar ? offset : 0,
    length: mode === 'week' ? weeks : days.length,
  }
}
