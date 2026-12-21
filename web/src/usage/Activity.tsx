import { type KeyboardEvent, type PointerEvent, useMemo, useState } from 'react'
import { Button, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { UsageActivity } from '../../../src/shared/studio.ts'
import { yearSeries, type Mode } from './yearSeries.ts'

const modes = [['day', '每天'], ['week', '每周'], ['cumulative', '累计总量']] as const
const exact = new Intl.NumberFormat('zh-CN').format
const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format

function elapsed(ms: number | null) {
  if (ms === null) return '—'
  if (ms < 1000) return exact(ms) + ' 毫秒'
  if (ms < 60_000) return Math.floor(ms / 100) / 10 + ' 秒'
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return minutes + ' 分 ' + Math.floor(ms / 1000) % 60 + ' 秒'
  return Math.floor(minutes / 60) + ' 小时 ' + minutes % 60 + ' 分'
}

function Metrics({ activity, range }: { activity: UsageActivity; range: string }) {
  const { total, peak, longestTaskMs, longestStreak, currentStreak } = activity
  const peakDay = Object.keys(activity.daily).sort().find(date => activity.daily[date] === peak)
  const metrics = [
    ['累计 Token 数', compact(total), exact(total) + ' Token'],
    ['Token 用量峰值', compact(peak), (peakDay ?? '单日') + ' · ' + exact(peak) + ' Token'],
    ['最长任务用时', elapsed(longestTaskMs), longestTaskMs === null ? '暂无完整用时记录' : exact(longestTaskMs) + ' 毫秒'],
    ['最长连续天数', exact(longestStreak) + ' 天'],
    ['当前连续天数', exact(currentStreak) + ' 天'],
  ]
  return <div className="spark-usage-metrics" role="group" aria-label={range}>
    {metrics.map(([label, value, detail]) => {
      const content = <><strong>{value}</strong><span>{label}</span></>
      return detail ? <Tooltip key={label} label={detail} side="bottom" portal openOnClick>
        <Button aria-label={label + '，' + detail}>{content}</Button>
      </Tooltip> : <div key={label}>{content}</div>
    })}
  </div>
}

type Series = ReturnType<typeof yearSeries>

function Plot({ series, mode }: { series: Series; mode: Mode }) {
  const { points, columns, rows, lead, length, ratio } = series
  if (mode === 'cumulative') {
    const levels = points.map(({ value }) => 97 - 94 * ratio(value))
    const line = levels.map((y, i) => (i + 0.5) + ',' + y).join(' ')
    const path = '0,' + levels[0] + ' ' + line + ' ' + points.length + ',' + levels[levels.length - 1]
    return <svg aria-hidden="true" viewBox={'0 0 ' + columns + ' 100'} preserveAspectRatio="none">
      <polygon points={'0,100 ' + path + ' ' + points.length + ',100'} opacity="0.08" fill="currentColor" />
      <polyline points={path} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  }
  return <div aria-hidden="true" className="spark-activity-cells" style={{
    gridTemplateColumns: 'repeat(' + columns + ', minmax(0, 1fr))', gridTemplateRows: 'repeat(' + rows + ', 1fr)',
  }}>
    {Array.from({ length: rows * columns }, (_, slot) => {
      const i = slot - lead
      if (i < 0 || i >= length) return <i key={slot} />
      const point = points[i]
      if (!point) return <i key={slot} data-level="future" />
      const portion = ratio(point.value)
      return <i key={slot} data-level={Math.ceil(Math.sqrt(portion) * 4)}
        style={rows === 1 ? { height: Math.max(2, portion * 100) + '%' } : undefined} />
    })}
  </div>
}

type Range = { days: number; range: string }

function Chart({ activity, year, mode, days, range }: Range & { activity: UsageActivity; year: string; mode: Mode }) {
  const series = useMemo(() => yearSeries(activity, year, mode, days), [activity, year, mode, days])
  const plot = useMemo(() => <Plot series={series} mode={mode} />, [series, mode])
  const { columns, rows, lead, points, ratio } = series
  const [cursor, setCursor] = useState<number>()
  const last = points.length - 1
  const index = Math.min(cursor ?? last, last)
  const { date, end, value } = points[index]
  const label = date + (end !== date ? ' 至 ' + end : '') + ' · ' + exact(value) + ' Token'
  const slot = index + lead
  const x = 100 * (Math.floor(slot / rows) + 0.5) / columns
  const calendar = rows === 7
  const y = calendar ? 100 * (slot % rows + 0.5) / rows : 97 - 94 * ratio(value)

  function pick(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    const col = Math.floor((event.clientX - box.left) * columns / box.width)
    const row = Math.floor((event.clientY - box.top) * rows / box.height)
    const next = col * rows + row - lead
    setCursor(next >= 0 && next <= last ? next : undefined)
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const targets: Record<string, number> = {
      Home: 0, End: last, ArrowLeft: index - rows, ArrowRight: index + rows,
      ArrowUp: index + (rows === 1 ? 1 : -1), ArrowDown: index + (rows === 1 ? -1 : 1),
    }
    if (event.key === 'Escape') setCursor(undefined)
    else if (Object.hasOwn(targets, event.key)) setCursor(Math.max(0, Math.min(last, targets[event.key])))
    else return
    event.preventDefault()
  }

  return <div className="spark-activity-chart" data-view={calendar ? 'calendar' : mode === 'cumulative' ? 'line' : 'bars'}>
    <div className="spark-activity-plot" tabIndex={0} role="slider"
      aria-label={(days ? range : year + ' 年') + ' Token 活动，' + modes.find(([name]) => name === mode)![1]}
      aria-description={calendar ? '上下逐日，左右逐周，Home 和 End 到首尾' : '左右方向键切换，Home 和 End 到首尾'}
      aria-valuemin={1} aria-valuemax={points.length} aria-valuenow={index + 1} aria-valuetext={label}
      onKeyDown={navigate} onFocus={() => setCursor(last)} onBlur={() => setCursor(undefined)}
      onPointerDown={event => { event.currentTarget.focus({ preventScroll: true }); pick(event) }}
      onPointerMove={pick} onPointerLeave={event => { if (event.pointerType === 'mouse') setCursor(undefined) }}>
      {plot}
      {cursor !== undefined && <>
        <span className="spark-activity-cursor" style={{ left: x + '%', top: y + '%', width: calendar ? 100 / columns + '%' : undefined,
          height: calendar ? 100 / rows + '%' : undefined }} />
        <span role="tooltip" style={{ left: 'clamp(min(50%, 132px), ' + x + '%, max(50%, 100% - 132px))',
          bottom: 'calc(' + (100 - y) + '% + 15px)' }}>{label}</span>
      </>}
    </div>
    {days ? <div className="spark-activity-dates" aria-hidden="true">
      <span>{points[0].date}</span>
      {days > 1 && <span>{activity.today}</span>}
    </div> : <div className="spark-activity-months" aria-hidden="true">
      {Array.from({ length: 12 }, (_, i) => <span key={i}>{i + 1}月</span>)}
    </div>}
  </div>
}

export function Activity({ activity, days, range }: Range & { activity?: UsageActivity }) {
  const [mode, setMode] = useState<Mode>('day')
  const [selected, setSelected] = useState('')
  if (!activity) return null
  const current = activity.today.slice(0, 4)
  const years = days ? [current] : [...new Set([current, ...Object.keys(activity.daily).map(date => date.slice(0, 4))])].sort().reverse()
  const year = years.includes(selected) ? selected : current
  return <>
    <Metrics activity={activity} range={days ? range : '全部时间'} />
    <section className="spark-activity" aria-label="Token 活动">
      <div className="spark-row">
        <h2>Token 活动</h2>
        {years.length > 1 && <select aria-label="活动年份" value={year} onChange={event => setSelected(event.currentTarget.value)}>
          {years.map(value => <option key={value} value={value}>{value} 年</option>)}
        </select>}
        <div role="group" aria-label="活动视图">
          {modes.map(([name, label]) => <Button key={name} size="sm" aria-pressed={mode === name}
            onClick={() => setMode(name)}>{label}</Button>)}
        </div>
      </div>
      <Chart key={year + mode + days} activity={activity} year={year} mode={mode} days={days} range={range} />
    </section>
  </>
}
