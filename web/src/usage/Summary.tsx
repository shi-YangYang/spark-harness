import { Button, IconQuestionOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { UsagePricing, UsageReport } from '../../../src/shared/studio.ts'
import { cacheHitRate, inputTokens } from '../../../src/plugins/vendor/token/shared/model.ts'
import { estimate, formatCost } from './estimate.ts'

const exact = new Intl.NumberFormat('zh-CN').format

function Label({ name, detail }: { name: string; detail: string }) {
  return <dt>{name}<Tooltip label={detail} side="top" portal openOnClick>
    <Button aria-label={name + '说明'}><IconQuestionOutlineRegular size={15} aria-hidden="true" /></Button>
  </Tooltip></dt>
}

type Props = Pick<UsageReport, 'totals' | 'models'> & {
  total: number
  pricing?: UsagePricing
  updating: boolean
}

export function Summary({ totals, models, total, pricing, updating }: Props) {
  const { usd, source, unpriced } = estimate(models, pricing?.rates ?? {})
  const hitRate = inputTokens(totals) ? (cacheHitRate(totals) * 100).toFixed(1) + '%' : '—'
  return <section className="spark-usage-summary" aria-label="用量汇总">
    <div className="spark-usage-cost">
      <h2>预估总成本</h2>
      <strong>{formatCost(usd)}</strong>
      {updating ? <span>正在更新价格…</span> : <>
        {source && <span>{source}</span>}
        {usd === null ? <span>暂无价格</span>
          : unpriced > 0 && <span>部分估算 · {exact(unpriced)} 次请求未定价</span>}
      </>}
    </div>
    <dl>
      <div><dt>总请求数</dt><dd>{exact(totals.requests)}</dd></div>
      <div>
        <Label name="实际消耗 Token" detail="仅统计本机记录的会话用量，含缓存读写，不含自动生成标题等额外请求。总量与顶部一致。" />
        <dd>{exact(total)}</dd>
      </div>
      <div>
        <Label name="缓存命中率" detail="缓存读取量占全部输入 Token 的比例" />
        <dd>{hitRate}</dd>
      </div>
    </dl>
  </section>
}
