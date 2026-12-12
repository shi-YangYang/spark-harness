import { useState, useSyncExternalStore } from 'react'
import {
  Button, IconAgentPresetOutlineRegular, IconDatabaseOutlineRegular, IconGaugeOutlineRegular,
  IconGlobeOutlineRegular, IconRefreshOutlineRegular, IconShieldOutlineRegular, IconUserOutlineRegular,
  IconWindowOutlineRegular, Modal, StateDot, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { RuntimeReport } from '../../src/shared/studio.ts'
import { api } from './team.ts'

const limit = 8
const timestamp = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false }).format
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

function Details({ report }: { report?: RuntimeReport }) {
  return <dl className="spark-inspection-details">
    <div><dt><IconWindowOutlineRegular />运行环境</dt>
      <dd>{report ? <>Web {report.webVersion} · Node.js {report.nodeVersion}</> : '—'}</dd></div>
    <div><dt><IconDatabaseOutlineRegular />本机存储</dt>
      <dd>{report ? <Tag tone={report.storage === 'readable' ? 'success' : 'danger'}>{storage[report.storage]}</Tag> : '—'}</dd></div>
    <div><dt><IconGlobeOutlineRegular />团队中转</dt>
      <dd>{report ? <Tag tone={report.relay === 'healthy' ? 'success' : 'danger'}>{relay[report.relay]}</Tag> : '—'}</dd></div>
    <div><dt><IconUserOutlineRegular />团队账号</dt><dd>{report ? account[report.team] : '—'}</dd></div>
    <div><dt><IconAgentPresetOutlineRegular />代答模型</dt>
      <dd>{!report ? '—' : report.model === 'configured' ? '已配置 · 未调用' : '未配置'}</dd></div>
  </dl>
}

function Log({ entries }: { entries: Entry[] }) {
  if (!entries.length) return <div className="spark-subtle spark-inspection-empty">暂无检查记录</div>
  return <ol className="spark-inspection-log" aria-label="检查日志">
    {entries.map((item, index) => <li key={index}>
      <time dateTime={new Date(item.time).toISOString()}>{timestamp(item.time)}</time>
      {'failed' in item ? <span>本机检查失败</span>
        : <span>存储{storage[item.storage]} · 中转{relay[item.relay]}</span>}
    </li>)}
  </ol>
}

export function Unregulated({ inspection }: { inspection: ReturnType<typeof createInspection> }) {
  const [confirm, setConfirm] = useState(false)
  const { phase, report, log } = inspection.useView()
  const busy = phase === 'checking'
  return <div className="spark-unregulated spark-stack">
    <div className="spark-row">
      <h2 className="spark-grow">Unregulated</h2>
      <Button variant="primary" disabled={busy} onClick={() => void inspection.check()}
        icon={busy ? <StateDot state="ongoing" /> : phase === 'idle' ? <IconGaugeOutlineRegular /> : <IconRefreshOutlineRegular />}>
        {busy ? '检查中…' : phase === 'idle' ? '一键检查' : '重新检查'}
      </Button>
    </div>
    <section className="spark-row spark-inspection-context">
      <IconShieldOutlineRegular size={22} />
      <div>
        <div className="spark-row">桌面破甲<Tag tone="warning">不适用</Tag></div>
        <span className="spark-subtle">当前是 Web 工作台，未应用桌面补丁。</span>
      </div>
    </section>
    <div className="spark-stack">
      <div className="spark-row">
        <h3 className="spark-grow">运行状态</h3>
        {phase === 'failed' ? <span role="alert">无法完成检查，请重试。</span>
          : <span role="status" className="spark-subtle">
            {busy ? '正在检查本机与中转…' : report ? '检查于 ' + timestamp(report.time) : '尚未检查'}
          </span>}
      </div>
      <Details report={report} />
    </div>
    <div className="spark-stack">
      <div className="spark-row">
        <h3>检查日志</h3>
        <span className="spark-subtle spark-grow">本页最近 {limit} 次</span>
        <Button size="sm" disabled={busy || !log.length} onClick={() => setConfirm(true)}>清空日志</Button>
      </div>
      <Log entries={log} />
    </div>
    <Modal open={confirm} title="清空检查日志？" closeLabel="关闭" tone="warning" className="spark-modal"
      description="仅清除本页的检查记录，不影响消息和个人偏好。" onClose={() => setConfirm(false)}
      footer={<>
        <Button data-modal-autofocus="" onClick={() => setConfirm(false)}>取消</Button>
        <Button variant="primary" className="spark-danger" onClick={() => {
          inspection.clear()
          setConfirm(false)
        }}>确认清空</Button>
      </>} />
  </div>
}
