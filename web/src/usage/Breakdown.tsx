import { useState } from 'react'
import { totalTokens } from '../../../src/plugins/vendor/token/shared/model.ts'
import { formatAmount, type CostEstimate } from '../../../src/plugins/vendor/token/shared/pricing.ts'
import type { Counts, UsageReport, UsageRow } from '../../../src/shared/studio.ts'
import { stamp } from '../ui.tsx'

const tabs = { models: '模型', days: '日期', sessions: '会话', recent: '近期请求' }
type Tab = keyof typeof tabs
const ids = Object.keys(tabs) as Tab[]
export const number = (n: number) => n.toLocaleString('zh-CN')

function TokenCells({ row }: { row: Counts }) {
  return <>
    <td>{number(totalTokens(row))}</td><td>{number(row.uncachedInputTokens)}</td>
    <td>{number(row.outputTokens)}</td><td>{number(row.cacheReadTokens)}</td><td>{number(row.cacheWriteTokens)}</td>
  </>
}

export function Breakdown({ data, estimate }: { data: UsageReport; estimate: CostEstimate }) {
  const [tab, setTab] = useState<Tab>('models')
  const recent = tab === 'recent'
  const models = tab === 'models'
  return <section className="panel breakdown">
    <div className="usage-tabs">
      {ids.map(id => <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{tabs[id]}</button>)}
    </div>
    <div className="table-overflow" key={tab}>
      <table>
        <thead><tr>
          {recent ? <><th>时间</th><th>模型</th><th>会话</th></> : <><th>{tabs[tab]}</th><th>请求</th></>}
          <th>总计</th><th>未缓存输入</th><th>输出</th><th>缓存读取</th><th>缓存写入</th>
          {recent && <><th>首字延迟</th><th>生成速度</th></>}
          {models && <th>预估费用</th>}
        </tr></thead>
        <tbody>{recent ? data.recent.map((sample, i) => <tr key={i}>
          <td title={new Date(sample.time).toLocaleString('zh-CN')}>{stamp(sample.time, true)}</td>
          <td>{sample.model}</td><td>{sample.session}</td>
          <TokenCells row={sample} />
          <td>{sample.firstToken === null ? '—' : number(Math.round(sample.firstToken)) + ' ms'}</td>
          <td>{sample.speed === null ? '—' : number(sample.speed) + ' t/s'}</td>
        </tr>) : data[tab].map((row, i) => {
          const cost = estimate.rows[i]
          return <tr key={i}>
            <td title={row.label}>{row.label}</td><td>{number(row.requests)}</td><TokenCells row={row} />
            {models && <td>{cost.currency && cost.amount !== null ? formatAmount(cost.amount, cost.currency) : '未定价'}</td>}
          </tr>
        })}</tbody>
      </table>
    </div>
    {recent && <small>最多显示最近 200 个请求</small>}
  </section>
}

export function Trend({ days }: { days: UsageRow[] }) {
  const maximum = days.reduce((max, day) => Math.max(max, totalTokens(day)), 1)
  return <section className="panel stack">
    <div className="flex spread"><h2>每日用量</h2><small>有请求的日期 · Token</small></div>
    <div className="daily-chart">
      {days.map(day => <div key={day.label} title={day.label + ' · ' + number(totalTokens(day))}>
        <small>{number(totalTokens(day))}</small>
        <span style={{ height: 96 * totalTokens(day) / maximum }} />
        <small>{day.label.slice(5)}</small>
      </div>)}
    </div>
  </section>
}
