import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-settings'
import type { LlmRuntime } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-workspace'
import { UsageLedger } from '../plugins/usage.ts'
import { apply as modelHeaders, type ModelHeaderOptions } from '../sdk/model-headers.ts'
import { apply as localPluginCatalog } from '../sdk/plugin-catalog.ts'
import { openDatabase } from '../shared/database.ts'
import { normalizeModelEndpoint } from '../shared/model-endpoint.ts'
import { relayAuthority } from '../shared/relay-ca.ts'
import type { ModelKeySource } from '../shared/studio.ts'
import { createUpdates } from '../updates/client.ts'
import type { LaunchUpdates } from '../updates/launcher.ts'
import { systemBrowser } from './dingtalk-browser.ts'
import { installFriendContext } from './friend-context.ts'
import { friendConversations } from './friend-conversations.ts'
import { StudioHttp } from './http.ts'
import { createRuntimeInspector } from './inspection.ts'
import { localSpeech } from './local-speech.ts'
import { mobileFiles } from './mobile-files.ts'
import { mobilePrompts } from './mobile-prompts.ts'
import type { DesktopUsage } from './mobile-team.ts'
import { mobileWorkbench } from './mobile-workbench.ts'
import { createModelApi } from './model-api.ts'
import { peerResponder } from './responder.ts'
import { studioRoutes } from './routes.ts'
import { createSessionUsage, type UsageStore } from './session-usage.ts'
import { Social } from './social.ts'
import { launchStyle, personalStyleVariable, personalTemplate } from './unregulated.ts'
import { ownerTurns } from './wechat/access.ts'
import { createWechatLogin, type WechatRuntime } from './wechat/login.ts'
import { installWechatTools } from './wechat/tools.ts'

export const name = 'spark-harness'
export const inject = ['webServer', 'connection', 'systemPrompt', 'sessions', 'sessionPersistence', 'workspaceRegistry', 'sessionQuery',
  'llm', 'sessionController', 'agents', 'subagents', 'tools', 'workingDirectory', 'sandboxPolicy', 'fs', 'agentDefaultModel',
  'piAiProviders', 'credentials', 'agentPresets', 'userQuestions']

export type HostOptions = ModelHeaderOptions & {
  home: string
  relay: string
  developmentHandle?: string
  launchSource?: ModelKeySource
  updates?: LaunchUpdates
  desktop?: boolean
  wechat?: WechatRuntime
}

// Native model discovery bypasses the inference header hook and may resolve a stored key.
export function guardModelDiscovery(ctx: Context) {
  const llm = ctx.llm
  const previous = Object.getOwnPropertyDescriptor(llm, 'discoverModels')
  const original = llm.discoverModels
  const guarded: typeof original = async function (this: LlmRuntime, settingsNs, request, signal) {
    const draft = request.baseURL ? { ...request, baseURL: normalizeModelEndpoint(request.baseURL) } : request
    // A draft URL must not receive a managed provider's loopback token. Its Pi-AI inventory is local.
    const provider = draft.provider
    if (provider && (provider === 'spark-model' ||
        this.listConfigurableProviders().some(row => row.provider === provider && row.settingsNs === 'spark-harness'))) {
      signal?.throwIfAborted()
      const models = await this.listModels(provider)
      return models.map(({ id, name, inputModalities }) => ({ id, name, inputModalities }))
    }
    return original.call(this, settingsNs, draft, signal)
  }
  return ctx.effect(() => {
    Object.defineProperty(llm, 'discoverModels', { value: guarded, writable: true, configurable: true })
    return () => {
      if (Object.getOwnPropertyDescriptor(llm, 'discoverModels')?.value !== guarded) return
      if (previous) Object.defineProperty(llm, 'discoverModels', previous)
      else Reflect.deleteProperty(llm, 'discoverModels')
    }
  }, 'spark-harness: model discovery endpoint')
}

