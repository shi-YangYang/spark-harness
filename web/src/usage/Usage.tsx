import { useEffect, useState } from 'react'
import { Button, IconDataOutlineRegular, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { UsagePricing, UsageQuery, UsageReport } from '../../../src/shared/studio.ts'
import { api, describe } from '../team.ts'
import { Activity } from './Activity.tsx'
import { Summary } from './Summary.tsx'

const windows = [[1, '今天'], [7, '近 7 天'], [30, '近 30 天'], [0, '全部']] as const
type Report = Required<Pick<UsageReport, 'activity' | 'totals' | 'models'>>
type Result = { query: UsageQuery; partial?: number; report?: Report; error?: string }

// The public catalog is independent of the range. Keep one pending request
// through filter changes and always apply its result to the visible report.
function usePricing(hasRequests: boolean) {
  const [pricing, setPricing] = useState<UsagePricing>()
  const updating = hasRequests && (!pricing || pricing.expiresAt <= Date.now())
  useEffect(() => {
    if (!updating) return
    const controller = new AbortController()
    api('usagePricing', {}, controller.signal).then(data => {
      if (!controller.signal.aborted) setPricing(data)
    }).catch(() => {
      if (!controller.signal.aborted) setPricing({ rates: {}, expiresAt: Date.now() + 300_000 })
    })
    return () => controller.abort()
  }, [updating])
  return { pricing, updating }
}

export function Usage() {
  const [query, setQuery] = useState<UsageQuery>({ channel: 'owner', days: 0 })
  const [result, setResult] = useState<Result>()
  // Include refreshes of the same range in the request identity.
  const current = result?.query === query ? result : undefined
  useEffect(() => {
    const controller = new AbortController()
    api('usage', query, controller.signal).then(({ activity, partial, models, totals }) => {
      if (controller.signal.aborted) return
      if (!activity) return setResult({ query, error: '无法读取用量' })
      // A request can have a per-call price even when the activity total is zero.
      setResult({ query, partial, report: totals.requests ? { activity, models, totals } : undefined })
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ query, error: describe(error) })
    })
    return () => controller.abort()
  }, [query])

  const { days } = query
  const range = windows.find(([value]) => value === days)![1]
  const report = current?.report
  const partial = current?.partial
  const prices = usePricing(!!result?.report)
  return <section className="spark-usage" aria-label="Token 用量">
    <div className="spark-usage-body">
      <header className="spark-usage-filters">
        <h1 className="spark-grow">Token 用量</h1>
        <div className="spark-row" role="group" aria-label="统计范围">
          {windows.map(([value, label]) => <Button key={value} size="sm" aria-pressed={days === value}
            onClick={() => { if (days !== value) setQuery({ ...query, days: value }) }}>{label}</Button>)}
        </div>
        <Button disabled={!current} icon={<IconRefreshOutlineRegular size={16} />}
          onClick={() => setQuery({ ...query })}>刷新</Button>
      </header>
      {!current && <p role="status">正在统计用量…</p>}
      {current?.error && <p role="alert">{current.error}</p>}
      {!!partial && <p role="alert">{partial} 个会话未能更新，统计可能不完整。</p>}
      {partial === 0 && !report && <p role="status" className="spark-usage-empty">
        <IconDataOutlineRegular size={32} aria-hidden="true" />此期间暂无用量
      </p>}
      <Activity activity={report?.activity} days={days} range={range} />
      {report && <Summary totals={report.totals} models={report.models} total={report.activity.total} {...prices} />}
    </div>
  </section>
}
