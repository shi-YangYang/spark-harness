import { useLayoutEffect, useSyncExternalStore } from 'react'
import {
  Button, IconAgentPresetOutlineRegular, IconDatabaseOutlineRegular,
  IconGlobeOutlineRegular, IconRefreshOutlineRegular, IconUserOutlineRegular,
  IconWindowOutlineRegular, StateDot, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { RuntimeReport } from '../../../src/shared/studio.ts'
import { SettingsSection } from './SettingsSection.tsx'
import { api, type Team } from '../team.ts'

const checkedAt = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false }).format
const storage = { readable: '可读取', error: '读取失败' }
const relay = { healthy: '正常', unavailable: '无法连接', invalid: '响应异常', timeout: '连接超时' }
const account = { online: '在线', offline: '离线', expired: '登录已过期', 'signed-out': '未登录' }
type View = {
  phase: 'idle' | 'checking' | 'ready' | 'failed'
  report?: RuntimeReport
}

/** Reuse an in-flight check if the settings section is reopened. */
export function createInspection() {
  const listeners = new Set<() => void>()
  let view: View = { phase: 'idle' }
  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  function publish(next: View) {
    view = next
    for (const listener of listeners) listener()
  }
  return {
    useView() { return useSyncExternalStore(subscribe, () => view) },
    async check() {
      if (view.phase === 'checking') return
      publish({ phase: 'checking' })
      try {
        const report = await api('inspectRuntime', {}, AbortSignal.timeout(10_000))
        publish({ phase: 'ready', report })
      } catch {
        publish({ phase: 'failed' })
      }
    },
  }
}

function Details({ report, changed, openModels }: { report?: RuntimeReport; changed: boolean; openModels: () => void }) {
  return <dl className="spark-inspection-details">
    <div><dt><IconWindowOutlineRegular />运行环境</dt>
      <dd>{report ? <details>
        <summary>查看版本详情</summary>
        <span>内置界面 {report.webVersion} · Node.js {report.nodeVersion}</span>
      </details> : '—'}</dd></div>
    <div><dt><IconDatabaseOutlineRegular />本机存储</dt>
      <dd>{report ? <Tag tone={report.storage === 'readable' ? 'success' : 'danger'}>{storage[report.storage]}</Tag> : '—'}</dd></div>
    <div><dt><IconGlobeOutlineRegular />服务连接</dt>
      <dd>{report ? <Tag tone={report.relay === 'healthy' ? 'success' : 'danger'}>{relay[report.relay]}</Tag> : '—'}</dd></div>
    <div><dt><IconUserOutlineRegular />登录状态</dt><dd>{report ? account[report.team] : '—'}</dd></div>
    <div><dt><IconAgentPresetOutlineRegular />当前默认模型</dt>
      <dd className="spark-row spark-inspection-model">
        {!report ? '—' : changed ? <span role="status">配置已变，请重新检查</span>
          : report.model === 'configured' ? '已配置' : <>
            <Tag tone="warning">未配置</Tag>
            <Button type="button" size="sm" variant="outline" onClick={openModels}>去配置模型</Button>
          </>}
      </dd></div>
  </dl>
}

export function RuntimeInspection({ inspection, client, openModels }: {
  inspection: ReturnType<typeof createInspection>
  client: Team
  openModels: () => void
}) {
  const { phase, report } = inspection.useView()
  const { state, issue } = client.useView()
  // The host mounts only the selected section. Start here, not at plugin
  // registration, so other settings never probe the service. A quick return
  // while a check is running reuses it; completed visits get fresh results.
  useLayoutEffect(() => { void inspection.check() }, [inspection])
  // Live setup changes can invalidate a check, but never count as a new check.
  const changed = !!report && !!state && !issue && !!state.modelNeedsSetup !== (report.model === 'missing')
  const busy = phase === 'idle' || phase === 'checking'
  const action = <Button variant="primary" disabled={busy} aria-busy={busy} onClick={() => void inspection.check()}
    icon={busy ? <StateDot state="ongoing" /> : <IconRefreshOutlineRegular />}>
    {busy ? '检查中…' : '重新检查'}
  </Button>
  return <SettingsSection className="spark-inspection" title="运行检查" action={action}>
    {phase === 'failed' ? <span role="alert">无法完成检查，请重试。</span>
      : <span role="status" className="spark-subtle">
        {report ? <>检查于 <time dateTime={new Date(report.time).toISOString()}>{checkedAt(report.time)}</time></>
          : '正在检查本机与服务连接…'}
      </span>}
    <Details report={report} changed={changed} openModels={openModels} />
  </SettingsSection>
}
