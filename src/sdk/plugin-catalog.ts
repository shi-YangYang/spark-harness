import type { Context } from '@deepseek-ai/cordis'
import type { BundleInfo, ChangeResult, PluginManager } from '@deepseek-ai/dsh-plugin-manager'

export const inject = ['pluginManager']

const market = '@deepseek-ai/dsh-experimental-plugin-market-bundle'
const unavailable = '此工作台不提供插件市场。'
const descriptions = new Map([
  ['@deepseek-ai/dsh-experimental-voice-input-bundle', {
    zh: '下载本地 SenseVoice 模型后即可听写。录音在本机转为可编辑的文字。',
    en: 'Download SenseVoice to transcribe dictation into editable text on this computer.',
  }],
  ['@deepseek-ai/dsh-read-aloud-bundle', {
    zh: '在 macOS 上使用本机系统音色朗读助手回复。其他平台需配置语音合成服务。',
    en: 'Read assistant replies with local macOS voices. On other platforms, configure a speech provider.',
  }],
  ['@deepseek-ai/dsh-client-ui-connectors', {
    zh: '在插件页添加、导入和管理自定义 MCP 服务器。',
    en: 'Add, import and manage custom MCP servers from the Plugins page.',
  }],
])

function localMetadata(bundle: BundleInfo): BundleInfo {
  const description = descriptions.get(bundle.name)
  if (!description) return bundle
  const rows = bundle.rows.filter(row => row.rowId !== 'speech-to-text-deepseek' && row.rowId !== 'text-to-speech-deepseek')
    .map(row => row.moduleName === bundle.name ? { ...row, meta: { ...row.meta, description } } : row)
  return { ...bundle, rows, description: description.en, meta: { ...bundle.meta, description } }
}

function isMarket(spec: string) {
  const target = spec.trim()
  return target === market || target.startsWith(market + '@')
}

function blocked(target: string, stage: ChangeResult['stage']): Promise<ChangeResult> {
  return Promise.resolve({ target, stage, changed: false, application: 'failed',
    error: { code: 'operation-error', diagnostic: unavailable } })
}

/** The native Manager also offers an offline market switch and a vendor install catalog.
 * Limit this instance for both its Remote and its approved tool; keep installed and bundled tools. */
export function apply(ctx: Context) {
  const manager = ctx.pluginManager
  const { listBundles, setBundleEnabled, installBundle, inspect, readBundleDetail } = manager
  const local: Pick<PluginManager, 'listBundles' | 'setBundleEnabled' | 'installBundle' | 'inspect' | 'readBundleDetail'>
    & ThisType<PluginManager> = {
      async listBundles(options) {
        const rows = await listBundles.call(this, options)
        return rows.filter(row => row.name !== market
          && !(row.official && row.availability === 'missing' && !row.installed && !row.enabled)).map(localMetadata)
      },
      async readBundleDetail(name, language, options) {
        // These packages' only detail document is a screenshot of the vendor-only controls.
        if (descriptions.has(name)) return { status: 'none' }
        return readBundleDetail.call(this, name, language, options)
      },
      setBundleEnabled(name, enabled) {
        if (enabled && name === market) return blocked(name, 'enable')
        return setBundleEnabled.call(this, name, enabled)
      },
      installBundle(spec, options) {
        if (isMarket(spec)) return blocked(spec, 'install')
        return installBundle.call(this, spec, options)
      },
      async inspect(spec, options, signal) {
        if (isMarket(spec)) return { status: 'refused', problem: 'invalid-spec', reason: unavailable }
        return inspect.call(this, spec, options, signal)
      },
    }
  for (const [key, value] of Object.entries(local)) {
    const previous = Object.getOwnPropertyDescriptor(manager, key)
    ctx.effect(() => {
      Object.defineProperty(manager, key, { value, writable: true, configurable: true })
      return () => {
        if (Object.getOwnPropertyDescriptor(manager, key)?.value !== value) return
        if (previous) Object.defineProperty(manager, key, previous)
        else Reflect.deleteProperty(manager, key)
      }
    }, 'spark-harness: local plugin catalog ' + key)
  }
}
