import { useEffect, useLayoutEffect, useRef } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import {
  Button, IconApiOutlineRegular, IconDataOutlineRegular, IconGaugeOutlineRegular, IconPersonalizationOutlineRegular,
  IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { createTeam } from './team.ts'
import { createFriendHandoff } from './friend-handoff.ts'
import { Friends, Unread } from './Friends.tsx'
import { FriendDock } from './FriendDock.tsx'
import { FriendTool } from './FriendTool.tsx'
import { Share } from './Share.tsx'
import { PersonalPreferences } from './PersonalPreferences.tsx'
import { ModelApiSettings } from './ModelApiSettings.tsx'
import { createPreferences } from './preferences.ts'
import { createInspection, RuntimeInspection } from './RuntimeInspection.tsx'
import { Usage } from './Usage.tsx'
import { brandLocale } from './brandLocale.ts'
import branding from './brand.css'
import styles from './friends.css'
import formStyles from './friend-forms.css'
import directoryStyles from './friend-directory.css'
import dockStyles from './friend-dock.css'
import toolStyles from './friend-tool.css'
import settingsStyles from './unregulated.css'
import apiStyles from './model-api.css'
import usageStyles from './usage.css'

const brand = 'spark-harness'
const panel = 'spark-friends' as MainPanelId
const usagePanel = 'spark-token-usage' as MainPanelId
const inspectionSection = 'spark-inspection'
const personalSection = 'spark-personal'
const apiSection = 'spark-api'

function BrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return <img className="spark-brand-mark" src={size >= 32 ? '/spark.png' : '/spark.svg'} width={size} height={size} alt="" />
}

function ApiShortcut({ open }: { open: () => void }) {
  const hint = '默认模型未配置'
  return <Button className="spark-api-shortcut" aria-label="配置 API" aria-description={hint} aria-haspopup="dialog"
    icon={<IconApiOutlineRegular size={16} />} onClick={open}>
    配置 API <span className="spark-subtle">{hint}</span>
  </Button>
}

// The distributed DocumentTitle uses a build-time name, even after tapIndex.
// Change only that final product segment, never the session's own title.
function brandTitle() {
  // The Web Profile always serves a title element from the host index.
  const title = document.querySelector('title')!
  const update = () => {
    const next = document.title.replace(/(^| — )DeepSeek Harness$/, '$1' + brand)
    if (next !== document.title) document.title = next
  }
  const observer = new MutationObserver(update)
  observer.observe(title, { childList: true })
  update()
  return () => observer.disconnect()
}

export const inject = ['slots', 'layout', 'locale', 'sessions', 'conversation', 'workspaces', 'uiWorkspace']

// The host and Web Profile augment Cordis with different sessions services.
// This entry runs only on the client, even when TypeScript loads both declarations.
export type ClientContext = Omit<Context, 'sessions'> & { sessions: ISessions }

export function apply(ctx: ClientContext) {
  ctx.effect(brandTitle, 'spark-harness: document title')
  brandLocale(ctx, brand)
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register({ name: 'sidebar.brand.mark' }, BrandMark))
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register({ name: 'sidebar.brand.name' }, () => brand))
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark' }, BrandMark))

  const client = createTeam()
  const handoff = createFriendHandoff(ctx, client)
  const inspection = createInspection()
  const preferences = createPreferences()
  ctx.effect(client.connect, 'spark-harness: team events')
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = [branding, styles, formStyles, directoryStyles, dockStyles, toolStyles,
      settingsStyles, apiStyles, usageStyles].join('\n')
    document.head.append(style)
    return () => style.remove()
  }, 'spark-harness: client styles')
  ctx.slots.inject('settings.notice', () => ctx.slots.register({ name: 'settings.notice' },
    function SettingsShortcuts({ openSettings }) {
      const needsSetup = client.useView().state?.modelNeedsSetup
      // The settings slot owns navigation even when the sidebar is collapsed. Keep
      // the dock registered only while needed, without remounting it on each render.
      const settings = useRef(openSettings)
      useLayoutEffect(() => { settings.current = openSettings }, [openSettings])
      useEffect(() => {
        if (!needsSetup) return
        return ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'spark-api-setup', order: 10,
        }, () => <ApiShortcut open={() => settings.current(apiSection)} />))
      }, [needsSetup])
      return <div className="spark-settings-shortcuts">
        {needsSetup && <ApiShortcut open={() => openSettings(apiSection)} />}
        <Button aria-label="打开运行检查" aria-haspopup="dialog" icon={<IconGaugeOutlineRegular size={16} />}
          onClick={() => openSettings(inspectionSection)}>运行检查</Button>
      </div>
    }))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: apiSection, order: 5, label: 'API',
  }, ModelApiSettings))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: apiSection,
  }, ({ size }) => <IconApiOutlineRegular size={size} />))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: inspectionSection, order: 32, label: '运行检查',
  }, () => <RuntimeInspection inspection={inspection} />))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: inspectionSection,
  }, ({ size }) => <IconGaugeOutlineRegular size={size} />))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: personalSection, order: 31, label: '个人偏好',
  }, () => <PersonalPreferences preferences={preferences} client={client} />))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: personalSection,
  }, ({ size }) => <IconPersonalizationOutlineRegular size={size} />))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: panel,
  }, () => <Friends client={client} handoff={handoff} />))
  ctx.slots.inject('tool.call.toolview', function* () {
    for (const key of ['list_friends', 'ask_friend_agent', 'get_friend_reply']) {
      yield ctx.slots.register({ name: 'tool.call.toolview', key }, FriendTool)
    }
  })
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'spark-friend-recipient', order: 15,
  }, props => <FriendDock {...props} ctx={ctx} client={client} handoff={handoff}
    showFriends={() => ctx.layout.selectPanel(panel)} />))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: panel, order: 5, label: '好友',
  }, ({ size }) => <IconUsersOutlineRegular size={size} />))
  ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
    name: 'sidebar.panellist.trailing', id: panel,
  }, ({ wide }) => <Unread client={client} wide={wide} />))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: usagePanel,
  }, Usage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: usagePanel, order: 6, label: 'Token 用量',
  }, ({ size }) => <IconDataOutlineRegular size={size} />))
  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions', id: 'spark-share', order: 30,
  }, ({ useChat, messageId }) => <Share client={client} useChat={useChat} messageId={messageId}
    showFriends={() => ctx.layout.selectPanel(panel)} />))
}
