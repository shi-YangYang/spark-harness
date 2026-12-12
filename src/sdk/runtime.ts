import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { DeepSeekHarness as SparkHarness, type DeepSeekHarnessOptions } from '@deepseek-ai/dsh-sdk-client'
import type { ApprovalRequestParams, ApprovalRequestResult } from './protocol.ts'
import { formatPersona } from '../plugins/vendor/personal/format.ts'
import { normalizeModelEndpoint } from '../shared/model-endpoint.ts'
import type { Preferences } from '../shared/studio.ts'
import { modelGateway } from './gateway.ts'

export type Launch = {
  home: string
  preferences: Preferences
  key?: string
  peer?: boolean
  question?: DeepSeekHarnessOptions['onUserQuestion']
  approval?: (request: ApprovalRequestParams) => Promise<ApprovalRequestResult>
}

const provider = 'spark-model'

// sdk-minimal has no account, web providers or plugin manager. Never add personal tools to a peer.
const vendorCore = [
  'llm-deepseek', 'deepseek-auth', 'deepseek-llm-api-extensions',
  'session-log-deepseek', 'plugin-package-inventory-deepseek',
]
export const vendorRows = [
  ...vendorCore, 'llm-deepseek-account', 'deepseek-account', 'session-telemetry-otel',
  'web-search-deepseek', 'web-deepseek-api', 'plugin-recommendations', 'plugin-market',
]

export function modelRoute(settings: Preferences, url: string, peer: boolean) {
  const { model, maxTokens, contextWindow, vision, effort } = settings
  return {
    displayName: 'spark-harness', api: 'openai-completions', baseURL: url, apiKeyEnv: 'SPARK_ROUTE_TOKEN',
    retryPolicy: { mode: 'normal', maxRetries: 0 },
    compat: { supportsDeveloperRole: false, supportsStore: false, supportsUsageInStreaming: true,
      supportsReasoningEffort: Boolean(effort), maxTokensField: 'max_tokens' },
    models: [{
      id: model, contextWindow, maxTokens, input: vision && !peer ? ['text', 'image'] : ['text'],
      reasoningEfforts: effort ? { low: 'low', medium: 'medium', high: 'high' } : false,
    }],
  }
}

function profilePatch(settings: Preferences, url: string, peer: boolean) {
  const { model, personaEnabled, persona } = settings
  const adapter = { id: 'llm-pi-ai', config: { providers: { [provider]: modelRoute(settings, url, peer) } } }
  const disable = (ids: string[]) => ids.map(id => ({ id, disabled: true }))
  const common = [
    ...disable(peer ? vendorCore : vendorRows),
    { id: 'system-prompt', config: {
      includeHarnessIdentity: false, includeRuntimeContext: !peer,
      personaPrefix: peer
        ? '你是 spark-harness 好友助手。只用文字回答本条消息，不访问或声称访问任何本机资源。'
        : ['你是 spark-harness 个人助手。', personaEnabled ? formatPersona(persona) : ''].join('\n').trim(),
    } },
  ]
  if (peer) return [
    ...common,
    ...disable(['persistent-bash', 'persistent-pwsh', 'tool-fs', 'terminal-bash', 'terminal-pwsh',
      'working-directory-context', 'mcp-resources']),
    { id: 'sandbox-policy', config: { mode: 'read-only', workspaceRoot: settings.workspace } },
    { insert: [{ ...adapter, name: '@deepseek-ai/dsh-llm-pi-ai' }] },
  ]
  return [
    ...common, adapter,
    { id: 'agent-default-model', config: { provider, model } },
    { insert: [{ id: 'spark-plugin-catalog', name: fileURLToPath(new URL(
      import.meta.url.endsWith('.ts') ? './plugin-catalog.ts' : './plugin-catalog.js', import.meta.url,
    )) }] },
  ]
}

function childEnv(token: string, home: string, peer: boolean) {
  const env: NodeJS.ProcessEnv = { SPARK_ROUTE_TOKEN: token, DSH_PRIMARY_RUNTIME: '' }
  for (const key of ['PATH', 'SystemRoot', 'LANG', 'LC_ALL', 'TZ', 'SHELL', 'TMPDIR', 'TMP', 'TEMP']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  env.HOME = peer ? home : process.env.HOME
  env.USERPROFILE = peer ? home : process.env.USERPROFILE
  return env
}

/** Open an owned, version-matched SDK process. No existing desktop profile is ever imported. */
export async function openRuntime(launch: Launch) {
  const peer = launch.peer === true
  const settings = launch.preferences
  const baseUrl = normalizeModelEndpoint(settings.baseUrl)
  const temp = mkdtempSync(join(tmpdir(), 'spark-run-'))
  const home = peer ? join(temp, 'profile') : launch.home
  const workspace = peer ? join(temp, 'workspace') : settings.workspace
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
    if (peer) mkdirSync(workspace, { mode: 0o700 })
    gateway = await modelGateway(baseUrl, launch.key ?? '', peer)
    const config = profilePatch({ ...settings, workspace }, gateway.url, peer)
    writeFileSync(patch, JSON.stringify(config), { mode: 0o600 })
    const harness = new SparkHarness({
      dshHome: home, processCwd: workspace, cwd: workspace, profile: peer ? 'sdk-minimal' : 'sdk',
      patches: [patch], env: childEnv(gateway.token, home, peer), provider, model: settings.model,
      maxTokens: settings.maxTokens, initializeTimeoutMs: 60_000,
      ...(settings.effort && { reasoningEffort: settings.effort as DeepSeekHarnessOptions['reasoningEffort'] }),
      ...(peer ? { requestTimeoutMs: 110_000 } : { onUserQuestion: launch.question, approvalRequests: true }),
    })
    runtime = harness
    harness.client.start()
    harness.client.onRequest(async (method, params) => {
      if (method !== 'approval/request' || peer || !launch.approval) return { outcome: 'rejected' }
      return launch.approval(params as unknown as ApprovalRequestParams)
    })
    return { harness, close, [Symbol.asyncDispose]: close }
  } catch (error) {
    await close()
    throw error
  }
}
