import { useState } from 'react'
import {
  Button, IconLinkOutlineRegular, IconRemoteConnectionOutlineRegular, Input,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DesktopMobileState } from '../../../src/shared/studio.ts'
import type { ClientContext } from '../plugin.tsx'
import { api, type Team, useAction } from '../team.ts'
import { SettingsSection } from './SettingsSection.tsx'
import { SignedDevices } from './SignedDevices.tsx'

const section = 'spark-mobile'

function ComputerName({ mobile, client }: { mobile: DesktopMobileState; client: Team }) {
  const [name, setName] = useState(mobile.name)
  const [issue, setIssue] = useState<string>()
  const { run, busy } = useAction(client, setIssue)
  const { connections, revision: ifMatch } = mobile
  if (mobile.status === 'storage') return <p role="alert">无法读取电脑名称，请检查本机存储后重启。</p>
  const trimmed = name.trim()
  const invalid = !trimmed ? '请输入电脑名称。'
    : /[/\\\p{Cc}\p{Cf}]/u.test(trimmed) ? '电脑名称不能包含斜杠或控制字符。' : undefined
  const canRename = !busy && !invalid && trimmed !== mobile.name
  return <form className="spark-stack" autoComplete="off" onSubmit={event => {
    event.preventDefault()
    if (canRename) void run(() => api('setMobile', { name: trimmed, ifMatch }))
  }}>
    <label htmlFor="spark-mobile-name">电脑名称</label>
    <div className="spark-row">
      <Input id="spark-mobile-name" className="spark-grow" value={name} onChange={e => setName(e.currentTarget.value)}
        maxLength={48} required disabled={busy} aria-invalid={!!invalid}
        aria-describedby={invalid ? 'spark-mobile-invalid spark-mobile-hint' : 'spark-mobile-hint'} />
      <Button type="submit" variant="outline" disabled={!canRename} aria-describedby="spark-mobile-hint">保存名称</Button>
    </div>
    {invalid && <span id="spark-mobile-invalid" role="alert">{invalid}</span>}
    <p id="spark-mobile-hint" className="spark-subtle">
      {connections ? '改名会断开当前连接，需在手机上重新选择电脑。' : '同一账号的设备可见，请勿填写敏感信息。'}
    </p>
    {issue && <span role="alert">{issue}</span>}
  </form>
}

function MobileSettings({ client }: { client: Team }) {
  const { state, issue } = client.useView()
  const mobile = state?.mobile
  const team = state?.team
  const message = issue || (!state ? '正在读取设置…' : !team?.user ? '请先登录 Spark。'
    : team.status !== 'online' ? '等待恢复连接。' : undefined)
  return <SettingsSection className="spark-mobile" title="设备管理">
    {message ? <p role="status">{message}</p> : <section className="spark-stack">
      <h3>登录中的设备</h3>
      <SignedDevices key={JSON.stringify([team?.relay, team?.user?.handle, mobile?.revision])}
        connections={mobile?.connections ?? 0} />
    </section>}
    {mobile && <ComputerName key={mobile.revision} mobile={mobile} client={client} />}
  </SettingsSection>
}

export function registerMobile(ctx: ClientContext, client: Team, open: (id: string) => void) {
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: section, order: 31, label: '设备管理',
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
  return <Button className="spark-mobile-notice" aria-description="打开设备管理" aria-haspopup="dialog"
    icon={<IconRemoteConnectionOutlineRegular size={16} />} onClick={() => open(section)}>
    {count} 台手机已连接
  </Button>
}