function brand(ctx: Context) {
  const displayName = 'Spark Harness'
  const assets = new URL(import.meta.url.endsWith('.ts') ? '../../web/public/' : '../../web/', import.meta.url)
  const icons = [
    { src: './spark.svg', sizes: 'any', type: 'image/svg+xml' },
    { src: './spark.png', sizes: '1254x1254', type: 'image/png' },
  ]
  ctx.effect(() => ctx.webServer.tapIndex(html => html
    .replace('<title>DeepSeek Harness</title>', `<title>${displayName}</title>`)
    .replace('name="apple-mobile-web-app-title" content="DSH"', `name="apple-mobile-web-app-title" content="${displayName}"`)
    .replaceAll(/\.\/favicon(?:-dark)?\.svg/g, './spark.svg')
    .replace('./apple-touch-icon.png', './spark.png')))
  for (const { src, type } of icons) {
    const data = readFileSync(new URL(src, assets))
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact', path: src.slice(1), auth: 'anonymous',
      resource: async () => new Response(data, { headers: { 'content-type': type } }),
    }))
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/manifest.webmanifest', auth: 'anonymous',
    resource: async () => Response.json({
      name: displayName, short_name: displayName, start_url: './', scope: './', display: 'standalone',
      icons,
    }, { headers: { 'content-type': 'application/manifest+json' } }),
  }))
}

