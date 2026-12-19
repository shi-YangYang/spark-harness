import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { credentialKey, credentialKeyId, credentialKeyScope } from '@deepseek-ai/dsh-credentials'
import type { PiAiProviderRegistration } from '@deepseek-ai/dsh-llm-pi-ai'
import { serveModelRoutes } from '../sdk/gateway.ts'
import { modelRoute } from '../sdk/model-route.ts'
import { DEEPSEEK_BASE_URL, GO_BASE_URL, GO_DEFAULT_MODEL, normalizeModelEndpoint } from '../shared/model-endpoint.ts'
import type { ModelApiChange, ModelApiState, ModelEndpoint, StudioApi } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'
import { restoreLaunchModel } from './launch-model.ts'

type Route = Omit<ModelEndpoint, 'configured'> & { registration?: PiAiProviderRegistration }
type Launch = ModelApiState['launch']
const go = 'spark-api-go'
const deepseek = 'spark-api-deepseek'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const record = (provider: string) => credentialKey('spark-harness', provider)

// Never repoint an old conversation or reference at a new endpoint. Models on the same endpoint share one key.
function customRoute(baseUrl: string): Route {
  return { kind: 'custom', provider: 'spark-api-' + hash(baseUrl), baseUrl, models: [] }
}

function profile(route: Route, url: string) {
  const { baseUrl, kind, models } = route
  const build = (model: string) => modelRoute({
    model, baseUrl, maxTokens: kind === 'go' ? 384000 : 8192,
    contextWindow: kind === 'custom' ? 131072 : 1_000_000,
    vision: kind === 'go' || kind === 'deepseek' && model === 'deepseek-flash', effort: '',
  }, url)
  const displayName = kind === 'go' ? 'OpenCode Go · Spark' : kind === 'deepseek' ? 'DeepSeek 官方 API'
    : '自定义 API · ' + new URL(baseUrl).host
  const profiles = models.map(build)
  return { ...profiles[0], displayName, models: profiles.map(p => p.models[0]) }
}

