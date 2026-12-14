import { useEffect, useId, useState } from 'react'
import {
  Button, IconDataOutlineRegular, IconDownloadOutlineRegular, IconRefreshOutlineRegular, SegmentedControl,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { UsageQuery, UsageReport, UsageRequest, UsageRow } from '../../src/shared/studio.ts'
import { cacheHitRate, inputTokens, totalTokens } from '../../src/plugins/vendor/token/shared/model.ts'
import { api, describe } from './team.ts'
import { exportUsage } from './usageCsv.ts'

const channels = [
  { value: 'personal', label: '个人会话' }, { value: 'peer', label: '好友任务' },
] as const
const windows = [[1, '今天'], [7, '近 7 天'], [30, '近 30 天'], [0, '全部']] as const
const measures = [
  ['uncachedInputTokens', '未缓存输入'], ['cacheReadTokens', '缓存读取'],
  ['cacheWriteTokens', '缓存写入'], ['outputTokens', '输出'],
] as const
const views = [
  { value: 'models', label: '按模型' }, { value: 'sessions', label: '按会话' },
  { value: 'days', label: '按时间' }, { value: 'recent', label: '请求明细' },
] as const

const count = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 }).format
const timestamp = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false }).format

function cost(row: UsageRow | UsageRequest) {
  const price = row.costUsd
  if (price === null) return 'requests' in row && !row.requests ? '—' : '未定价'
  const amount = price > 0 && price < 0.000001 ? '< $0.000001' : '$' + price.toFixed(price < 0.01 && price > 0 ? 6 : 2)
  return 'unpriced' in row && row.unpriced ? amount + ' *' : amount
}

function Summary({ report }: { report: UsageReport }) {
  const { totals, sessions, pricingDate } = report
  const total = totalTokens(totals)
  return <div className="spark-usage-summary">
    <div className="spark-usage-stats">
      <div>
        <span>Token 合计</span>
        <strong>{count(total)}</strong>
        <span>{count(totals.requests)} 次请求 · {count(sessions.length)} 个会话</span>
      </div>
      <div>
        <span>缓存命中率</span>
        <strong>{inputTokens(totals) ? percent(cacheHitRate(totals)) : '—'}</strong>
      </div>
      <div>
        <span>预估费用 (USD)</span>
        <strong>{cost(totals)}</strong>
      </div>
    </div>
    <div className="spark-usage-strip" aria-hidden="true">
      {measures.map(([key]) => <i key={key} data-measure={key} style={{ flex: totals[key] }} />)}
    </div>
    <dl className="spark-usage-measures">
      {measures.map(([key, label]) => <div key={key}>
        <dt><i data-measure={key} />{label}</dt>
        <dd>{count(totals[key])}</dd>
      </div>)}
    </dl>
    {totals.costUsd !== null && <div className="spark-subtle">
      {totals.unpriced > 0 && '* ' + count(totals.unpriced) + ' 次请求未定价，不计入费用。'}
      按 {pricingDate} 内置单价估算，不代表订阅扣费或剩余额度。实际费用以服务商账单为准。
    </div>}
  </div>
}

function UsageLine({ row, maximum }: { row: UsageRow | UsageRequest; maximum: number }) {
  const total = totalTokens(row)
  const grouped = 'label' in row
  return <li className="spark-usage-line">
    <div className="spark-usage-label">
      <b>{grouped ? row.label : row.model}</b>
      <span className="spark-subtle">{grouped ? count(row.requests) + ' 次请求' : timestamp(row.time)}</span>
      {grouped && <div aria-hidden="true"><i style={{ width: (maximum ? total * 100 / maximum : 0) + '%' }} /></div>}
    </div>
    <span data-label="Token 合计">{count(total)}</span>
    {measures.map(([key, label]) => <span key={key} data-label={label}>{count(row[key])}</span>)}
    <span data-label="预估费用">{cost(row)}</span>
    {!grouped && <div className="spark-usage-timing spark-subtle">
      <span>{row.session}</span>
      <span>首字延迟 {row.firstToken === null ? '—' : count(row.firstToken) + ' ms'}</span>
      <span>速度 {row.speed === null ? '—' : count(row.speed) + ' Token/s'}</span>
    </div>}
  </li>
}

const pageSize = 12

