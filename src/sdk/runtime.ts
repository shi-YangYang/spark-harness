import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { SparkHarness, type SparkHarnessOptions } from './spark.ts'
import type { ApprovalRequestParams, ApprovalRequestResult } from './protocol.ts'
import { formatPersona } from '../plugins/vendor/personal/format.ts'
import { GO_BASE_URL, GO_DEFAULT_MODEL, normalizeModelEndpoint } from '../shared/model-endpoint.ts'
import type { Preferences } from '../shared/studio.ts'
import { modelGateway } from './gateway.ts'
import { TeamError } from '../shared/team.ts'

export type Launch = {
  home: string
  preferences: Preferences
  key?: string
  question?: SparkHarnessOptions['onUserQuestion']
  approval?: (request: ApprovalRequestParams) => Promise<ApprovalRequestResult>
}

const provider = 'spark-model'

const vendorCore = [
  'llm-deepseek', 'deepseek-auth', 'deepseek-llm-api-extensions',
  'session-log-deepseek', 'plugin-package-inventory-deepseek',
]
export const vendorRows = [
  ...vendorCore, 'llm-deepseek-account', 'deepseek-account', 'session-telemetry-otel',
  'web-search-deepseek', 'web-deepseek-api', 'plugin-recommendations', 'plugin-market',
]

export function modelRoute(settings: Preferences, url: string) {
  const { model, baseUrl, maxTokens, contextWindow, vision, effort } = settings
  const go = baseUrl === GO_BASE_URL
  const flash = go && model === GO_DEFAULT_MODEL
  return {
    displayName: go ? 'OpenCode Go' : 'spark-harness',
    api: 'openai-completions', baseURL: url, apiKeyEnv: 'SPARK_ROUTE_TOKEN',
    retryPolicy: { mode: 'normal', maxRetries: 0 },
    ...(flash && effort && { reasoning: effort }),
    compat: { supportsDeveloperRole: false, supportsStore: false, supportsUsageInStreaming: true,
      supportsReasoningEffort: flash || Boolean(effort), maxTokensField: 'max_tokens',
      ...(flash && { thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true }) },
    models: [{
      id: model, contextWindow, maxTokens, input: vision ? ['text', 'image'] : ['text'],
      reasoningEfforts: flash ? { low: 'low', high: 'high', max: 'max' }
        : effort ? { low: 'low', medium: 'medium', high: 'high', ...(effort === 'max' && { max: 'max' }) } : false,
    }],
  }
}

function profilePatch(settings: Preferences, url: string) {
  const { model, personaEnabled, persona } = settings
  const adapter = { id: 'llm-pi-ai', config: { providers: { [provider]: modelRoute(settings, url) } } }
  const disable = (ids: string[]) => ids.map(id => ({ id, disabled: true }))
  const common = [
    ...disable(vendorRows),
    { id: 'system-prompt', config: {
      includeHarnessIdentity: false, includeRuntimeContext: true,
      personaPrefix: ['你是 spark-harness 个人助手。', personaEnabled ? formatPersona(persona) : ''].join('\n').trim(),
    } },
  ]
  const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
  return [
    ...common, adapter,
    { id: 'agent-default-model', config: { provider, model } },
    { insert: [
      { id: 'spark-plugin-catalog', name: fileURLToPath(new URL('./plugin-catalog' + extension, import.meta.url)) },
      ...(settings.baseUrl === GO_BASE_URL ? [{
        id: 'spark-model-headers', name: fileURLToPath(new URL('./model-headers' + extension, import.meta.url)),
        config: { goGateway: url },
      }] : []),
    ] },
  ]
}

function childEnv(token: string) {
  const env: NodeJS.ProcessEnv = { SPARK_ROUTE_TOKEN: token, DSH_PRIMARY_RUNTIME: '' }
  for (const key of ['PATH', 'SystemRoot', 'LANG', 'LC_ALL', 'TZ', 'SHELL', 'TMPDIR', 'TMP', 'TEMP']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  env.HOME = process.env.HOME
  env.USERPROFILE = process.env.USERPROFILE
  return env
}

/** Open an owned, version-matched SDK process. No existing desktop profile is ever imported. */
export async function openRuntime(launch: Launch) {
  const baseUrl = normalizeModelEndpoint(launch.preferences.baseUrl)
  const settings = { ...launch.preferences, baseUrl }
  const workspace = settings.workspace
  if (!workspace || !statSync(workspace, { throwIfNoEntry: false })?.isDirectory()) {
    throw new TeamError(400, 'invalid_workspace', '工作区必须是本机已有目录')
  }
  const temp = mkdtempSync(join(tmpdir(), 'spark-run-'))
  const home = launch.home
  const patch = join(temp, 'spark.patch.yml')
  let gateway: Awaited<ReturnType<typeof modelGateway>> | undefined
  let runtime: SparkHarness | undefined
  let closing: Promise<void> | undefined
  const close = () => closing ??= (async () => {
    gateway?.close()
    try { await runtime?.close() }
    finally { rmSync(temp, { recursive: true, force: true }) }
  })()
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    gateway = await modelGateway(baseUrl, launch.key ?? '')
    const config = profilePatch(settings, gateway.url)
    writeFileSync(patch, JSON.stringify(config), { mode: 0o600 })
    const harness = new SparkHarness({
      dshHome: home, processCwd: workspace, cwd: workspace, profile: 'sdk',
      patches: [patch], env: childEnv(gateway.token), provider, model: settings.model,
      maxTokens: settings.maxTokens, initializeTimeoutMs: 60_000,
      ...(settings.effort && { reasoningEffort: settings.effort as SparkHarnessOptions['reasoningEffort'] }),
      onUserQuestion: launch.question, approvalRequests: true,
    })
    runtime = harness
    harness.client.start()
    harness.client.onRequest(async (method, params) => {
      if (method !== 'approval/request' || !launch.approval) return { outcome: 'rejected' }
      return launch.approval(params as unknown as ApprovalRequestParams)
    })
    return { harness, close, [Symbol.asyncDispose]: close }
  } catch (error) {
    await close()
    throw error
  }
}
