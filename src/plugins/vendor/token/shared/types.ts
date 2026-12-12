/** The four disjoint buckets reported by providers and folded by token-meter. */
export interface TokenBuckets {
  /** Provider `inputTokens`: prompt tokens that were neither read from nor written to cache. */
  uncachedInputTokens: number
  /** Provider `cacheReadTokens`: prompt tokens served from the provider cache. */
  cacheReadTokens: number
  /** Provider `cacheWriteTokens`: prompt tokens written to the provider cache. */
  cacheWriteTokens: number
  /** Provider `outputTokens`: generated tokens, reasoning included as the provider reports it. */
  outputTokens: number
}

/** One model (provider + model identity) over some window. */
export interface ModelUsage extends TokenBuckets {
  /** Stable key derived from provider and model id; `unknown` when unidentifiable. */
  key: string
  provider: string
  model: string
  /** Number of billed attempts attributed to this model. */
  requests: number
}

/** One time bucket (a local calendar day or a local hour). */
export interface UsageBucket extends TokenBuckets {
  /** `YYYY-MM-DD` for days, `YYYY-MM-DDTHH` for hours. */
  bucket: string
  requests: number
  models: ModelUsage[]
}