/** Only public endpoint metadata lives in SQLite. Credentials are native records with no ambient fallbacks. */
export async function createModelApi(ctx: Context, db: DatabaseSync, launch: Launch, token: string,
  notify: () => void) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_model_api (
    base_url TEXT NOT NULL, model TEXT NOT NULL, PRIMARY KEY(base_url, model)
  ) STRICT`)
  const routes = new Map<string, Route>([
    [go, { kind: 'go', provider: go, baseUrl: GO_BASE_URL, models: [GO_DEFAULT_MODEL] }],
    [deepseek, { kind: 'deepseek', provider: deepseek, baseUrl: DEEPSEEK_BASE_URL,
      models: ['deepseek-flash', 'deepseek-v4-pro'] }],
  ])
  for (const row of db.prepare('SELECT base_url, model FROM local_model_api ORDER BY rowid').all()) {
    const candidate = customRoute(normalizeModelEndpoint(row.base_url as string))
    const route = routes.get(candidate.provider) ?? candidate
    route.models.push(row.model as string)
    routes.set(route.provider, route)
  }

  const readKey = async (id: string) => {
    const value = await ctx.credentials.readRecord(record(id))
    return value?.kind === 'api-key' ? value.key : undefined
  }
  const gateway = await serveModelRoutes(token, async id => {
    const route = routes.get(id)
    if (!route?.registration) return
    return { baseUrl: route.baseUrl, key: await readKey(id) }
  })
  ctx.effect(() => () => gateway.close(), 'spark-harness: API provider gateway')
  const url = (id: string) => gateway.origin + '/' + id + '/v1'
  const conflicts = (route: Route) => !route.registration && ctx.llm.listProviders().some(p => p.id === route.provider)
  const publish = (route: Route) => {
    const next = profile(route, url(route.provider))
    if (route.registration) route.registration.replace(next)
    else route.registration = ctx.piAiProviders.register(route.provider, next)
  }
  function withdraw(route: Route) {
    route.registration?.()
    route.registration = undefined
  }
  for (const route of routes.values()) {
    if (!conflicts(route) && await readKey(route.provider)) publish(route)
  }

  const current = () => {
    const { provider, model } = ctx.agentDefaultModel.currentSelection()
    return { provider, model }
  }
  let version = randomUUID()
  const revision = () => hash(version + JSON.stringify(current()))
  function check(expected: string) {
    if (expected !== revision()) throw new TeamError(409, 'api_changed', '模型设置已在其他窗口更改，请刷新后重试')
  }
  function state(): ModelApiState {
    const result: ModelApiState = { current: current(), launch, subscriptions: [], custom: [], revision: revision() }
    for (const { provider, baseUrl, models, registration, kind } of routes.values()) {
      const rows = kind === 'custom' ? result.custom : result.subscriptions
      rows.push({ provider, baseUrl, models, kind, configured: Boolean(registration) })
    }
    return result
  }
  function configuredModel() {
    const { provider, model } = current()
    if (provider === launch.provider) return model !== launch.model || launch.go && launch.source === 'missing' ? '' : model
    const route = routes.get(provider)
    return !route || conflicts(route) || route.registration && route.models.includes(model) ? model : ''
  }
  async function select(provider: string, model: string) {
    if (provider === launch.provider) await restoreLaunchModel(ctx)
    else {
      if (current().provider === provider && current().model === model) return
      await ctx.agentDefaultModel.saveSelection({ provider, model })
    }
    const active = current()
    if (active.provider !== provider || active.model !== model) {
      throw new TeamError(409, 'api_selection_failed', '默认模型未切换，请刷新后检查模型设置')
    }
  }
  async function save(change: ModelApiChange) {
    check(change.ifMatch)
    if (change.kind === 'launch') {
      if (launch.go && launch.source === 'missing') throw missingKey()
      await select(launch.provider, launch.model)
      return state()
    }
    const custom = change.kind === 'custom' ? customRoute(normalizeModelEndpoint(change.baseUrl)) : undefined
    const provider = custom?.provider ?? (change.kind === 'go' ? go : deepseek)
    const route = routes.get(provider) ?? custom!
    if (conflicts(route)) throw new TeamError(409, 'api_conflict', '提供商名称与已有模型设置冲突，请在「设置 → 模型」中检查提供商')
    const added = !route.models.includes(change.model)
    if (added && !custom) throw new TeamError(400, 'unknown_model', '请选择订阅提供的模型')
    if (!change.key && !route.registration) throw missingKey()

    // Keep the old route authoritative until registration, address and key agree. No SQLite
    // transaction spans native storage I/O. A failed registration leaves the old one intact.
    const next = added ? { ...route, models: [...route.models, change.model] } : { ...route }
    const publishing = added || !route.registration
    let inserted = false
    let published = false
    try {
      if (publishing) {
        publish(next)
        published = true
        const active = ctx.llm.listConfigurableProviders().find(item => item.provider === provider)
        if (!active || active.error || active.settingsNs !== 'spark-harness') {
          throw new TeamError(409, 'api_registration_failed', '模型注册未生效，请检查模型 ID 和已有提供商')
        }
      }
      if (added) {
        db.prepare('INSERT INTO local_model_api (base_url, model) VALUES (?, ?)').run(route.baseUrl, change.model)
        inserted = true
      }
      const key = change.key
      if (key) {
        await ctx.credentials.modifyRecord(record(provider), async existing => {
          if (existing && existing.kind !== 'api-key') throw new TeamError(409, 'api_conflict', '已有凭据类型冲突')
          return { kind: 'api-key', key }
        })
      }
    } catch (error) {
      if (inserted) db.prepare('DELETE FROM local_model_api WHERE base_url = ? AND model = ?').run(route.baseUrl, change.model)
      if (published) {
        if (route.registration) publish(route)
        else withdraw(next)
      }
      if (error instanceof TeamError) throw error
      if (publishing && !published) throw new TeamError(409, 'api_registration_failed', '模型注册失败，请检查模型 ID')
      throw new TeamError(500, 'api_write_failed', 'API 未能保存，请检查本机数据目录的写入权限')
    }
    routes.set(provider, next)
    version = randomUUID()
    try {
      await select(provider, change.model)
    } catch {
      throw new TeamError(409, 'api_selection_failed', 'API 已保存，但默认模型未切换。请刷新后重新选择')
    }
    return state()
  }
  async function clear({ ifMatch, provider }: StudioApi['clearModelKey'][0]) {
    check(ifMatch)
    const route = routes.get(provider)
    if (!route?.registration) throw new TeamError(400, 'api_key_missing', '只能移除在 Spark 中手动保存的密钥')
    await ctx.credentials.deleteRecord(record(provider))
    withdraw(route)
    version = randomUUID()
    return state()
  }
  // Join in-flight edits before returning any owner snapshot. Only the native selection is authoritative.
  let pending = Promise.resolve()
  function run<T>(task: () => Promise<T>) {
    const next = pending.then(task)
    pending = next.then(() => {}, () => {})
    return next
  }
  ctx.on('credentials/record-updated', key => {
    if (credentialKeyScope(key) !== 'spark-harness') return
    version = randomUUID()
    // The local credentials service also notices edits made outside this window.
    return run(async () => {
      const route = routes.get(credentialKeyId(key))
      if (!route) return
      if (!await readKey(route.provider)) withdraw(route)
      else if (!route.registration && !conflicts(route)) publish(route)
      // Clearing or restoring a key alone does not change the native default selection.
      if (current().provider === route.provider) notify()
    })
  })
  return {
    manualGoGateway: url(go), configuredModel,
    state: () => pending.then(state),
    save: (change: ModelApiChange) => run(() => save(change)),
    clear: (input: StudioApi['clearModelKey'][0]) => run(() => clear(input)),
  }
}

function missingKey() {
  return new TeamError(400, 'api_key_missing', '请填写此 API 的独立密钥')
}

export type ModelApi = Awaited<ReturnType<typeof createModelApi>>
