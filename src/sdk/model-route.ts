import type { PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { DEEPSEEK_BASE_URL, GO_BASE_URL, GO_DEFAULT_MODEL } from '../shared/model-endpoint.ts'
import type { Preferences } from '../shared/studio.ts'

type RouteSettings = Pick<Preferences, 'model' | 'baseUrl' | 'maxTokens' | 'contextWindow' | 'vision' | 'effort'>

/** The same wire compatibility and retry policy for SDK, launch and API settings. */
export function modelRoute(settings: RouteSettings, url: string) {
  const { model, baseUrl, maxTokens, contextWindow, vision, effort } = settings
  const go = baseUrl === GO_BASE_URL
  const official = baseUrl === DEEPSEEK_BASE_URL && ['deepseek-flash', 'deepseek-v4-pro'].includes(model)
  const deepseek = go && model === GO_DEFAULT_MODEL || official
  return {
    displayName: go ? 'OpenCode Go' : 'spark-harness',
    api: 'openai-completions', baseURL: url, apiKeyEnv: 'SPARK_ROUTE_TOKEN',
    retryPolicy: { mode: 'normal', maxRetries: 0 },
    ...(deepseek && effort && { reasoning: effort }),
    compat: { supportsDeveloperRole: false, supportsStore: false, supportsUsageInStreaming: true,
      supportsReasoningEffort: deepseek || Boolean(effort), maxTokensField: 'max_tokens',
      ...(deepseek && { thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true }) },
    models: [{
      id: model, contextWindow, maxTokens, input: vision ? ['text', 'image'] : ['text'],
      reasoningEfforts: deepseek ? { low: 'low', high: 'high', max: 'max' }
        : effort ? { low: 'low', medium: 'medium', high: 'high', ...(effort === 'max' && { max: 'max' }) } : false,
    }],
  } satisfies PiAiProviderProfile
}
