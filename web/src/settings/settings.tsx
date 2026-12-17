import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-general/client'
import type { SettingsMirrorSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { Button, IconApiOutlineRegular, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ClientContext } from '../plugin.tsx'
import { ModelApiSettings } from './ModelApiSettings.tsx'

export const apiSection = 'spark-api'

export function registerSettings(ctx: ClientContext, openApi: () => void) {
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: apiSection, order: 5, label: 'API',
  }, function ApiSection({ close }) {
    // The host forbids nesting settings.section.view inside itself. Render it
    // from the sibling action slot, portalled into this section while mounted.
    const [advanced, setAdvanced] = useState<HTMLDetailsElement>()
    useEffect(() => {
      if (!advanced) return
      return ctx.slots.inject('settings.action', () => ctx.slots.register({
        name: 'settings.action', id: 'spark-advanced-models',
      }, ({ renderFactorySlot }) => createPortal(
        renderFactorySlot('settings.section.view', { id: 'models', close }), advanced,
      )))
    }, [advanced, close])
    return <>
      <ModelApiSettings />
      <details className="spark-api-advanced" onToggle={event => { if (event.currentTarget.open) setAdvanced(event.currentTarget) }}>
        <summary>高级设置</summary>
      </details>
    </>
  }))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: apiSection,
  }, ({ size }) => <IconApiOutlineRegular size={size} />))
  // The shell enumerates every section registration, not just priority winners.
  // Mark only the native nav row; route an old deep link to the visible page.
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: 'models',
  }, function ModelsIcon({ active }) {
    useLayoutEffect(() => { if (active) openApi() }, [active])
    return <span className="spark-advanced-models" />
  }))
  ctx.slots.inject('settings.general.group', () => ctx.slots.register({
    name: 'settings.general.group', id: 'updates', priority: -1, order: 60, label: '',
  }, () => null))

  if (!ctx.remote.$host.isLoopback) return
  const mirror = ctx.configForms.describe()
  ctx.slots.inject('settings.action', () => ctx.slots.register({
    name: 'settings.action', id: 'open-document', priority: -1, locale: 'settings',
    inject: () => ({ hooks: { config: mirror } }),
  }, function DocumentAction({ useConfig, t }) {
    const available = useConfig((state: SettingsMirrorSnapshot) => state.view?.hasDocument)
    const anchor = useRef<HTMLTemplateElement>(null)
    const [nav, setNav] = useState<HTMLElement | null>(null)
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState(false)
    useEffect(() => { void mirror.ensure() }, [])
    // Navigation has no action slot. Portal into this dialog's list rather than
    // registering a selectable page or moving nodes owned by the host.
    useLayoutEffect(() => {
      const dialog = anchor.current?.closest('[data-shortcut-modal="settings"]')
      setNav(dialog?.querySelector<HTMLElement>(':scope > nav > div') ?? null)
    }, [])
    async function open() {
      setBusy(true)
      setFailed(false)
      try {
        const result = await ctx.remote.settings.openSettingsDocument()
        setFailed(!result.ok)
      } catch {
        setFailed(true)
      } finally {
        setBusy(false)
      }
    }
    return <>
      <template ref={anchor} />
      {nav && available && createPortal(<div className="spark-settings-document">
        <Button disabled={busy} aria-busy={busy} icon={<IconFolderOpenOutlineRegular size={16} />}
          onFocus={event => event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })}
          onClick={() => void open()}>{t('openDocument')}</Button>
        {failed && <span role="alert">{t('openDocument.error')}</span>}
      </div>, nav)}
    </>
  }))
}