export async function apply(ctx: Context, config: HostOptions) {
  const desktopHome = process.env.SPARK_DESKTOP_HOME
  delete process.env.SPARK_DESKTOP_HOME
  const authority = relayAuthority(config.relay, process.env.SPARK_RELAY_CA_FILE)
  delete process.env.SPARK_RELAY_CA_FILE
  const key = process.env.SPARK_ROUTE_TOKEN
  if (!key) throw new Error('缺少本机工作台模型路由')
  guardModelDiscovery(ctx)
  ctx.inject(['pluginManager'], localPluginCatalog)
  ctx.inject(['textToSpeech'], localSpeech)
  if (process.send) {
    const shutdown = () => process.kill(process.pid, 'SIGTERM')
    // The launcher may have exited before this plugin finished loading.
    if (!process.connected) { shutdown(); return }
    process.once('disconnect', shutdown)
    ctx.effect(() => () => { process.off('disconnect', shutdown) })
  }
  // web's OS Documents lookup ignores both cwd and HOME on macOS. Seed only an empty registry.
  await ctx.workspaceRegistry.initializeDefault(async () => process.cwd())
  brand(ctx)
  const db = openDatabase(join(config.home, 'studio.sqlite'))
  const http = new StudioHttp()
  let announced = false
  const { social, ledger } = (() => {
    try {
      const ledger = new UsageLedger(db)
      const social = new Social({
        db, relay: config.relay, authority, openBrowser: systemBrowser(desktopHome),
        notify: () => {
          http.notify()
          if (announced && config.desktop && social.status === 'expired' && process.connected) {
            process.send?.('spark:expired')
          }
        },
        respond: peerResponder(ctx, ledger, db, config.home),
      })
      return { social, ledger }
    } catch (error) {
      db.close()
      throw error
    }
  })()
  const owner = () => config.desktop && (social.status === 'expired' || social.status === 'signed-out')
    ? undefined : social.ownerSignal
  const wechat = createWechatLogin(config.wechat, () => {
    const signal = owner()
    if (signal) return { signal, relay: social.relay, handle: social.state().user?.handle }
  }, () => http.notify())
  const local = { owner, isPeer: (id: string) => ledger.isPeerSession(id) }
  if (wechat && config.wechat) {
    installWechatTools(ctx, { ...local, runtime: config.wechat, home: config.home, session: () => wechat.session() })
  } else ownerTurns(ctx, local, [])
  ctx.effect(() => async () => {
    http.close()
    try { await Promise.all([wechat?.close(), social.close()]) }
    finally { db.close() }
  })
  const friends = friendConversations(db, social, id => ledger.isPeerSession(id))
  ctx.provide('sparkFriends', installFriendContext(ctx, desktopHome, friends))
  // Keep source accounting attached to native sessions, including later owner turns and children.
  const observePeer = ledger.observe('', 'peer')
  ctx.on('session/created', session => {
    if (session.header.parentSession && ledger.isPeerSession(session.header.parentSession)) ledger.markPeerSession(session.id)
  }, { global: true })
  ctx.on('session/event', (session, event) => {
    if (ledger.isPeerSession(session.id)) observePeer({ method: 'session.event', params: { sessionId: session.id, event } })
  }, { global: true })
  ctx.on('session/disposed', session => observePeer.release(session.id), { global: true })
  // Complete personas suppress the ordinary section and reference the same variable themselves.
  ctx.systemPrompt.variable(personalStyleVariable, launchStyle(process.env.DSH_SPARK_PERSONA || ''))
  ctx.systemPrompt.section({
    name: 'spark-harness:persona',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 1,
    text: personalTemplate(),
  })
  // Runtime context also reaches complete presets. Keep it independent of account and tool availability.
  ctx.systemPrompt.context({
    name: 'spark-harness:task-flow',
    order: ctx.systemPrompt.getContextOrder('WEB_SURFACE') + 2,
    interpolate: false, required: true,
    text({ agent, session, modelSelection }) {
      if (!agent || agent.session !== session || !modelSelection || session.header.origin === 'subagent' ||
          session.header.delegationDepth) return ''
      return '结合当前请求和相关上文，在权限内明确就做，不重复确认。只要草稿或预览时不落盘、不发送。' +
        '起草或修改实用文稿时保留所给事实的精度，只给时刻不推定日期。' +
        '不编造事实，不擅自替用户承诺措施或结果；缺少非必要信息就省略或留空。' +
        '若对象、操作、范围、时间或地点不明且影响结果，先用一句话问清缺项并等待，不猜测后搜索或执行。' +
        '可在明确范围内做必要的只读定位；只需一个目标却有多个合理候选时先让用户选，不凭新旧、顺序或热度擅选。' +
        '从名称就能看出歧义时只列名称，同名才补必要区别，选定前不读取或转述正文。' +
        '已指定对象或明确要求比较、汇总则直接按范围处理。' +
        '不翻查无关目录、环境或历史来猜用户意图。没有提问工具时直接用文字问；后台任务只报告缺项。' +
        '补充后沿用未变条件，改口以最新要求为准，取消即停止。按实际结果交代完成与失败，受理不等于完成，' +
        '不重复已成功或结果不明的写入、提交等操作。'
    },
  })
  const sessionUsage = createSessionUsage(ctx.get('sessionPersistence') as UsageStore, ctx.sessions, id => ledger.isPeerSession(id))
  const currentModel = () => ctx.agentDefaultModel.currentSelection().model
  ctx.on('settings/document-updated', () => http.notify())
  const api = await createModelApi(ctx, db, {
    provider: 'spark-model', model: process.env.DSH_SPARK_MODEL!, go: Boolean(config.goGateway),
    source: config.launchSource ?? 'missing',
  }, key, () => http.notify(), {
    url: process.env.SPARK_ROUTE_URL!, id: process.env.SPARK_ROUTE_ID!,
  }, social)
  modelHeaders(ctx, { goGateway: config.goGateway, manualGoGateway: api.manualGoGateway, officialGateway: api.officialGateway })
  const peers = (since: number) => ledger.peerSamples(since)
  const report: DesktopUsage = ({ channel, days }) => channel === 'peer'
    ? ledger.report(days, channel)
    : sessionUsage(days, channel === 'owner' ? peers : undefined)
  const summary = (days: number) => sessionUsage(days, peers, 'summary')
  const files = mobileFiles(config.home)
  const prompts = mobilePrompts(ctx, files, () => social.mobileState, () => http.notify())
  social.installMobile(mobileWorkbench(ctx, {
    api, db, ledger, files, prompts, social, relay: social.relay, notify: () => http.notify(), developmentHandle: config.developmentHandle,
    usage: query => query.channel === 'owner' ? summary(query.days) : report(query),
  }))
  const inspect = createRuntimeInspector(db, social, api.configuredModel, authority)
  const updates = config.updates && createUpdates(config.home, config.relay, config.updates, () => http.notify(), undefined, authority)
  ctx.effect(() => () => updates?.close())
  const handler = http.handler(studioRoutes(social, friends.friendRecipient, currentModel, api, inspect, updates,
    { report, summary }, prompts, config.developmentHandle, wechat))
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: '/spark', auth: 'required', handler }))
  // Check once per host, independent of pages, team logins, and account refreshes.
  if (config.updates?.source) void updates?.check()
  // The native Web app publishes entries only after the loader settles. Collect after all contributors.
  ctx.on('webserver/entry-url', (_base, entries) => {
    queueMicrotask(() => {
      const entry = entries.find(item => item.open)
      if (entry && process.connected) {
        process.send?.({ sparkLogin: entry.url })
        announced = true
      }
    })
  })
}
