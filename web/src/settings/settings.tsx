import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-general/client'
import type { SettingsMirrorSnapshot, SettingsNoticeOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import { Button, IconFolderOpenOutlineRegular, modalSelector } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ClientContext } from '../plugin.tsx'
import type { Team } from '../team.ts'
import { ModelApiSettings } from './ModelApiSettings.tsx'

export const modelsSection = 'models'
type OpenSettings = SettingsNoticeOwnerProps['openSettings']

// rc.5 closes Settings when a step mounts, even while it is still deciding.
// Its two built-in steps take the foreground only when they render a modal
// and mark #root inert. Do not guess their decision from the profile.
function retainOpenSettings(ctx: ClientContext, openSettings: OpenSettings) {
  const dialog = [...document.querySelectorAll(modalSelector)].at(-1)
  if (!dialog?.matches('[data-shortcut-modal="settings"]') || document.querySelector('#root[inert]')) return
  if (!document.querySelector('[data-slot="settings.onboarding"]')) return
  if (ctx.slots.entries('settings.onboarding').some(({ options }) =>
    options.id !== 'welcome-notice' && options.id !== 'deepseek-official')) return

  // The native nav exposes the selected row, not its id. Match its order
  // against the section ledger without relying on translated button labels.
  const rows = dialog.querySelectorAll(':scope > nav > div > button')
  const selected = [...rows].findIndex(row => row.getAttribute('aria-current') === 'true')
  if (selected === 0) return openSettings()
  const sections = ctx.slots.entries('settings.section').toSorted((a, b) => (a.options.order ?? 0) - (b.options.order ?? 0))
  const id = sections[selected]?.options.id
  if (id && rows.length === sections.length) openSettings(id)
}

// The native section owns the heading, provider editors, discovery and add flow.
// Place our defaults before the editors so focus follows the visual order.
function ModelRoutes({ client }: { client: Team }) {
  const login = client.useValue(view => view.state?.team?.friendSummaries?.revision)
  const officialStatus = client.useValue(view => view.state?.officialStatus)
  const officialProbeEpoch = client.useValue(view => view.state?.officialProbeEpoch)
  const anchor = useRef<HTMLTemplateElement>(null)
  const [header, setHeader] = useState<HTMLElement | null>(null)
  const [customPanel, setCustomPanel] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const section = anchor.current?.closest('[data-slot="settings.models.footer"]')?.parentElement
    const heading = section?.querySelector<HTMLElement>(':scope > div:first-child > h2')
    if (!section || !heading) return
    heading.scrollIntoView({ block: 'start' })
    // A shortcut from the inspection page removes its button. Keep an existing nav focus.
    if (document.activeElement === document.body) {
      heading.tabIndex = -1
      heading.focus()
    }
    setHeader(heading.parentElement)
    // The native add card keeps visited panels mounted. Bind the compact form
    // only to the active custom panel, never to a provider's credential fields.
    const sync = () => setCustomPanel(section.querySelector<HTMLElement>('[id$="-custom-panel"]:not([hidden])'))
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(section, { childList: true, subtree: true, attributeFilter: ['hidden'] })
    return () => observer.disconnect()
  }, [])
  return <>
    <template ref={anchor} />
    {header && createPortal(<ModelApiSettings customPanel={customPanel} login={login}
      officialStatus={officialStatus} officialProbeEpoch={officialProbeEpoch} />, header)}
  </>
}

export function registerSettings(ctx: ClientContext, openSettings: OpenSettings, client: Team) {
  // AppFrame renders this slot after the sidebar. Its effect runs after the
  // shell's startup close, in the same commit, before the form can unmount.
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'spark-settings-startup',
  }, function SettingsStartup({ useSessions }) {
    const ready = useSessions((state: SessionListState) => state.phase === 'ready')
    const pending = useRef(!ready)
    useEffect(() => {
      if (!ready || !pending.current) return
      pending.current = false
      retainOpenSettings(ctx, openSettings)
    }, [ready])
    return null
  }))
  ctx.slots.inject('settings.models.footer', () => ctx.slots.register({
    name: 'settings.models.footer', id: 'spark-models',
  }, () => <ModelRoutes client={client} />))
  // The launch route is already managed above. Never offer its temporary
  // local gateway as a second editable provider.
  ctx.slots.inject('settings.models.provider-card', () => ctx.slots.register({
    name: 'settings.models.provider-card', key: 'llm-pi-ai',
  }, ({ provider }) => ['spark-model', 'spark-harness'].includes(provider.settingsNs) ? <template className="spark-launch-route" /> : null))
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
