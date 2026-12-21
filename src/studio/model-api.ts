import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { credentialKey, credentialKeyId, credentialKeyScope } from '@deepseek-ai/dsh-credentials'
import { serveModelRoutes } from '../sdk/gateway.ts'
import { fetchModelIds, testCompletion } from '../sdk/model-probe.ts'
import type { ModelApiChange, ModelApiState, ModelCheck, ModelTarget, StudioApi } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'
import { restoreLaunchModel } from './launch-model.ts'
import { digest, go, isLaunchChoice, modelCatalog, profile, type LaunchBinding, type Route } from './model-catalog.ts'

type Launch = ModelApiState['launch']
const record = (provider: string) => credentialKey('spark-harness', provider)

export async function createModelApi(ctx: Context, db: DatabaseSync, launch: Launch, token: string,
  notify: () => void, binding?: LaunchBinding) {
  const { routes, resolve, add } = modelCatalog(db, launch, binding)
  const readKey = async (id: string) => {
    const value = await ctx.credentials.readRecord(record(id))
    return value?.kind === 'api-key' ? value.key : undefined
  }
  const gateway = await serveModelRoutes(token, async id => {
    const route = routes.get(id)
    if (!route?.registration || route.kind === 'launch') return
    return { baseUrl: route.baseUrl, key: await readKey(id) }
  })
  ctx.effect(() => () => gateway.close(), 'spark-harness: API provider gateway')
  const url = (id: string) => gateway.origin + '/' + id + '/v1'
  const conflicts = (route: Route) => !route.registration && ctx.llm.listProviders().some(p => p.id === route.provider)
  const publish = (route: Route) => {
    const next = profile(route, route.kind === 'launch' ? binding!.url : url(route.provider))
    if (route.registration) route.registration.replace(next)
    else route.registration = ctx.piAiProviders.register(route.provider, next)
  }
  function withdraw(route: Route) {
    route.registration?.()
    route.registration = undefined
  }
  for (const route of routes.values()) {
    if (conflicts(route)) continue
    if (route.kind === 'launch' ? route.models.length : await readKey(route.provider)) publish(route)
  }

  const current = () => {
    const { provider, model } = ctx.agentDefaultModel.currentSelection()
    return { provider, model }
  }
  let version = randomUUID()
  const revision = () => digest(version + JSON.stringify(current()))
  function check(expected: string) {
    if (expected !== revision()) throw new TeamError(409, 'api_changed', '模型设置已在其他窗口更改，请刷新后重试')
  }
  function state(): ModelApiState {
    const result: ModelApiState = { current: current(), launch, subscriptions: [], custom: [], revision: revision() }
    if (!configuredModel()) result.modelNeedsSetup = true
    for (const { provider, baseUrl, models, registration, kind } of routes.values()) {
      if (kind === 'launch') {
        if (registration) result.launch = { ...launch, additional: { provider, models } }
        continue
      }
      const rows = kind === 'custom' ? result.custom : result.subscriptions
      rows.push({ provider, baseUrl, models, kind, configured: Boolean(registration) })
    }
    return result
  }
  function configuredModel() {
    const { provider, model } = current()
    if (provider === launch.provider) return model !== launch.model || launch.go && launch.source === 'missing' ? '' : model
    const route = routes.get(provider)
    if (!route && isLaunchChoice(provider)) return ''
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
  // Bind newly listed or successfully tested subscription IDs to the active
  // configuration and draft key. No credential or service response is persisted.
  const verified = new Map<string, { stamp: string; ids: Set<string> }>()
  const stamp = (target: ModelTarget) => digest(revision() + (target.kind === 'launch' ? '' : target.key ?? ''))
  async function checkModel(input: ModelCheck, signal?: AbortSignal): Promise<StudioApi['checkModel'][1]> {
    const { target, ifMatch } = input
    const { route, key } = await run(async () => {
      check(ifMatch)
      const route = resolve(target)
      if (conflicts(route)) throw new TeamError(409, 'api_conflict', '请检查模型提供商是否重名')
      const key = target.kind === 'launch' ? token : target.key || route.registration && await readKey(route.provider)
      if (!key) throw missingKey()
      return { route, key }
    })
    // Do not serialize network I/O with native configuration writes.
    signal?.throwIfAborted()
    check(ifMatch)
    const endpoint = { baseUrl: route.kind === 'launch' ? binding!.url : route.baseUrl, key }
    const models = input.action === 'list' ? await fetchModelIds(endpoint, signal) : undefined
    if (input.action === 'test') await testCompletion(endpoint, input.model, signal)
    await pending
    signal?.throwIfAborted()
    check(ifMatch)
    if (route.kind !== 'custom') {
      const proof = stamp(target)
      const previous = verified.get(route.provider)
      const ids = new Set(models ?? (previous?.stamp === proof ? previous.ids : []))
      if (input.action === 'test') ids.add(input.model)
      verified.set(route.provider, { stamp: proof, ids })
    }
    return models ? { models } : { ok: true }
  }

  async function save(change: ModelApiChange) {
    check(change.ifMatch)
    const model = change.model ?? launch.model
    if (change.kind === 'launch' && model === launch.model) {
      if (launch.go && launch.source === 'missing') throw missingKey()
      await select(launch.provider, launch.model)
      return state()
    }
    const route = resolve(change)
    const { provider } = route
    const key = change.kind === 'launch' ? undefined : change.key
    if (conflicts(route)) throw new TeamError(409, 'api_conflict', '提供商名称与已有模型设置冲突，请在「设置 → 模型」中检查提供商')
    const added = !route.models.includes(model)
    if (added && route.kind !== 'custom') {
      const proof = verified.get(provider)
      if (proof?.stamp !== stamp(change) || !proof.ids.has(model)) {
        throw new TeamError(400, 'unknown_model', '请先获取模型或测试这个模型的连通性')
      }
    }
    if (route.kind !== 'launch' && !key && !route.registration) throw missingKey()

    // Keep the old route authoritative until registration, address and key agree. No SQLite
    // transaction spans native storage I/O. A failed registration leaves the old one intact.
    const next = added ? { ...route, models: [...route.models, model] } : { ...route }
    const publishing = added || !route.registration
    let rollback: (() => void) | undefined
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
      if (added) rollback = add(route, model)
      if (key) {
        await ctx.credentials.modifyRecord(record(provider), async existing => {
          if (existing && existing.kind !== 'api-key') throw new TeamError(409, 'api_conflict', '已有凭据类型冲突')
          return { kind: 'api-key', key }
        })
      }
    } catch (error) {
      rollback?.()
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
      await select(provider, model)
    } catch {
      throw new TeamError(409, 'api_selection_failed', 'API 已保存，但默认模型未切换。请刷新后重新选择')
    }
    return state()
  }
  async function clear({ ifMatch, provider }: StudioApi['clearModelKey'][0]) {
    check(ifMatch)
    const route = routes.get(provider)
    if (!route?.registration || route.kind === 'launch') throw new TeamError(400, 'api_key_missing', '只能移除在 Spark 中手动保存的密钥')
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
      if (!route || route.kind === 'launch') return
      if (!await readKey(route.provider)) withdraw(route)
      else if (!route.registration && !conflicts(route)) publish(route)
      // Clearing or restoring a key alone does not change the native default selection.
      if (current().provider === route.provider) notify()
    })
  })
  return {
    manualGoGateway: url(go), configuredModel, checkModel,
    state: () => pending.then(state),
    save: (change: ModelApiChange) => run(() => save(change)),
    clear: (input: StudioApi['clearModelKey'][0]) => run(() => clear(input)),
  }
}

function missingKey() {
  return new TeamError(400, 'api_key_missing', '请填写此 API 的独立密钥')
}

export type ModelApi = Awaited<ReturnType<typeof createModelApi>>
