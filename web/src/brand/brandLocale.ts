import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { LocaleFace, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'

// Only static copy from the pinned Web Profile. Never rewrite user-provided
// names or descriptions, commands or technical identifiers.
const productKeys = new Map<string, string[]>([
  ['common', ['brand.localBuild']],
  ['sidebar', ['brand.localBuild']],
  ['chat', ['chat.deepDiving', 'chat.deepDivingFor', 'message.failure.interrupted']],
  ['conversation', ['error.sessionInUse', 'hero.headline', 'hero.preview']],
  ['model', ['error.sessionInUse']],
  ['remoteConnection', ['addressDescription']],
  ['entryCustomization', ['install', 'createPrompt.sidebar', 'createPrompt.conversation', 'createPrompt.rightbar']],
  ['pluginManager', [
    'restartNotice', 'restartReasonPackageMoved', 'restartReasonHostModule', 'restartReasonModuleComparison',
    'infoDescription', 'installGuideSafety', 'installUpgradeNotice', 'installProblemShipped', 'installBundledTitle',
    'sourceTargetSpec', 'sourceTargetVersion', 'versionsBlocked', 'versionsBlockedDetail', 'updateLostDetail',
    'installDoneRestart', 'reasonIncompatibleVersion', 'reasonIncompatibleVersionUnnamed',
    'reasonIncompatibleInstall', 'reasonIncompatibleInstalled',
  ]],
  ['sidebarOffice', ['unavailable']],
  ['sidebarBrowser', ['error.application-origin']],
  ['settings.agentPreset', [
    'sectionIntro', 'presetChatDescription', 'presetCordisDescription', 'createPluginDescription',
    'guideStandardExplanation', 'guideCordisExplanation', 'guideCordisUsage',
  ]],
  ['schedule.manager', ['recommend.pluginCompat.description', 'recommend.pluginCompat.prompt']],
  ['connectors', ['official', 'stdio.body', 'stdio.enableBody', 'import.blocked.template', 'import.blocked.draft', 'import.risk']],
  ['settings.webSearch', ['searchAutoHint', 'searchGuideUrl', 'searchGuide']],
  ['voice-input', [
    'selection.autoHelp', 'setup.local', 'local', 'downloadAdvice.network', 'downloadAdvice.dns',
    'downloadAdvice.timeout', 'downloadAdvice.certificate', 'downloadAdvice.storage', 'downloadAdvice.unknown',
  ]],
  ['read-aloud', ['settings.billing', 'settings.languages', 'settings.guide', 'settings.guideUrl']],
])

const localCopy = new Set([
  'install', 'infoDescription', 'installUpgradeNotice', 'official', 'searchAutoHint',
  'selection.autoHelp', 'settings.billing', 'settings.languages',
])

function productText(template: string, key: string, brand: string) {
  // Remove only the introductory comparison to the vendor's web chat.
  if (key === 'presetChatDescription') return template.replace(/^[^。.:：]*DeepSeek[^。.:：]*[。.:：]\s*/u, '')
  // These templates become a draft for the agent, not a display label.
  const name = key.startsWith('createPrompt.') || key === 'recommend.pluginCompat.prompt' ? 'spark-harness' : brand
  return template.replaceAll('DeepSeek Harness', name).replace(/\bDSH\b/g, name)
}

/** Adapt the current app's public locale face, not the prototype or any registered dictionary. */
export function brandLocale(ctx: Pick<Context, 'locale' | 'effect'>, brand: string) {
  const face: LocaleFace = ctx.locale
  const previous = Object.getOwnPropertyDescriptor(face, 'bind')
  const original = face.bind.bind(face)
  const status = original('spark-harness')
  const cache = new Map<string, Translate>()
  let active = true

  function bind(namespace: string): Translate {
    const keys = productKeys.get(namespace)
    if (!active || !keys) return original(namespace)
    const cached = cache.get(namespace)
    if (cached) return cached
    const native = original(namespace)
    const translate: Translate = (key, params) => {
      if (!active || !keys.includes(key)) return native(key, params)
      // Fetch the untranslated-parameter template first. Only interpolate once,
      // after branding, so even user values containing brand words are opaque.
      if (localCopy.has(key)) return status(key)
      if (key === 'searchGuideUrl' || key === 'settings.guideUrl') return '#spark-no-vendor-guide'
      if (key === 'searchGuide' || key === 'settings.guide' || key === 'hero.preview') return ''
      const template = native(key)
      if (key === 'hero.headline') {
        const locale = ctx.locale.getLocale().active
        if ((locale === 'zh' && template === '探索未至之境') ||
          (locale === 'en' && template === 'Into the Unknown')) return status(key)
        return native(key, params)
      }
      if (namespace === 'chat' && template.startsWith('深度求索中')) return status(key, params)
      const text = productText(template, key, brand)
      if (!params) return text
      return text.replace(/\{(\w+)\}/g, (token, name: string) => name in params ? String(params[name]) : token)
    }
    cache.set(namespace, translate)
    return translate
  }

  ctx.effect(() => {
    Object.defineProperty(face, 'bind', { value: bind, writable: true, configurable: true })
    return () => {
      active = false
      cache.clear()
      if (Object.getOwnPropertyDescriptor(face, 'bind')?.value !== bind) return
      if (previous) Object.defineProperty(face, 'bind', previous)
      else Reflect.deleteProperty(face, 'bind')
    }
  }, 'spark-harness: localized product name')
  // The normal dictionary lifecycle also refreshes the renderer's cached
  // translators on install/unload, without ever changing the language choice.
  ctx.effect(() => ctx.locale.register('spark-harness', 'zh', {
    'hero.headline': '需要我帮你做什么？',
    'chat.deepDiving': brand + ' 正在思考',
    'chat.deepDivingFor': brand + ' 正在思考，用时 {duration} ···',
    install: '管理插件',
    infoDescription: '管理本机插件及其配置，也可以手动安装受信任的第三方插件。',
    installUpgradeNotice: '这里仅管理本机插件，不会自动更新工作台。',
    official: '连接器管理',
    searchAutoHint: '自动选择已配置的搜索服务。未安装搜索服务时，仍可直接获取网页。',
    'selection.autoHelp': '自动选择可用的语音识别服务。首次在本机听写前，需要下载识别模型。',
    'settings.billing': 'macOS 自带的朗读服务在本机合成语音。',
    'settings.languages': '可用的语言与音色取决于当前语音服务。',
  }), 'spark-harness: local copy (zh)')
  ctx.effect(() => ctx.locale.register('spark-harness', 'en', {
    'hero.headline': 'What would you like to do?',
    install: 'Manage plugins',
    infoDescription: 'Manage local plugins and settings, or install a trusted third-party plugin.',
    installUpgradeNotice: 'Managing local plugins here does not automatically update the workbench.',
    official: 'Manage connectors',
    searchAutoHint: 'Select a configured search provider automatically. Direct page fetching also works without search.',
    'selection.autoHelp': 'Select an available provider automatically. Download a model to dictate locally for the first time.',
    'settings.billing': 'The built-in macOS voice service synthesizes speech on this computer.',
    'settings.languages': 'Available voices and languages depend on the active speech service.',
  }), 'spark-harness: local copy (en)')
}
