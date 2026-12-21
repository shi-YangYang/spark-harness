import { useEffect, useMemo, useState } from 'react'
import {
  Button, IconDownloadOutlineRegular, IconRefreshOutlineRegular, StateDot, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { UpdateState, UpdateVersion } from '../../../src/shared/studio.ts'
import type { ClientContext } from '../plugin.tsx'
import { serviceMessage } from '../service-message.ts'
import { api, type Team, useAction } from '../team.ts'
import { ConfirmSettingsChange, SettingsSection } from './SettingsSection.tsx'

export function UpdateNotice({ ctx, updates, open }: {
  ctx: ClientContext; updates?: UpdateState; open: () => void
}) {
  const label = updates?.mode !== 'production' ? undefined
    : updates.status === 'available' && updates.available ? '有新版本'
      : updates.status === 'pending' && updates.pending?.kind === 'desktop' ? '待重启安装' : undefined
  const notice = useMemo(() => label ? (
    <Button className="spark-update-notice" aria-description="打开版本更新" aria-haspopup="dialog"
      icon={<IconDownloadOutlineRegular size={16} />} onClick={open}>{label}</Button>
  ) : null, [label, open])
  useEffect(() => {
    if (notice) return ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
      name: 'conversation.input.dock', id: 'spark-update', order: 9,
    }, () => notice))
  }, [ctx, notice])
  return notice
}

function size(bytes: number) {
  return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.ceil(bytes / 1024) + ' KB'
}

export function WorkbenchUpdates({ client }: { client: Team }) {
  const updates = client.useValue(view => view.state?.updates)
  const [issue, setIssue] = useState<string>()
  const [confirmation, setConfirmation] = useState<UpdateVersion>()
  const action = useAction(client, setIssue)
  if (!updates) return <div role="status">正在读取版本…</div>
  const { status, version, desktopVersion, available, pending, progress } = updates
  const startup = updates.startup && serviceMessage(updates.startup, '请检查当前版本，必要时联系管理员。')
  const message = updates.message && serviceMessage(updates.message, '无法确认更新状态，请重新检查。')
  const development = updates.mode === 'development'
  const desktop = available?.kind === 'desktop'
  const busy = action.busy || status === 'checking' || status === 'installing' || status === 'restarting'
  const error = issue || (status === 'error' ? message : undefined)
  const checkLabel = status === 'checking' ? '正在检查更新…' : status === 'error' ? '重新检查' : '检查更新'
  const check = status !== 'disabled' && !pending && status !== 'installing' && <Button disabled={busy}
    aria-label={checkLabel} title={checkLabel}
    icon={status === 'checking' ? <StateDot state="ongoing" /> : <IconRefreshOutlineRegular size={16} />}
    onClick={() => void action.run(() => api('checkUpdate', {}))}>{status === 'error' ? '重新检查' : null}</Button>
  return <SettingsSection className="spark-updates" title="版本更新" action={check}>
    <div className="spark-row">
      <span>当前版本 {desktopVersion ?? version}</span>
      {desktopVersion && desktopVersion !== version && <Tag>工作台 {version}</Tag>}
      {development && <Tag>开发模式</Tag>}
      {status === 'current' && !startup && <Tag tone="success">已是最新版本</Tag>}
    </div>
    {startup && <span role="status">{startup}</span>}
    {status === 'disabled' && !startup && <span className="spark-subtle">当前版本未启用在线更新，请联系管理员获取新版。</span>}
    {error ? <span role="alert">{error}</span> : message && <span role="status">{message}</span>}
    {(status === 'available' || status === 'installing') && available && <section className="spark-stack">
      <div className="spark-row"><h3 className="spark-grow">新版本 {available.version}</h3>
        <Tag>{desktop ? '桌面应用' : '工作台'}</Tag>
        <span className="spark-subtle">{size(available.size)}</span></div>
      <p dir="auto">{available.notes}</p>
      {development ? <span className="spark-subtle">开发模式仅支持检查版本，请在正式版中安装更新。</span>
        : desktop && status === 'installing' ? <>
          <progress aria-label="桌面应用下载进度" value={progress} max={available.size} />
          <div className="spark-row">
            <span className="spark-grow spark-subtle">{progress === undefined ? '等待确认…'
              : progress === available.size ? '正在校验安装包…' : size(progress) + ' / ' + size(available.size)}</span>
            <Button disabled={action.busy} onClick={() => void action.run(() => api('cancelUpdate', { id: available.id }))}>
              取消下载
            </Button>
          </div>
        </> : desktop ? <div className="spark-row">
          <span className="spark-grow spark-subtle">同时更新桌面应用和工作台</span>
          <Button variant="primary" disabled={busy} icon={<IconDownloadOutlineRegular />}
            onClick={() => void action.run(() => api('installUpdate', { id: available.id, confirmed: true }))}>下载整包</Button>
        </div>
        : <div className="spark-row">
          <span className="spark-grow spark-subtle">下次启动时生效</span>
          <Button variant="primary" disabled={busy} icon={status === 'installing'
            ? <StateDot state="ongoing" /> : <IconDownloadOutlineRegular />}
            onClick={() => setConfirmation(available)}>
            {status === 'installing' ? '正在安装…' : '下载并安装'}
          </Button>
        </div>}
    </section>}
    {pending?.kind === 'desktop' ? <section className="spark-stack" role="status">
      <h3>桌面应用 {pending.version} 已下载</h3>
      <p>请先保存工作。重启会中断当前任务，直接退出将取消本次更新。</p>
      <div className="spark-row">
        <Button variant="primary" disabled={busy}
          onClick={() => void action.run(() => api('restartUpdate', { id: pending.id, confirmed: true }))}>
          {status === 'restarting' ? '正在准备重启…' : '重启并安装'}
        </Button>
        <Button variant="outline" disabled={busy}
          onClick={() => void action.run(() => api('cancelUpdate', { id: pending.id }))}>撤销更新</Button>
      </div>
    </section> : pending && <section className="spark-stack" role="status">
      <h3>重启后更新至 {pending.version}</h3>
      <p>请关闭并重新打开 Spark Harness，让版本切换生效。</p>
      <div className="spark-row">
        <Button variant="outline" disabled={busy} onClick={() => void action.run(() => api('cancelUpdate', { id: pending.id }))}>
          撤销更新
        </Button>
      </div>
    </section>}
    {confirmation && <ConfirmSettingsChange
      title={'安装版本 ' + confirmation.version + '？'} label="确认安装" destructive={false}
      description="现在下载并校验更新。关闭并重新打开 Spark Harness 后生效，不会中断当前会话。"
      close={() => setConfirmation(undefined)} confirm={() => void action.run(() =>
        api('installUpdate', { id: confirmation.id, confirmed: true }))} />}
  </SettingsSection>
}
