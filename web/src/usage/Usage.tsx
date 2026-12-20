import { useEffect, useState } from 'react'
import { Button, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { UsageActivity, UsageQuery } from '../../../src/shared/studio.ts'
import { api, describe } from '../team.ts'
import { Activity } from './Activity.tsx'

const windows = [[1, '今天'], [7, '近 7 天'], [30, '近 30 天'], [0, '全部']] as const
type Result = { query: UsageQuery; activity?: UsageActivity; partial?: number; error?: string }

export function Usage() {
  const [query, setQuery] = useState<UsageQuery>({ channel: 'owner', days: 0 })
  const [result, setResult] = useState<Result>()
  // Include refreshes of the same range in the request identity.
  const current = result?.query === query ? result : undefined
  useEffect(() => {
    const controller = new AbortController()
    api('usage', query, controller.signal).then(({ activity, partial }) => {
      if (controller.signal.aborted) return
      setResult(activity ? { query, activity, partial } : { query, error: '无法读取用量' })
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ query, error: describe(error) })
    })
    return () => controller.abort()
  }, [query])

  const { days } = query
  const range = windows.find(([value]) => value === days)![1]
  const activity = current?.activity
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
      {!!current?.partial && <p role="alert">{current.partial} 个会话未能更新，统计可能不完整。</p>}
      <Activity activity={current?.partial && !activity?.total ? undefined : activity} days={days} range={range} />
      {!current?.partial && activity?.total === 0 && <p role="status">此期间暂无用量</p>}
    </div>
  </section>
}
