import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEntryYaml, stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { modelRoute } from '../sdk/runtime.ts'
import type { Preferences } from '../shared/studio.ts'
import type { HostOptions } from './host.ts'

const require = createRequire(import.meta.url)
const disabled = [
  'llm-deepseek', 'llm-deepseek-account', 'deepseek-account', 'deepseek-auth', 'deepseek-chat-import',
  'ui-settings-account', 'ui-account-notifications', 'ui-brand-official', 'deepseek-llm-api-extensions',
  'web-search-deepseek', 'web-deepseek-api', 'session-log-deepseek', 'session-telemetry-otel',
  'message-feedback', 'ui-message-feedback', 'command-feedback', 'session-title-llm',
  'plugin-manager', 'tool-plugin-manager', 'ui-plugin-manager', 'entry-customization',
  'plugin-package-inventory-deepseek', 'ui-connector-account', 'mcp-account', 'harness-dev-context',
  'action-cards', 'client-ui-action-cards', 'plugin-recommendations', 'client-ui-plugin-recommendations',
  'creation-recommendations', 'client-ui-creation-recommendations',
]

type Preset = { id: string; config: { plugins: { id: string; config?: Record<string, unknown> }[] } }

/** Agent tools are scoped to presets, not the equivalent process-wide rows. Preserve the upstream tool graph. */
function preset(id: string) {
  const path = require.resolve('@deepseek-ai/dsh-web-app/presets/' + id + '.patch.yml')
  const [{ insert: [row] }] = parseEntryYaml(readFileSync(path, 'utf8')) as [{ insert: [Preset] }]
  row.config.plugins = row.config.plugins.filter(p => !['tool-plugin-manager', 'tool-plugin-market'].includes(p.id))
  for (const plugin of row.config.plugins) {
    if (plugin.id === 'skill-filesystem') plugin.config = { ...plugin.config, customSkillDirs: [] }
    if (plugin.id !== 'persona') continue
    if (id === 'chat') plugin.config = { ...plugin.config, prefix: '你是 spark-harness 个人助手。' }
    if (id === 'cordis') plugin.config = { ...plugin.config, prefix: 'You help the user customize spark-harness.' }
  }
  return { id: row.id, config: row.config }
}

/** Seed editable defaults only on first launch. An overlay would lock the native settings editor. */
export function seedProfile(native: string) {
  const dir = join(native, 'profiles', 'web')
  const path = join(dir, 'cordis.patch.yml')
  if (existsSync(path)) return
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const rows = [
    { id: 'agent-default-model', config: { provider: 'spark-model', model: parseEntryYaml('!!js process.env.DSH_SPARK_MODEL') } },
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
    ...['standard', 'chat', 'ptc', 'cordis'].map(preset),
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
      { id: 'spark-usage', name: require.resolve('@shi-yangyang/dsh-token-dashboard') },
    ] },
  ]
}
