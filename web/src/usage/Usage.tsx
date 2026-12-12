import { useEffect, useState } from 'react'
import { ChartNoAxesCombined, Download, RefreshCw, SlidersHorizontal } from 'lucide-react'
import type { StudioApi, UsageReport } from '../../../src/shared/studio.ts'
import { cacheHitRate, totalTokens } from '../../../src/plugins/vendor/token/shared/model.ts'
import { formatAmount, type CostEstimate } from '../../../src/plugins/vendor/token/shared/pricing.ts'
import { api, describe } from '../api.ts'
import { Button, Spinner } from '../ui.tsx'
import { Breakdown, number, Trend } from './Breakdown.tsx'
import { PriceEditor, usePrices } from './Prices.tsx'
import './usage.css'

type Period = StudioApi['usage'][0]['days']
const ranges = [[1, '今天'], [7, '近 7 天'], [30, '近 30 天'], [365, '近一年'], [0, '全部']] as const

function download(data: UsageReport, estimate: CostEstimate, days: Period) {
  const link = document.createElement('a')
  const text = JSON.stringify({ lastDays: days, report: data, estimate }, null, 2)
  link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  link.download = 'spark-harness-usage-' + Date.now() + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

function Report({ data, days }: { data: UsageReport; days: Period }) {
  const [editing, setEditing] = useState(false)
  const prices = usePrices(data.models)
  const { estimate } = prices
  const { totals } = data
  const rate = cacheHitRate(totals).toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
  const cost = estimate.totals.map(item => formatAmount(item.amount, item.currency)).join(' + ')
  if (!totals.requests) return <div className="usage-empty panel">
    <ChartNoAxesCombined />
    <h2>这段时间暂无用量</h2>
    <p className="muted">模型返回 Token 用量后，会在这里按请求统计。</p>
  </div>
  return <>
    <dl className="metrics">
      <div><dt>总 Token</dt><dd>{number(totalTokens(totals))}</dd></div>
      <div><dt>请求次数</dt><dd>{number(totals.requests)}</dd></div>
      <div><dt>缓存命中率</dt><dd>{rate}</dd></div>
      <div><dt>预估费用</dt><dd>{cost || '未定价'}</dd></div>
    </dl>
    <Trend days={data.days} />
    <Breakdown data={data} estimate={estimate} />
    <div className="usage-foot flex spread">
      <small>按内置或自定义单价估算{estimate.unpricedModels ? '，不含 ' + estimate.unpricedModels + ' 个未定价模型' : ''}。</small>
      <div className="flex">
        <Button variant="outline" size="sm" onClick={() => setEditing(true)}><SlidersHorizontal />模型单价</Button>
        <Button variant="outline" size="sm" onClick={() => download(data, estimate, days)}><Download />导出</Button>
      </div>
    </div>
    {editing && <PriceEditor prices={prices} close={() => setEditing(false)} />}
  </>
}

export default function Usage({ busy }: { busy: boolean }) {
  const [days, setDays] = useState<Period>(7)
  const [data, setData] = useState<UsageReport>()
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void api('usage', { days }, controller.signal).then(report => {
      if (controller.signal.aborted) return
      setData(report)
      setError('')
    }).catch(e => { if (!controller.signal.aborted) setError(describe(e)) })
    return () => controller.abort()
  }, [days, refresh, busy])

  return <div className="page-scroll">
    <div className="page-content stack usage">
      <div className="flex spread usage-head">
        <h2>用量概览</h2>
        <div className="flex">
          <select aria-label="统计时段" value={days}
            onChange={e => { setData(undefined); setDays(Number(e.target.value) as Period) }}>
            {ranges.map(([value, title]) => <option key={value} value={value}>{title}</option>)}
          </select>
          <Button size="icon" variant="outline" aria-label="刷新用量" onClick={() => setRefresh(n => n + 1)}><RefreshCw /></Button>
        </div>
      </div>
      {error ? <p className="error" role="alert">{error}</p> : data ?
        <Report data={data} days={days} /> : <div className="empty-block"><Spinner /></div>}
    </div>
  </div>
}
