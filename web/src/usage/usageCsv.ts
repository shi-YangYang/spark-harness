import type { UsageQuery, UsageRequest } from '../../../src/shared/studio.ts'
import { totalTokens } from '../../../src/plugins/vendor/token/shared/model.ts'

function field(value: string | number | null) {
  if (typeof value !== 'string') return value ?? ''
  // A CSV string can still be interpreted as a spreadsheet formula when quoted.
  const text = /^\s*[=+@＝＋＠－-]/u.test(value) ? "'" + value : value
  return '"' + text.replaceAll('"', '""') + '"'
}

export function usageCsv(requests: UsageRequest[]) {
  const header = '时间 (UTC),会话,模型,Token 合计,未缓存输入,缓存读取,缓存写入,输出,首字延迟 (ms),速度 (Token/s),预估费用 (USD)'
  const rows = requests.map(row => [
    new Date(row.time).toISOString(), row.session, row.model, totalTokens(row), row.uncachedInputTokens,
    row.cacheReadTokens, row.cacheWriteTokens, row.outputTokens, row.firstToken, row.speed, row.costUsd,
  ].map(field).join(','))
  return '\uFEFF' + [header, ...rows].join('\r\n')
}

export function exportUsage({ channel, days }: UsageQuery, requests: UsageRequest[]) {
  const url = URL.createObjectURL(new Blob([usageCsv(requests)], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.download = 'spark-usage-' + channel + '-' + (days ? days + 'd' : 'all') + '.csv'
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
