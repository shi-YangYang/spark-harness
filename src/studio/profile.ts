import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEntryYaml, stringifyEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { modelRoute, vendorRows } from '../sdk/runtime.ts'
import type { Preferences } from '../shared/studio.ts'
import type { HostOptions } from './host.ts'
import { personalBrand, personalTemplate } from './unregulated.ts'

const require = createRequire(import.meta.url)
const disabled = [
  ...vendorRows, 'deepseek-chat-import', 'ui-settings-account', 'ui-account-notifications',
  'ui-brand-official', 'harness-dev-context', 'client-ui-plugin-recommendations',
  'desktop-product-telemetry', 'product-analytics', 'ui-plugin-market',
  'speech-to-text-deepseek', 'text-to-speech-deepseek',
]

type Preset = { id: string; config: { plugins: { id: string; config?: Record<string, unknown> }[] } }

/** Agent tools are scoped to presets, not the equivalent process-wide rows. Preserve the upstream tool graph. */
function preset(id: string) {
  const path = require.resolve('@deepseek-ai/dsh-web-app/presets/' + id + '.patch.yml')
  const [{ insert: [row] }] = parseEntryYaml(readFileSync(path, 'utf8')) as [{ insert: [Preset] }]
  row.config.plugins = row.config.plugins.filter(p => p.id !== 'tool-plugin-market')
  for (const plugin of row.config.plugins) {
    if (plugin.id !== 'persona') continue
    if (id === 'chat') plugin.config = { ...plugin.config, prefix: personalBrand }
    if (id === 'cordis') plugin.config = { ...plugin.config, prefix: 'You help the user customize spark-harness.' }
    if (plugin.config?.complete === true && typeof plugin.config.prefix === 'string') {
      plugin.config.prefix = personalTemplate(plugin.config.prefix)
    }
  }
  return { id: row.id, config: row.config }
}

/** Only replace complete, byte-identical factory rows. Never reserialize user YAML or override it at launch. */
function upgradePresets(path: string, presets: Preset[]) {
  const source = readFileSync(path, 'utf8')
  const replacements = new Map<string, string>()
  for (const current of presets) {
    const old = structuredClone(current)
    if (current.id === 'preset-chat') {
      const persona = old.config.plugins.find(p => p.id === 'persona')!
      persona.config = { ...persona.config, prefix: personalBrand }
    } else if (old.config.plugins.some(p => p.id === 'tool-plugin-manager')) {
      old.config.plugins = old.config.plugins.filter(p => p.id !== 'tool-plugin-manager')
      const skills = old.config.plugins.find(p => p.id === 'skill-filesystem')
      if (skills) skills.config = { ...skills.config, customSkillDirs: [] }
    } else continue
    replacements.set(stringifyEntryYaml([old]), stringifyEntryYaml([current]))
  }
  let next = source.split(/^(?=- )/m).map(row => replacements.get(row) ?? row).join('')
  // Old workbenches inherited minimal. Check parsed IDs (including quoted/inline overrides)
  // before adding its editable row to an existing block list, without rewriting user YAML.
  const patches = parseEntryYaml(source) as PatchOptions[]
  if (!Array.isArray(patches)) return
  const has = (id: string) => patches.some(p => p.id === id || p.insert?.some(row => row.id === id))
  if (has('preset-chat') && !has('preset-minimal')) {
    const minimal = presets.find(row => row.id === 'preset-minimal')!
    next = next.replace(/^- /m, start => stringifyEntryYaml([minimal]) + start)
  }
  if (source === next) return
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, next, { flag: 'wx', mode: 0o600 })
    if (readFileSync(path, 'utf8') === source) renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

/** An overlay would lock the native settings editor. */
export function seedProfile(native: string) {
  const dir = join(native, 'profiles', 'web')
  const path = join(dir, 'cordis.patch.yml')
  const presets = ['standard', 'chat', 'ptc', 'minimal', 'cordis'].map(preset)
  if (existsSync(path)) return upgradePresets(path, presets)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const rows = [
    { id: 'agent-default-model', config: { provider: 'spark-model', model: parseEntryYaml('!!js process.env.DSH_SPARK_MODEL') } },
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
    ...presets,
  ]
  writeFileSync(path, stringifyEntryYaml(rows), { flag: 'wx', mode: 0o600 })
}

/** The temporary overlay contains no credential. The native provider dictionary stays independently editable. */
export function profile(home: string, relay: string, settings: Preferences, url: string) {
  const peer = { ...settings, baseUrl: url, workspace: '', persona: '', personaEnabled: false }
  const config: HostOptions = { home, relay, peer }
  const host = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './host.ts' : './host.js', import.meta.url))
  return [
    ...disabled.map(id => ({ id, disabled: true })),
    { id: 'system-prompt', config: { includeHarnessIdentity: false } },
    { insert: [
      { id: 'spark-model', name: require.resolve('@deepseek-ai/dsh-llm-pi-ai/provider'),
        config: { provider: 'spark-model', ...modelRoute(settings, url, false) } },
      { id: 'spark-harness', name: host, config },
    ] },
  ]
}
