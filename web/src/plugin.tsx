import { useEffect, useLayoutEffect } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { SettingsNoticeOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import {
  Button, IconApiOutlineRegular, IconDataOutlineRegular, IconDownloadOutlineRegular, IconGaugeOutlineRegular,
  IconPaperPlaneOutlineRegular, IconUsersOutlineRegular, modalSelector,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { connectMobilePrompts } from './mobile-prompts.ts'
import { createTeam } from './team.ts'
import { createFriendHandoff } from './friends/handoff/friend-handoff.ts'
import { Friends, Unread } from './friends/Friends.tsx'
import { FriendDock } from './friends/handoff/FriendDock.tsx'
import { FriendTool } from './friends/handoff/FriendTool.tsx'
import { Share } from './friends/Share.tsx'
import { registerSettings, modelsSection } from './settings/settings.tsx'
import { MobileNotice, registerMobile } from './settings/MobileConnections.tsx'
import { createInspection, RuntimeInspection } from './settings/RuntimeInspection.tsx'
import { UpdateNotice, WorkbenchUpdates } from './settings/WorkbenchUpdates.tsx'
import { Usage } from './usage/Usage.tsx'
import { Wechat, WechatPanel, WechatTag } from './wechat/Wechat.tsx'
import { WechatTool } from './wechat/WechatTool.tsx'
import { wechatActions } from './wechat/wechat-tool-progress.ts'
import { brandLocale } from './brand/brandLocale.ts'
import { registerModelErrors } from './brand/modelErrors.tsx'
import branding from './brand/brand.css'
import styles from './friends/friends.css'
import formStyles from './friends/friend-forms.css'
import directoryStyles from './friends/friend-directory.css'
import dockStyles from './friends/handoff/friend-dock.css'
import toolStyles from './friends/handoff/friend-tool.css'
import settingsStyles from './settings/unregulated.css'
import mobileStyles from './settings/mobile.css'
import apiStyles from './settings/model-api.css'
import updateStyles from './settings/updates.css'
import usageStyles from './usage/usage.css'
import wechatStyles from './wechat/wechat.css'

const brand = 'Spark Harness'
const panel = 'spark-friends' as MainPanelId
const usagePanel = 'spark-token-usage' as MainPanelId
const wechatPanel = 'spark-wechat' as MainPanelId
const inspectionSection = 'spark-inspection'
const updatesSection = 'spark-updates'
// Keep the title strip outside the panels' scrolling and interactive content.
const panelGrip = <div className="spark-panel-grip" data-window-drag aria-hidden="true" />

function BrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return <img className="spark-brand-mark" src="/spark.svg" width={size} height={size} alt="" />
}

function ModelShortcut({ open }: { open: () => void }) {
  const hint = '默认模型未配置'
  return <Button className="spark-api-shortcut" aria-label="配置模型" aria-description={hint} aria-haspopup="dialog"
    icon={<IconApiOutlineRegular size={16} />} onClick={open}>
    配置模型 <span className="spark-subtle">{hint}</span>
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

export const inject = ['slots', 'layout', 'locale', 'sessions', 'conversation', 'workspaces', 'uiWorkspace',
  'remote', 'remote.settings', 'configForms', 'uiSession']

// The host and Web Profile augment Cordis with different sessions services.
// This entry runs only on the client, even when TypeScript loads both declarations.
export type ClientContext = Omit<Context, 'sessions'> & { sessions: ISessions }

export function apply(ctx: ClientContext) {
  // Layout depends on shortcuts. Enable the Mac frame only after shortcuts
  // has selected the Web Profile's DOM keyboard handling, before first render.
  const { dataset } = document.documentElement
  if (dataset.sparkPlatform === 'darwin' && dataset.platform === undefined) {
    ctx.effect(() => {
      dataset.platform = 'darwin'
      return () => {
        if (dataset.platform === 'darwin') delete dataset.platform
      }
    }, 'spark-harness: macOS title strip')
  }
  ctx.effect(brandTitle, 'spark-harness: document title')
  brandLocale(ctx, brand)
  registerModelErrors(ctx)
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register({ name: 'sidebar.brand.mark' }, BrandMark))
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register({ name: 'sidebar.brand.name' }, () => brand))
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark' }, BrandMark))

  const client = createTeam()
  const handoff = createFriendHandoff(ctx, client)
  const inspection = createInspection()
  ctx.effect(client.connect, 'spark-harness: team events')
  ctx.effect(() => connectMobilePrompts(ctx, client), 'spark-harness: mobile interactions')
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = [branding, styles, formStyles, directoryStyles, dockStyles, toolStyles,
      settingsStyles, apiStyles, mobileStyles, updateStyles, usageStyles, wechatStyles].join('\n')
    document.head.append(style)
    return () => style.remove()
  }, 'spark-harness: client styles')
  // Only the notice receives the host's section navigator. Share it within this
  // client, including while the same settings dialog is already open.
  let navigate: SettingsNoticeOwnerProps['openSettings'] | undefined
  const openModels = () => navigate?.(modelsSection)
  const openUpdates = () => navigate?.(updatesSection)
  // The native menu owns its accelerators; leave the Web Profile's keyboard
  // bindings alone and don't navigate away from a modal or an unfinished form.
  ctx.effect(() => {
    const onMenu = (event: Event) => {
      if (document.querySelector(modalSelector)) return
      switch ((event as CustomEvent).detail) {
        case 'new-session': return ctx.uiWorkspace.startSession()
        case 'conversation': return ctx.layout.selectPanel(null)
        case 'friends': return ctx.layout.selectPanel(panel)
        case 'settings': return navigate?.()
      }
    }
    window.addEventListener('spark:menu', onMenu)
    return () => window.removeEventListener('spark:menu', onMenu)
  }, 'spark-harness: desktop menu')
  ctx.slots.inject('settings.notice', () => ctx.slots.register({ name: 'settings.notice' },
    function SettingsShortcuts({ openSettings }) {
      const needsSetup = client.useValue(view => view.state?.modelNeedsSetup)
      const updates = client.useValue(view => view.state?.updates)
      useLayoutEffect(() => {
        navigate = openSettings
        return () => { navigate = undefined }
      }, [openSettings])
      useEffect(() => {
        if (!needsSetup) return
        return ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'spark-api-setup', order: 10,
        }, () => <ModelShortcut open={openModels} />))
      }, [needsSetup])
      return <div className="spark-settings-shortcuts">
        <MobileNotice client={client} open={openSettings} />
        <UpdateNotice ctx={ctx} updates={updates} open={openUpdates} />
        {needsSetup && <ModelShortcut open={openModels} />}
        <Button aria-label="打开运行检查" aria-haspopup="dialog" icon={<IconGaugeOutlineRegular size={16} />}
          onClick={() => openSettings(inspectionSection)}>运行检查</Button>
      </div>
    }))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: wechatPanel,
  }, () => <>{panelGrip}<WechatPanel client={client} /></>))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: wechatPanel, order: 31, label: '微信',
  }, ({ size }) => <IconPaperPlaneOutlineRegular size={size} />))
  ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
    name: 'sidebar.panellist.trailing', id: wechatPanel,
  }, ({ wide }) => <WechatTag client={client} wide={wide} />))
  ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: wechatPanel, label: '微信', order: 20,
  }, ({ view }) => view === 'summary' ? '在标准模式下收发微信消息，管理联系人、群聊、朋友圈和收藏。' : <Wechat client={client} />))
  registerSettings(ctx, id => navigate?.(id), client)
  registerMobile(ctx, client, id => navigate?.(id))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: inspectionSection, order: 32, label: '运行检查',
  }, () => <RuntimeInspection inspection={inspection} client={client} openModels={openModels} />))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: inspectionSection,
  }, ({ size }) => <IconGaugeOutlineRegular size={size} />))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: updatesSection, order: 33, label: '版本更新',
  }, () => <WorkbenchUpdates client={client} />))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: updatesSection,
  }, ({ size }) => <IconDownloadOutlineRegular size={size} />))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: panel,
  }, () => <>{panelGrip}<Friends client={client} openModels={openModels} /></>))
  ctx.slots.inject('tool.call.toolview', function* () {
    for (const key of ['list_friends', 'ask_friend_agent', 'get_friend_reply']) {
      yield ctx.slots.register({ name: 'tool.call.toolview', key }, FriendTool)
    }
    for (const key of Object.keys(wechatActions)) {
      yield ctx.slots.register({ name: 'tool.call.toolview', key }, WechatTool)
    }
  })
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'spark-friend-recipient', order: 15,
  }, props => <FriendDock {...props} ctx={ctx} client={client} handoff={handoff}
    showFriends={() => ctx.layout.selectPanel(panel)} />))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: panel, order: -1, label: '好友',
  }, ({ size }) => <IconUsersOutlineRegular size={size} />))
  ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
    name: 'sidebar.panellist.trailing', id: panel,
  }, ({ wide }) => <Unread client={client} wide={wide} />))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: usagePanel,
  }, () => <>{panelGrip}<Usage /></>))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: usagePanel, order: 6, label: 'Token 用量',
  }, ({ size }) => <IconDataOutlineRegular size={size} />))
  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions', id: 'spark-share', order: 30,
  }, ({ useChat, messageId }) => <Share client={client} useChat={useChat} messageId={messageId}
    showFriends={() => ctx.layout.selectPanel(panel)} />))
}
