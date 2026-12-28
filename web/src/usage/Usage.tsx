import { useEffect, useState } from 'react'
import { Button, IconDataOutlineRegular, IconRefreshOutlineRegular, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { StudioApi, UsagePricing, UsageSummary } from '../../../src/shared/studio.ts'
import { api, describe, LoginRequired } from '../team.ts'
import { Activity } from './Activity.tsx'
import { Summary } from './Summary.tsx'

const windows = [[1, '今天'], [7, '近 7 天'], [30, '近 30 天'], [0, '全部']] as const
type Load = { query: StudioApi['usageSummary'][0] }
type Result = { load: Load; report?: UsageSummary; error?: string }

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
  const [load, setLoad] = useState<Load>({ query: { days: 0 } })
  const [result, setResult] = useState<Result>()
  // Only a manual refresh reuses the selected range, never a switch away and back.
  const { query } = load
  const current = result?.load.query === query ? result : undefined
  const busy = current?.load !== load
  useEffect(() => {
    const controller = new AbortController()
    api('usageSummary', load.query, controller.signal).then(report => {
      if (controller.signal.aborted) return
      if (!report.activity) throw new Error('无法读取用量')
      setResult({ load, report })
    }).catch(error => {
      if (controller.signal.aborted) return
      setResult(previous => ({
        load, error: describe(error),
        report: !(error instanceof LoginRequired) && previous?.load.query === load.query ? previous.report : undefined,
      }))
    })
    return () => controller.abort()
  }, [load])

  const { days } = query
  const range = windows.find(([value]) => value === days)![1]
  // A request can have a per-call price even when the activity total is zero.
  const report = current?.report?.totals.requests ? current.report : undefined
  const partial = current?.report?.partial
  const prices = usePricing(!!result?.report?.totals.requests)
  return <section className="spark-usage" aria-label="Token 用量" aria-busy={busy}>
    <div className="spark-usage-body">
      <header className="spark-usage-filters">
        <h1 className="spark-grow">Token 用量</h1>
        <div className="spark-row" role="group" aria-label="统计范围">
          {windows.map(([value, label]) => <Button key={value} size="sm" aria-pressed={days === value}
            onClick={() => { if (days !== value) setLoad({ query: { days: value } }) }}>{label}</Button>)}
        </div>
        <Button disabled={busy} aria-busy={busy} onClick={() => setLoad({ query })}
          icon={busy ? <StateDot state="ongoing" size={16} /> : <IconRefreshOutlineRegular size={16} />}>刷新</Button>
      </header>
      {busy && !current?.report && <p role="status">正在统计用量…</p>}
      {!busy && current?.error && <p role="alert">{current.error}{current.report && '（仍显示上次数据）'}</p>}
      {!!partial && <p role="alert">{partial} 个会话未能更新，统计可能不完整。</p>}
      {partial === 0 && !report && <p role="status" className="spark-usage-empty">
        <IconDataOutlineRegular size={32} aria-hidden="true" />此期间暂无用量
      </p>}
      <Activity activity={report?.activity} days={days} range={range} />
      {report && <Summary totals={report.totals} models={report.models} total={report.activity.total} {...prices} />}
    </div>
  </section>
}
