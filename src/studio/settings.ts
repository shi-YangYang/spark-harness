import { mkdirSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { requireWorkspace } from '../program-paths.ts'
import { GO_BASE_URL, GO_DEFAULT_MODEL, normalizeModelEndpoint } from '../shared/model-endpoint.ts'
import type { ModelKeySource, Preferences } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'
import { desktopGo } from './desktop-go.ts'

type StudioModel = Pick<Preferences, 'model' | 'baseUrl' | 'maxTokens' | 'contextWindow' | 'vision' | 'effort'>
  & { key: string; source: ModelKeySource }

/** Parent-only. A legacy key without its explicit endpoint must never start travelling to Go. */
export function studioModel(env: NodeJS.ProcessEnv): StudioModel {
  const baseUrl = normalizeModelEndpoint(env.SPARK_BASE_URL ?? GO_BASE_URL)
  const go = baseUrl === GO_BASE_URL
  if (!go && !env.SPARK_MODEL) {
    throw new TeamError(400, 'invalid_settings', '自定义 API 请同时设置 SPARK_MODEL')
  }
  const desktop = go ? desktopGo(env.HOME || env.USERPROFILE) : undefined
  const model = (env.SPARK_MODEL || desktop?.model || GO_DEFAULT_MODEL).trim()
  if (!model || model.length > 256 || /\p{Cc}/u.test(model)) {
    throw new TeamError(400, 'invalid_settings', '请检查 SPARK_MODEL 的内容或长度')
  }
  const explicit = (env.SPARK_BASE_URL && env.SPARK_API_KEY) || (go && env.OPENCODE_GO_API_KEY)
  const value = (explicit || desktop?.readKey() || '').trim()
  const key = /^[!-~]+$/.test(value) ? value : ''
  if (!go && value && !key) throw new TeamError(400, 'invalid_settings', '请检查 SPARK_API_KEY 的格式')
  const flash = go && model === GO_DEFAULT_MODEL
  const selected = desktop?.model === model ? desktop : undefined
  const limits = selected?.limits
  return {
    baseUrl, model, key, source: !key ? 'missing' : explicit ? 'environment' : 'dsh',
    contextWindow: limits?.contextWindow ?? (flash ? 1_000_000 : 131072),
    maxTokens: limits?.maxTokens ?? (flash ? 384000 : 8192),
    vision: limits?.input.includes('image') ?? flash,
    effort: flash && selected?.reasoningEffort || '',
  }
}

/** Initial settings seed one native Harness; later native settings apply to all new conversations. */
export function studioSettings(home: string, env: NodeJS.ProcessEnv, route = studioModel(env)): Preferences {
  const { baseUrl, model, maxTokens, contextWindow, effort, vision } = route
  const persona = env.SPARK_PERSONA || ''
  if (persona.length > 32768) {
    throw new TeamError(400, 'invalid_settings', '请检查 SPARK_PERSONA 的长度')
  }
  const workspace = env.SPARK_WORKSPACE || join(home, 'workspace')
  requireWorkspace(workspace)
  if (!env.SPARK_WORKSPACE) mkdirSync(workspace, { recursive: true, mode: 0o700 })
  if (!isAbsolute(workspace) || !statSync(workspace, { throwIfNoEntry: false })?.isDirectory()) {
    throw new TeamError(400, 'invalid_workspace', '工作区必须是本机已有目录的绝对路径')
  }
  return {
    baseUrl, model, workspace, persona, personaEnabled: Boolean(persona),
    maxTokens, contextWindow, effort, vision,
  }
}
