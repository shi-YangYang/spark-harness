import { useMemo, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import type { UsageRow } from '../../../src/shared/studio.ts'
import { emptyModel } from '../../../src/plugins/vendor/token/shared/model.ts'
import {
  defaultsForModels, estimateCost, mergePricing, normalizePrice, parsePricing, serializePricing,
  type ModelPrice, type PricingTable,
} from '../../../src/plugins/vendor/token/shared/pricing.ts'
import { Button, Input, Modal, useFeedback } from '../ui.tsx'

const storage = 'spark-harness:model-rates'
function localPrices() {
  try { return parsePricing(localStorage.getItem(storage)) }
  catch { return {} }
}

export function usePrices(models: UsageRow[]) {
  const [overrides, setOverrides] = useState<PricingTable>(localPrices)
  const { message } = useFeedback()
  const data = useMemo(() => {
    const list = models.map(row => ({ ...emptyModel('spark', row.label), ...row }))
    const table = mergePricing(defaultsForModels(list, {}), overrides)
    const estimate = estimateCost(list, table)
    return { list, table, estimate }
  }, [models, overrides])

  function setPrice(key: string, price: ModelPrice | null) {
    const next = { ...overrides }
    if (price) next[key] = price
    else delete next[key]
    setOverrides(next)
    try {
      localStorage.setItem(storage, serializePricing(next))
      message(price ? '单价已保存' : '已恢复默认单价')
    } catch { message('无法保存到浏览器，单价仅在本页生效', true) }
  }
  return { ...data, overrides, setPrice }
}

const fields = [
  ['input', '未缓存输入'], ['output', '输出'], ['cacheRead', '缓存读取'], ['cacheWrite', '缓存写入'],
] as const

export function PriceEditor({ prices, close }: { prices: ReturnType<typeof usePrices>; close: () => void }) {
  const [key, setKey] = useState(prices.list[0].key)
  const { message } = useFeedback()
  const price = prices.table[key]
  return <Modal title="模型单价" onClose={close}>
    <form className="stack" key={key} onSubmit={event => {
      event.preventDefault()
      const value = normalizePrice(Object.fromEntries(new FormData(event.currentTarget)))
      if (!value) return message('请填写币种和四项非负单价', true)
      prices.setPrice(key, value)
      close()
    }}>
      <label className="field"><span className="label">模型</span>
        <select value={key} onChange={e => setKey(e.target.value)}>
          {prices.list.map(row => <option key={row.key} value={row.key}>{row.model}</option>)}
        </select>
      </label>
      <Input label="币种" name="currency" defaultValue={price?.currency ?? 'CNY'} required
        maxLength={8} autoComplete="off" />
      <div className="pair">{fields.map(([name, label]) => <Input key={name} label={label} name={name}
        defaultValue={price?.[name]} required min={0} step="any" type="number" placeholder="0" />)}</div>
      <small>每百万 Token 的单价，仅在此浏览器保存。估算金额不代表实际账单。</small>
      <div className="flex spread">
        <Button variant="ghost" size="sm" disabled={!prices.overrides[key]} onClick={() => {
          prices.setPrice(key, null)
          close()
        }}><RotateCcw />恢复默认</Button>
        <Button type="submit">保存单价</Button>
      </div>
    </form>
  </Modal>
}