function Breakdown({ report, channel, days }: UsageQuery & { report?: UsageReport }) {
  const id = useId()
  const [view, setView] = useState<typeof views[number]['value']>('models')
  const [requestedPage, setPage] = useState(0)
  const today = days === 1
  const rows = (view === 'days' && today ? report?.hours : report?.[view]) ?? []
  const pages = Math.ceil(rows.length / pageSize)
  const page = Math.min(requestedPage, Math.max(0, pages - 1))
  useEffect(() => setPage(0), [channel, days])
  // Loading isn't an empty result. Only a completed report can shrink the saved page.
  useEffect(() => {
    if (report && page !== requestedPage) setPage(page)
  }, [report, page, requestedPage])
  if (!report?.totals.requests) return null
  const maximum = rows.reduce((max, row) => Math.max(max, totalTokens(row)), 0)
  const label = { models: '模型', sessions: '会话', days: today ? '小时' : '日期', recent: '模型 / 请求时间' }[view]

  return <div className="spark-usage-breakdown">
    <SegmentedControl id={id} label="统计维度" options={views} value={view}
      onChange={next => { setView(next); setPage(0) }} />
    <div role="tabpanel" aria-labelledby={id + '-' + view} id={id + '-' + view + '-panel'}>
      <div className="spark-usage-head spark-subtle">
        <span>{label}</span><span>Token 合计</span>
        {measures.map(([key, name]) => <span key={key}>{name}</span>)}
        <span>预估费用</span>
      </div>
      <ul>
        {rows.slice(page * pageSize, (page + 1) * pageSize).map((row, i) =>
          <UsageLine key={'label' in row ? row.label : page * pageSize + i} row={row} maximum={maximum} />)}
      </ul>
      {pages > 1 && <div className="spark-row spark-usage-pages">
        <Button size="sm" disabled={!page} onClick={() => setPage(page - 1)}>上一页</Button>
        <span className="spark-subtle">{page + 1} / {pages}</span>
        <Button size="sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>下一页</Button>
      </div>}
    </div>
  </div>
}

type Result = { query: UsageQuery; report?: UsageReport; error?: string }

export function Usage() {
  const id = useId()
  const [query, setQuery] = useState<UsageQuery>({ channel: 'personal', days: 7 })
  const [result, setResult] = useState<Result>()
  // Never show (or export) the previous source during a channel or range change.
  const current = result?.query === query ? result : undefined
  const report = current?.report
  useEffect(() => {
    const controller = new AbortController()
    api('usage', query, controller.signal).then(report => {
      if (!controller.signal.aborted) setResult({ query, report })
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ query, error: describe(error) })
    })
    return () => controller.abort()
  }, [query])

  const { channel, days } = query
  return <section className="spark-usage" aria-label="Token 用量">
    <div className="spark-usage-body">
      <header className="spark-row">
        <h1 className="spark-grow">Token 用量</h1>
        <Button disabled={!current} icon={<IconRefreshOutlineRegular size={16} />}
          onClick={() => setQuery({ ...query })}>刷新</Button>
        <Button variant="outline" disabled={!report?.recent.length} icon={<IconDownloadOutlineRegular size={16} />}
          onClick={() => report && exportUsage(query, report.recent)}>导出 CSV</Button>
      </header>
      <div className="spark-usage-filters">
        <SegmentedControl id={id} options={channels} label="用量来源" value={channel}
          onChange={channel => setQuery({ channel, days })} />
        <div className="spark-row" role="group" aria-label="统计范围">
          {windows.map(([value, label]) => <Button key={value} size="sm"
            aria-pressed={days === value} variant={days === value ? 'toolbar' : 'ghost'}
            onClick={() => setQuery({ channel, days: value })}>{label}</Button>)}
        </div>
      </div>
      <div role="tabpanel" aria-labelledby={id + '-' + channel} id={id + '-' + channel + '-panel'}>
        <p className="spark-usage-source">
          {channel === 'peer'
            ? '好友交给本机的任务，以及你在同一会话里的追问，都计入好友任务。'
            : '你发起的「好友模式」会话计入个人用量，不含对方工作台的用量。'}
        </p>
        {!current && <p role="status">正在统计用量…</p>}
        {current?.error && <p role="alert">{current.error}</p>}
        {report && <>
          {report.partial > 0 && <p role="alert">{report.partial} 个会话未能更新，统计可能不完整。</p>}
          {report.totals.requests ? <Summary report={report} /> : <p className="spark-usage-empty" role="status">
            <IconDataOutlineRegular size={28} />
            此期间暂无{channel === 'peer' ? '好友任务' : '个人会话'}用量
          </p>}
        </>}
        <Breakdown channel={channel} days={days} report={report} />
      </div>
    </div>
  </section>
}
