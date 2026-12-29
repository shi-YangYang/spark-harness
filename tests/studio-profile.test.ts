import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { parseEntryYaml, stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import type { PluginManager } from '@deepseek-ai/dsh-plugin-manager'
import { apply as localPluginCatalog } from '../src/sdk/plugin-catalog.ts'
import { profile, seedProfile } from '../src/studio/profile.ts'
import { studioSettings } from '../src/studio/settings.ts'

type Preset = { id: string; config: { plugins: { id: string; config?: Record<string, unknown> }[] } }

function directory(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'spark-profile-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}

test('studio rejects insecure model URLs and invalid workspace paths before launch', t => {
  const home = directory(t)
  for (const url of ['http://remote.example/v1', 'https://user:pass@model.example/v1', 'https://model.example/?key=foo']) {
    assert.throws(() => studioSettings(home, { SPARK_BASE_URL: url }), { code: 'invalid_model_url' })
  }
  assert.throws(() => studioSettings(home, { SPARK_WORKSPACE: join(home, 'missing') }), { code: 'invalid_workspace' })
  assert.throws(() => studioSettings(home, { SPARK_WORKSPACE: '.' }), { code: 'invalid_workspace' })
  assert.equal(existsSync(join(home, 'workspace')), false)
})

test('switching to Go migrates only the exact saved local factory selection', t => {
  const native = directory(t)
  const file = join(native, 'profiles/web/cordis.patch.yml')
  seedProfile(native, undefined, false, 'launch')
  const original = readFileSync(file, 'utf8')
  const saved = original.replace('!!js process.env.DSH_SPARK_MODEL', 'qwen3:8b')
  assert.notEqual(saved, original)
  writeFileSync(file, saved)
  seedProfile(native)
  assert.equal(readFileSync(file, 'utf8'), saved)
  seedProfile(native, undefined, true)
  assert.equal(readFileSync(file, 'utf8'), original)
  const custom = saved.replace('provider: spark-model', 'provider: my-custom-route')
  writeFileSync(file, custom)
  seedProfile(native, undefined, true)
  assert.equal(readFileSync(file, 'utf8'), custom)
})

test('studio migrates only the previous Easy-Search binding, preserving opt-out and custom YAML', t => {
  const native = directory(t)
  const path = join(native, 'profiles/web/cordis.patch.yml')
  seedProfile(native)
  const seed = readFileSync(path, 'utf8')
  assert.doesNotMatch(seed, /easy-search/)
  const saved = (name: string) => seed + `- id: web
  name: "@deepseek-ai/dsh-web"
  config: { searchProvider: easy-search, fetchProvider: http }
- id: easy-search
  name: "${name}" # preserve comments
  config:
    provider: searxng
    searxngInstances: ['http://127.0.0.1:19587']
    webIntegration: false
- {id: easy-search, name: '${name}', disabled: true}
- {id: other, name: '@spark-harness/easy-search'}
- {id: easy-search, name: '@custom/easy-search'}
- id: custom
  config: { note: "@spark-harness/easy-search" }
`
  writeFileSync(path, saved('@spark-harness/easy-search'))
  seedProfile(native)
  const expected = saved('@shi-yangyang/dsh-easy-search')
  assert.equal(readFileSync(path, 'utf8'), expected)
  seedProfile(native)
  assert.equal(readFileSync(path, 'utf8'), expected)
})

test('computer use is an editable platform default and preserves explicit preferences across upgrades', t => {
  const supported = process.platform === 'darwin' || process.platform === 'win32'
  const native = directory(t)
  const file = join(native, 'profiles/web/cordis.patch.yml')
  const config = () => (parseEntryYaml(readFileSync(file, 'utf8')) as { id: string; config: unknown }[])
    .filter(row => row.id === 'ui-cua').map(row => row.config)
  seedProfile(native)
  assert.deepEqual(config(), supported ? [{ enabled: true }] : [])
  const settings = studioSettings(native, { SPARK_MODEL: 'test', SPARK_BASE_URL: 'https://models.example/v1' })
  assert.ok(!profile(native, 'http://127.0.0.1:6667', settings, 'http://127.0.0.1:23456/v1')
    .some(row => row.id === 'ui-cua'))
  for (const source of [
    '# no setting yet\n- id: ui-settings-general\n',
    '[]\n',
    '- id: ui-cua\n  config:\n    blockPreview: true # keep my choice\n',
    '- {id: ui-cua, config: {blockPreview: true}} # keep my choice\n',
  ]) {
    writeFileSync(file, source)
    seedProfile(native)
    const first = readFileSync(file, 'utf8')
    if (!supported) assert.equal(first, source)
    else if (source.includes('blockPreview')) {
      assert.deepEqual(config(), [{ enabled: true, blockPreview: true }])
      assert.match(first, /# keep my choice/)
    } else assert.deepEqual(config(), [{ enabled: true }])
    seedProfile(native)
    assert.equal(readFileSync(file, 'utf8'), first)
  }
  for (const enabled of [true, false]) {
    const user = `- {id: ui-cua, config: {enabled: ${enabled}, blockPreview: true}} # user\n`
    const extra = '- id: ui-cua\n  config: { blockPreview: true }\n'
    for (const source of [user, user + extra, extra + user]) {
      writeFileSync(file, source)
      seedProfile(native)
      assert.equal(readFileSync(file, 'utf8'), source)
    }
  }
})

test('native presets keep workspace tools; one host uses live native settings without a peer profile', t => {
  const home = directory(t)
  const native = join(home, 'native')
  seedProfile(native)
  const file = join(native, 'profiles', 'web', 'cordis.patch.yml')
  const seed = readFileSync(file, 'utf8')
  assert.match(seed, /tool-bash/)
  assert.match(seed, /tool-fs/)
  assert.doesNotMatch(seed, /tool-plugin-market|深度求索/)
  const rows = parseEntryYaml(seed) as Preset[]
  const require = createRequire(import.meta.url)
  for (const id of ['standard', 'chat', 'ptc', 'minimal', 'cordis']) {
    const path = require.resolve('@deepseek-ai/dsh-web-app/presets/' + id + '.patch.yml')
    const [{ insert: [original] }] = parseEntryYaml(readFileSync(path, 'utf8')) as [{ insert: [Preset] }]
    const plugins = rows.find(row => row.id === original.id)!.config.plugins
    assert.deepEqual(plugins.filter(p => p.id !== 'persona'),
      original.config.plugins.filter(p => p.id !== 'persona' && p.id !== 'tool-plugin-market'))
    const persona = plugins.find(p => p.id === 'persona')!.config!
    const upstream = original.config.plugins.find(p => p.id === 'persona')!.config!
    if (upstream.complete) {
      const identity = id === 'chat' || id === 'minimal' ? '你是 spark-harness 个人助手。' : upstream.prefix
      const native = id === 'minimal' ? '\n\n' + upstream.prefix : ''
      assert.deepEqual(persona, { ...upstream, prefix: identity + '\n{{spark_personal_style}}' + native })
    } else assert.doesNotMatch(String(persona.prefix), /spark_personal_style/)
  }
  const user = '\n- id: llm-pi-ai\n  config: { providers: {} }\n'
  appendFileSync(file, user)
  seedProfile(native)
  assert.equal(readFileSync(file, 'utf8'), seed + user)
  assert.ok(Array.isArray(parseEntryYaml(seed + user)))

  const settings = studioSettings(home, {
    SPARK_MODEL: 'spark-stub', SPARK_BASE_URL: 'https://models.example/v1',
    SPARK_PERSONA: 'PRIVATE_PERSONA', SPARK_API_KEY: 'PRIVATE_KEY',
  })
  const gateway = 'http://127.0.0.1:23456/v1'
  const overlay = profile(home, 'http://127.0.0.1:6667', settings, gateway)
  const disabled = new Set(overlay.filter(row => 'disabled' in row && row.disabled).map(row => row.id))
  for (const id of ['session-title-llm', 'session-log-download', 'ui-commands',
    'plugin-manager', 'ui-plugin-manager', 'mcp-manager', 'ui-connector-account', 'mcp-account',
    'entry-customization', 'action-cards', 'client-ui-action-cards', 'creation-recommendations',
    'client-ui-creation-recommendations']) assert.equal(disabled.has(id), false, id)
  for (const id of ['llm-deepseek', 'deepseek-auth', 'remote-connection', 'ui-settings-account', 'deepseek-account',
    'message-feedback', 'ui-message-feedback', 'command-feedback', 'ui-settings-session-log',
    'plugin-market', 'ui-plugin-market', 'plugin-recommendations', 'session-telemetry-otel',
    'session-log-deepseek', 'plugin-package-inventory-deepseek',
    'speech-to-text-deepseek', 'text-to-speech-deepseek']) assert.equal(disabled.has(id), true, id)
  assert.doesNotMatch(JSON.stringify(overlay), /models\.example|PRIVATE_PERSONA|PRIVATE_KEY/)
  assert.ok(!overlay.some(row => row.id === 'llm-pi-ai' || row.id === 'agent-default-model'))
  const target = overlay.find(row => 'insert' in row && row.insert)
  assert.ok(target && 'insert' in target && target.insert)
  const team = target.insert.find(row => row.id === 'spark-harness')!
  assert.deepEqual(team.config, { home, relay: 'http://127.0.0.1:6667' })
})

test('upgrade restores only exact old factory presets, preserving adjacent user edits and comments', t => {
  const native = directory(t)
  const path = join(native, 'profiles/web/cordis.patch.yml')
  seedProfile(native)
  const rows = parseEntryYaml(readFileSync(path, 'utf8')) as Preset[]
  const standard = rows.find(row => row.id === 'preset-standard')!
  const expected = stringifyEntryYaml([standard])
  const custom = rows.find(row => row.id === 'preset-ptc')!
  for (const row of [standard, custom]) {
    row.config.plugins = row.config.plugins.filter(p => p.id !== 'tool-plugin-manager')
    row.config.plugins.find(p => p.id === 'skill-filesystem')!.config = { customSkillDirs: [] }
  }
  custom.config.plugins.find(p => p.id === 'persona')!.config = { prefix: 'My custom preset' }
  const tail = stringifyEntryYaml([custom]) + '- id: ui-cua\n  config: { enabled: false }\n# user settings\n- id: agent-default-model\n  config: { model: mine }\n'
  writeFileSync(path, stringifyEntryYaml([standard]) + tail)
  seedProfile(native)
  assert.equal(readFileSync(path, 'utf8'), expected + tail)
})

test('only a byte-identical stamped minimal preset receives the new factory template', t => {
  const native = directory(t)
  seedProfile(native)
  const path = join(native, 'profiles/web/cordis.patch.yml')
  const stamp = path + '.spark-factory.json'
  const source = readFileSync(path, 'utf8')
  const rows = JSON.parse(readFileSync(stamp, 'utf8')) as string[]
  const index = rows.findIndex(row => row.startsWith('- id: preset-minimal\n'))
  assert.ok(index >= 0 && source.includes(rows[index]))
  const [previous] = parseEntryYaml(rows[index]) as Preset[]
  const persona = previous.config.plugins.find(plugin => plugin.id === 'persona')!
  persona.config = { ...persona.config, prefix: '', complete: false }
  const factory = stringifyEntryYaml([previous])
  assert.ok(factory !== rows[index])
  for (const row of [factory, factory + '# personal edit\n']) {
    const saved = source.replace(rows[index], () => row)
    writeFileSync(path, saved)
    writeFileSync(stamp, JSON.stringify(rows.with(index, factory)))
    seedProfile(native)
    assert.ok(readFileSync(path, 'utf8') === (row === factory ? source : saved))
  }
})

test('old profiles gain the complete templates without replacing custom chat or duplicating minimal', t => {
  const native = directory(t)
  const path = join(native, 'profiles/web/cordis.patch.yml')
  seedProfile(native)
  const rows = parseEntryYaml(readFileSync(path, 'utf8')) as Preset[]
  const chat = rows.find(row => row.id === 'preset-chat')!
  const expected = stringifyEntryYaml([chat])
  const minimal = stringifyEntryYaml([rows.find(row => row.id === 'preset-minimal')!])
  const persona = chat.config.plugins.find(p => p.id === 'persona')!.config!
  persona.prefix = '你是 spark-harness 个人助手。'
  const old = stringifyEntryYaml([chat])
  const customMinimal = "- {id: 'preset-minimal', config: {plugins: []}} # user override\n"
  const preference = '- id: ui-cua\n  config: { enabled: false }\n'
  const upgrade = (source: string) => {
    writeFileSync(path, preference + source)
    seedProfile(native)
    return readFileSync(path, 'utf8')
  }
  assert.equal(upgrade(old), minimal + preference + expected)
  assert.equal(upgrade(old + customMinimal), preference + expected + customMinimal)
  persona.prefix = 'My own complete instructions'
  const customChat = stringifyEntryYaml([chat])
  assert.equal(upgrade(customChat), minimal + preference + customChat)
  const differentlyFormatted = old.replace('id: preset-chat', "id: 'preset-chat'")
  assert.equal(upgrade(differentlyFormatted + customMinimal), preference + differentlyFormatted + customMinimal)
})

test('native manager keeps local capabilities and user plugins, excluding the market and unsolicited offers', async () => {
  const ctx = new Context()
  const market = '@deepseek-ai/dsh-experimental-plugin-market-bundle'
  const entries = [
    { name: 'local', installed: true }, { name: 'optional', official: true, availability: 'installation' },
    { name: 'owned', official: true, installed: true, availability: 'profile' },
    { name: market, official: true, availability: 'installation' },
    { name: 'offer', official: true, availability: 'missing' },
    { name: '@deepseek-ai/dsh-experimental-voice-input-bundle', official: true, availability: 'installation',
      rows: [{ rowId: 'speech-to-text-sensevoice' }, { rowId: 'speech-to-text-deepseek' }] },
    { name: '@deepseek-ai/dsh-client-ui-connectors', official: true, availability: 'installation', rows: [] },
    { name: '@deepseek-ai/dsh-read-aloud-bundle', official: true, availability: 'installation',
      rows: [{ rowId: 'read-aloud' }, { rowId: 'text-to-speech-deepseek' }] },
  ]
  const original = async () => entries
  const manager = {
    listBundles: original,
    async setBundleEnabled(target: string) { return { target, changed: true } },
    async installBundle(target: string) { return { target, changed: true } },
    async inspect() { return { status: 'accepted' } },
  } as unknown as PluginManager
  ctx.provide('pluginManager', manager)
  localPluginCatalog(ctx)
  const bundles = await manager.listBundles()
  assert.deepEqual(bundles.slice(0, 3), entries.slice(0, 3))
  assert.equal(bundles.length, 6)
  assert.match(JSON.stringify(bundles[3].meta), /SenseVoice/)
  assert.deepEqual(bundles[3].rows, [{ rowId: 'speech-to-text-sensevoice' }])
  assert.match(JSON.stringify(bundles[4].meta), /MCP/)
  assert.match(JSON.stringify(bundles[5].meta), /macOS/)
  assert.deepEqual(bundles[5].rows, [{ rowId: 'read-aloud' }])
  assert.deepEqual(await manager.readBundleDetail(bundles[4].name, 'zh'), { status: 'none' })
  assert.equal((await manager.setBundleEnabled(market, true)).changed, false)
  assert.equal((await manager.inspect(market)).status, 'refused')
  assert.equal((await manager.installBundle(market + '@latest')).changed, false)
  assert.equal((await manager.installBundle('personal-addon')).changed, true)
  await ctx.fiber.dispose()
  assert.equal(manager.listBundles, original)
})
