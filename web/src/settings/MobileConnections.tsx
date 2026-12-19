import { useState } from 'react'
import {
  Button, IconLinkOutlineRegular, IconRemoteConnectionOutlineRegular, Input,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DesktopMobileState } from '../../../src/shared/studio.ts'
import type { ClientContext } from '../plugin.tsx'
import { api, type Team, useAction } from '../team.ts'
import { SettingsSection } from './SettingsSection.tsx'

const section = 'spark-mobile'
const status = {
  connecting: '正在连接…', online: '可从手机连接', retrying: '连接中断，正在重试…',
  offline: '等待恢复连接', disabled: '已关闭', blocked: '当前登录不支持手机连接',
  unsupported: '请联系管理员升级服务后重新开启', storage: '请检查本机存储后重启，设置可能未保存',
}

function MobilePreferences({ mobile, client }: { mobile: DesktopMobileState; client: Team }) {
  const [name, setName] = useState(mobile.name)
  const [issue, setIssue] = useState<string>()
  const { run, busy } = useAction(client, setIssue)
  const { enabled, connections, revision: ifMatch, code } = mobile
  const unavailable = mobile.status === 'storage'
  const change = () => void run(() => api('setMobile', { ifMatch, enabled: !enabled }))
  const trimmed = name.trim()
  const invalid = !trimmed ? '请输入电脑名称。'
    : /[/\\\p{Cc}\p{Cf}]/u.test(trimmed) ? '电脑名称不能包含斜杠或控制字符。' : undefined
  const canRename = !busy && !unavailable && !invalid && trimmed !== mobile.name
  return <SettingsSection className="spark-mobile" title="手机连接" action={
    <Button variant={enabled ? 'outline' : 'primary'} disabled={busy || unavailable} onClick={change}>
      {enabled ? connections ? '断开并关闭' : '关闭连接' : '允许连接'}
    </Button>
  }>
    <section className="spark-mobile-state spark-stack">
      <div className="spark-row" role="status">
        <IconRemoteConnectionOutlineRegular size={20} />
        <span className="spark-grow">{connections ? '已连接 ' + connections + ' 台手机' : status[mobile.status]}</span>
      </div>
      <p className="spark-subtle">仅限同一账号，连接后可使用本机工作区、会话和模型。</p>
      {code && <details><summary>查看电脑编号</summary><code>{code}</code></details>}
    </section>
    <form className="spark-stack" autoComplete="off" onSubmit={event => {
      event.preventDefault()
      if (canRename) void run(() => api('setMobile', { name: trimmed, ifMatch }))
    }}>
      <label htmlFor="spark-mobile-name">电脑名称</label>
      <div className="spark-row">
        <Input id="spark-mobile-name" className="spark-grow" value={name} onChange={e => setName(e.currentTarget.value)}
          maxLength={48} required disabled={busy || unavailable} aria-invalid={!!invalid}
          aria-describedby={invalid ? 'spark-mobile-invalid spark-mobile-hint' : 'spark-mobile-hint'} />
        <Button type="submit" variant="outline" disabled={!canRename} aria-describedby="spark-mobile-hint">保存名称</Button>
      </div>
      {invalid && <span id="spark-mobile-invalid" role="alert">{invalid}</span>}
      <p id="spark-mobile-hint" className="spark-subtle">
        {connections ? '改名会断开当前连接，需在手机上重新选择电脑。' : '名称会显示在手机上，请勿填写敏感信息。'}
      </p>
    </form>
    {issue && <span role="alert">{issue}</span>}
  </SettingsSection>
}

function MobileSettings({ client }: { client: Team }) {
  const { state, issue } = client.useView()
  const mobile = state?.mobile
  if (mobile) return <MobilePreferences key={mobile.revision} mobile={mobile} client={client} />
  const message = !state ? '正在读取设置…' : !state.team?.user ? '请先登录 Spark。'
    : state.team.status === 'offline' ? '等待恢复连接。' : '当前账号不支持手机连接。'
  return <SettingsSection className="spark-mobile" title="手机连接">
    <p role="status">{issue || message}</p>
  </SettingsSection>
}

export function registerMobile(ctx: ClientContext, client: Team, open: (id: string) => void) {
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: section, order: 31, label: '手机连接',
  }, () => <MobileSettings client={client} />))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: section,
  }, ({ size }) => <IconLinkOutlineRegular size={size} />))
  // Keep the slot registration stable while a phone joins/leaves; replacing
  // the slot ledger can also remount the native settings sheet.
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: section, order: 8,
  }, () => <MobileNotice client={client} open={open} />))
}

export function MobileNotice({ client, open }: { client: Team; open: (section: string) => void }) {
  const count = client.useValue(view => view.state?.mobile?.connections) ?? 0
  if (!count) return null
  return <Button className="spark-mobile-notice" aria-description="管理手机连接" aria-haspopup="dialog"
    icon={<IconRemoteConnectionOutlineRegular size={16} />} onClick={() => open(section)}>
    {count} 台手机已连接
  </Button>
}
