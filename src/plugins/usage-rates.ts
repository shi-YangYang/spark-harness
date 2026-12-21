import { BUILTIN_PRICES } from './vendor/token/shared/builtin-prices.ts'
import { GENERATED_PRICES } from './vendor/token/shared/builtin-prices.generated.ts'

/** Preserve the variant and date. A bare name shared by providers is not a quote. */
export function rateIndex<T>(rows: Iterable<{ id: string; price: T | null }>): Record<string, T | null> {
  const index: Record<string, T | null> = Object.create(null)
  for (const { id, price } of rows) {
    const name = id.toLowerCase()
    const bare = name.slice(name.indexOf('/') + 1)
    index[name] = Object.hasOwn(index, name) ? null : price
    if (bare !== name) index[bare] = Object.hasOwn(index, bare) ? null : price
  }
  return index
}

// The legacy alias resolver strips :free, :batch and date suffixes. Use
// distinct snapshot quotes, retaining the designated official DeepSeek aliases.
const snapshot = rateIndex(GENERATED_PRICES)
for (const { id, aliases, price } of BUILTIN_PRICES) {
  for (const alias of [id, ...aliases]) {
    snapshot[alias] = price
    snapshot['deepseek/' + alias] = price
  }
}

export function snapshotRate(model: string) {
  return snapshot[model.toLowerCase()] ?? undefined
}
