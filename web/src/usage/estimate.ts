import type { UsagePricing, UsageRow } from '../../../src/shared/studio.ts'

/** The report already prices the bundled USD/million snapshot. Online rates
 * are USD/token plus a separate per-call fee, never both sets of rates. */
export function estimate(models: UsageRow[], rates: UsagePricing['rates']) {
  let online = false
  let bundled = false
  let unpriced = 0
  let usd = 0
  for (const row of models) {
    const id = row.label.toLowerCase()
    const rate = Object.hasOwn(rates, id) ? rates[id] : undefined
    // A null entry is explicitly dynamic or ambiguous, not an offline miss.
    const cost = rate === undefined ? row.costUsd : rate === null ? null
      : row.uncachedInputTokens * rate.input + row.outputTokens * rate.output
        + row.cacheReadTokens * rate.cacheRead + row.cacheWriteTokens * rate.cacheWrite
        + row.requests * rate.request
    if (cost === null || !Number.isFinite(usd + cost)) {
      unpriced += row.requests
      continue
    }
    if (rate) online = true
    else bundled = true
    usd += cost
  }
  const source = [online && 'OpenRouter', bundled && '内置价格'].filter(Boolean).join(' + ')
  return { usd: source || !models.length ? usd : null, source, unpriced }
}

const money = (maximumFractionDigits: number) => new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits,
}).format
const cents = money(2)
const small = money(6)

export function formatCost(usd: number | null) {
  if (usd === null) return '—'
  if (usd === 0 || usd >= 0.01) return cents(usd)
  return usd < 0.000001 ? '<$0.000001' : small(usd)
}
