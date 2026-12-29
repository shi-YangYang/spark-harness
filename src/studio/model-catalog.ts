import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { PiAiProviderRegistration } from '@deepseek-ai/dsh-llm-pi-ai'
import { modelRoute } from '../sdk/model-route.ts'
import { DEEPSEEK_BASE_URL, GO_BASE_URL, GO_DEFAULT_MODEL, normalizeModelEndpoint, OFFICIAL_PROVIDER } from '../shared/model-endpoint.ts'
import type { ModelApiState, ModelEndpoint, ModelTarget } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'

export type Route = Omit<ModelEndpoint, 'configured' | 'kind'> & {
  kind: ModelTarget['kind']
  registration?: PiAiProviderRegistration
}
export type LaunchBinding = { id: string; url: string }
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
export const go = 'spark-api-go'
const deepseek = 'spark-api-deepseek'
const launchPrefix = 'spark-launch-'
export const isLaunchChoice = (provider: string) =>
  provider.startsWith(launchPrefix) && /^[a-f0-9]{64}$/.test(provider.slice(launchPrefix.length))

// Never repoint an old conversation at a new endpoint. Models on the same endpoint share one key.
function customRoute(baseUrl: string): Route {
  return { kind: 'custom', provider: 'spark-api-' + digest(baseUrl), baseUrl, models: [] }
}

export function profile(route: Route, url: string) {
  const { baseUrl, kind, models } = route
  const build = (model: string) => {
    const flash = kind !== 'custom' && baseUrl === GO_BASE_URL && model === GO_DEFAULT_MODEL
    const official = kind === 'deepseek' && ['deepseek-flash', 'deepseek-v4-pro'].includes(model)
    return modelRoute({
      model, baseUrl, maxTokens: flash ? 384000 : 8192,
      contextWindow: flash || official ? 1_000_000 : 131072,
      vision: flash || official && model === 'deepseek-flash', effort: '',
    }, url)
  }
  const displayName = kind === 'go' ? 'OpenCode Go · Spark' : kind === 'deepseek' ? 'DeepSeek 官方 API'
    : kind === 'launch' ? baseUrl === GO_BASE_URL ? 'OpenCode Go' : '启动配置'
      : '自定义 API · ' + new URL(baseUrl).host
  const profiles = models.map(build)
  return { ...profiles[0], displayName, models: profiles.map(p => p.models[0]) }
}

// Reuse Go's wire format and limits, not its local key, address or editable model inventory.
export function officialProfile(url: string) {
  const go = profile({ kind: 'go', provider: OFFICIAL_PROVIDER, baseUrl: GO_BASE_URL, models: [GO_DEFAULT_MODEL] }, url)
  return { ...go, displayName: 'spark订阅', models: [{ ...go.models[0], name: 'spark订阅 · ' + GO_DEFAULT_MODEL }] }
}

/** Public metadata only. A manual custom route can use the same URL as a built-in
 * subscription; their credentials and the models selected on each must stay separate. */
export function modelCatalog(db: DatabaseSync, launch: ModelApiState['launch'], binding?: LaunchBinding) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_model_api (
    base_url TEXT NOT NULL, model TEXT NOT NULL, PRIMARY KEY(base_url, model)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS local_subscription_model (
    provider TEXT NOT NULL, model TEXT NOT NULL, PRIMARY KEY(provider, model)
  ) STRICT`)
  const routes = new Map<string, Route>([
    [go, { kind: 'go', provider: go, baseUrl: GO_BASE_URL, models: [GO_DEFAULT_MODEL] }],
    [deepseek, { kind: 'deepseek', provider: deepseek, baseUrl: DEEPSEEK_BASE_URL,
      models: ['deepseek-flash', 'deepseek-v4-pro'] }],
  ])
  // The original spark-model follows startup, even across restarts. Additional
  // explicit choices share its gateway but are tied to this endpoint's identity.
  const startup = binding && launchPrefix + binding.id
  if (binding && startup && (!launch.go || launch.source !== 'missing')) {
    routes.set(startup, { kind: 'launch', provider: startup, baseUrl: launch.go ? GO_BASE_URL : binding.url, models: [] })
  }
  for (const row of db.prepare('SELECT provider, model FROM local_subscription_model ORDER BY rowid').all()) {
    const route = routes.get(row.provider as string)
    if (route && !route.models.includes(row.model as string)) route.models.push(row.model as string)
  }
  for (const row of db.prepare('SELECT base_url, model FROM local_model_api ORDER BY rowid').all()) {
    const candidate = customRoute(normalizeModelEndpoint(row.base_url as string))
    const route = routes.get(candidate.provider) ?? candidate
    route.models.push(row.model as string)
    routes.set(route.provider, route)
  }
  function resolve(target: ModelTarget) {
    if (target.kind === 'launch') {
      const route = startup && routes.get(startup)
      if (!route) throw new TeamError(400, 'api_key_missing', '请先配置启动模型')
      return route
    }
    if (target.kind !== 'custom') return routes.get(target.kind === 'go' ? go : deepseek)!
    const candidate = customRoute(normalizeModelEndpoint(target.baseUrl))
    return routes.get(candidate.provider) ?? candidate
  }
  function add(route: Route, model: string) {
    if (route.kind === 'custom') {
      db.prepare('INSERT INTO local_model_api (base_url, model) VALUES (?, ?)').run(route.baseUrl, model)
      return () => db.prepare('DELETE FROM local_model_api WHERE base_url = ? AND model = ?').run(route.baseUrl, model)
    }
    db.prepare('INSERT INTO local_subscription_model (provider, model) VALUES (?, ?)').run(route.provider, model)
    return () => db.prepare('DELETE FROM local_subscription_model WHERE provider = ? AND model = ?').run(route.provider, model)
  }
  return { routes, resolve, add }
}
