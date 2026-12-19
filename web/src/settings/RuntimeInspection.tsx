import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import {
  Button, IconAgentPresetOutlineRegular, IconDatabaseOutlineRegular,
  IconGlobeOutlineRegular, IconRefreshOutlineRegular, IconShieldOutlineRegular, IconUserOutlineRegular,
  IconWindowOutlineRegular, StateDot, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { RuntimeReport } from '../../../src/shared/studio.ts'
import { ConfirmSettingsChange, SettingsSection } from './SettingsSection.tsx'
import { api, type Team } from '../team.ts'

const limit = 8
const timestamp = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false }).format
const checkedAt = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false }).format
const storage = { readable: '可读取', error: '读取失败' }
const relay = { healthy: '正常', unavailable: '无法连接', invalid: '响应异常', timeout: '连接超时' }
const account = { online: '在线', offline: '离线', expired: '登录已过期', 'signed-out': '未登录' }
type Entry = Pick<RuntimeReport, 'time' | 'storage' | 'relay'> | { time: number; failed: true }
type View = {
  phase: 'idle' | 'checking' | 'ready' | 'failed'
  report?: RuntimeReport
  log: Entry[]
}

/** Keep checks across settings visits in this Client only, not in storage or the team event stream. */
export function createInspection() {
  const listeners = new Set<() => void>()
  let view: View = { phase: 'idle', log: [] }
  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  function publish(next: View) {
    view = next
    for (const listener of listeners) listener()
  }
  function append(entry: Entry) {
    return [entry, ...view.log].slice(0, limit)
  }
  return {
    useView() { return useSyncExternalStore(subscribe, () => view) },
    async check() {
      if (view.phase === 'checking') return
      publish({ phase: 'checking', log: view.log })
      try {
        const report = await api('inspectRuntime', {}, AbortSignal.timeout(10_000))
        const { time, storage, relay } = report
        publish({ phase: 'ready', report, log: append({ time, storage, relay }) })
      } catch {
        publish({ phase: 'failed', log: append({ time: Date.now(), failed: true }) })
      }
    },
    clear() { publish({ ...view, log: [] }) },
  }
}

function Details({ report, changed, openApi }: { report?: RuntimeReport; changed: boolean; openApi: () => void }) {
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
          : report.model === 'configured' ? '已配置 · 未调用' : <>
            <Tag tone="warning">未配置</Tag>
            <Button type="button" size="sm" variant="outline" onClick={openApi}>去配置 API</Button>
          </>}
      </dd></div>
  </dl>
}

function Log({ entries }: { entries: Entry[] }) {
  if (!entries.length) return <div className="spark-subtle spark-inspection-empty">暂无检查记录</div>
  return <ol className="spark-inspection-log" aria-label="检查日志">
    {entries.map((item, index) => <li key={index}>
      <time dateTime={new Date(item.time).toISOString()}>{timestamp(item.time)}</time>
      {'failed' in item ? <span>本机检查失败</span>
        : <span>存储{storage[item.storage]} · 服务{relay[item.relay]}</span>}
    </li>)}
  </ol>
}

export function RuntimeInspection({ inspection, client, openApi }: {
  inspection: ReturnType<typeof createInspection>
  client: Team
  openApi: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const { phase, report, log } = inspection.useView()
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
    <section className="spark-row spark-inspection-context">
      <IconShieldOutlineRegular size={22} />
      <div>
        <div className="spark-row">Spark Harness 桌面<Tag>本机</Tag></div>
        <span className="spark-subtle">只读检查，不调用模型。</span>
      </div>
    </section>
    <div className="spark-stack">
      <div className="spark-row">
        <h3 className="spark-grow">运行状态</h3>
        {phase === 'failed' ? <span role="alert">无法完成检查，请重试。</span>
          : <span role="status" className="spark-subtle">
            {report ? '检查于 ' + checkedAt(report.time) : '正在检查本机与服务连接…'}
          </span>}
      </div>
      <Details report={report} changed={changed} openApi={openApi} />
    </div>
    <div className="spark-stack">
      <div className="spark-row">
        <h3>检查日志</h3>
        <span className="spark-subtle spark-grow">本页最近 {limit} 次</span>
        <Button size="sm" disabled={busy || !log.length} onClick={() => setConfirm(true)}>清空日志</Button>
      </div>
      <Log entries={log} />
    </div>
    {confirm && <ConfirmSettingsChange title="清空检查日志？" label="确认清空"
      description="仅清除本页的检查记录，不影响消息和设置。"
      close={() => setConfirm(false)} confirm={inspection.clear} />}
  </SettingsSection>
}
