import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { ModelApi } from './model-api.ts'
import { label, reference } from './mobile-access.ts'

type Route = { provider: string; model: string }
export const modelId = (route: Route) => reference('model', route.provider, route.model)
const presetNames = new Map([
  ['standard', '标准模式'], ['chat', '聊天模式'], ['ptc', 'PTC 模式'],
  ['minimal', '极简模式'], ['cordis', '创造模式'],
])

function display(name: string, fallback: string) {
  return /(?:^[/~]|\\|:\/\/|^[a-z]:\/)/i.test(name) ? fallback : label(name, fallback)
}

// The default moves to the top, but its display name must not change with the selection.
function distinguishModels(rows: { name: string; id: string }[]) {
  const groups = Map.groupBy(rows, item => item.name)
  const used = new Set(groups.keys())
  for (const [name, group] of groups) {
    if (group.length < 2) continue
    let order = 1
    for (const item of group.sort((a, b) => a.id.localeCompare(b.id))) {
      do {
        const suffix = '（' + order++ + '）'
        item.name = name.slice(0, 160 - suffix.length).toWellFormed() + suffix
      } while (used.has(item.name))
      used.add(item.name)
    }
  }
}

/** Read the registered catalog, not discovery endpoints, API addresses,
 * credential records, descriptions or provider configuration. */
export async function mobileModels(ctx: Context, api: ModelApi) {
  const { launch, current } = await api.state()
  const providers = ctx.llm.listProviders().filter(p =>
    !(p.id === launch.provider && launch.go && launch.source === 'missing'))
  const catalogs = await Promise.all(providers.map(async ({ id: provider }) => {
    // One unavailable third-party provider must not hide the other routes.
    const models = await ctx.llm.listModels(provider).catch(() => [])
    return models.map(({ id: model, name, inputModalities }) => {
      const id = modelId({ provider, model })
      return { id, vision: inputModalities?.includes('image'), name: display(name, '模型'), route: { provider, model } }
    })
  }))
  const all = catalogs.flat()
  distinguishModels(all)
  const defaultModelId = all.find(item => item.id === modelId(current))?.id
  const rows = all.sort((a, b) => Number(b.id === defaultModelId) - Number(a.id === defaultModelId))
  const models = rows.map(({ id, name, vision }) => ({ id, ...(vision && { vision }), name }))
  return { models, defaultModelId, resolve: (id: string) => rows.find(item => item.id === id)?.route }
}

export async function mobilePresets(ctx: Context) {
  const rows = (await ctx.agentPresets.list()).filter(row => row.broken === undefined)
  return {
    presets: rows.map(({ id, name }) => ({
      id: reference('preset', id), name: display(name || presetNames.get(id) || id, '自定义模式'),
    })),
    resolve: (value?: string) => rows.find(({ id }) =>
      value === undefined ? id === ctx.agentPresets.defaultId : reference('preset', id) === value)?.id,
  }
}
