import { z } from 'zod'
import { rateIndex } from '../plugins/usage-rates.ts'
import type { UsagePricing, UsageRate } from '../shared/studio.ts'

const decimal = z.union([
  z.number(), z.string().regex(/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i).transform(Number),
]).pipe(z.number())
const model = z.object({
  id: z.string().max(256).regex(/^~?[\w.-]+\/[\w.:-]+$/),
  pricing: z.object({
    prompt: decimal, completion: decimal, input_cache_read: decimal.optional(),
    input_cache_write: decimal.optional(), request: decimal.optional(),
  }),
})

function* quotes(data: unknown[]) {
  for (const raw of data) {
    const row = model.safeParse(raw)
    if (!row.success) continue
    const { id, pricing } = row.data
    const price: UsageRate = {
      input: pricing.prompt, output: pricing.completion, request: pricing.request ?? 0,
      cacheRead: pricing.input_cache_read ?? pricing.prompt,
      cacheWrite: pricing.input_cache_write ?? pricing.prompt,
    }
    // OpenRouter uses -1 for dynamic routing; no inference of a zero charge.
    yield { id, price: Object.values(price).some(value => value < 0) ? null : price }
  }
}

/** The only outbound request is an anonymous public catalog read. Neither
 * the request nor this module receives any part of a local usage report. */
async function publicRates() {
  const response = await fetch('https://openrouter.ai/api/v1/models', {
    method: 'GET', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000),
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    return {}
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 4 * 1024 * 1024) return {}
    chunks.push(chunk)
  }
  const catalog = z.object({ data: z.array(z.unknown()).max(5000) })
    .parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  return rateIndex(quotes(catalog.data))
}

/** One in-memory download per workbench, shared between windows and date ranges.
 * An empty table tells the UI to use the estimates already in the report. */
export function createUsagePricing() {
  let cached: UsagePricing | undefined
  let pending: Promise<UsagePricing> | undefined
  return async () => {
    if (cached && cached.expiresAt > Date.now()) return cached
    pending ??= publicRates().catch(() => ({})).then(rates => {
      const ttl = Object.keys(rates).length ? 24 * 60 * 60_000 : 5 * 60_000
      cached = { rates, expiresAt: Date.now() + ttl }
      pending = undefined
      return cached
    })
    return pending
  }
}
