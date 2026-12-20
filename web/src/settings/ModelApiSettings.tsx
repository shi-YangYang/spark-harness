import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button, IconRefreshOutlineRegular, Modal, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelApiChange, ModelApiState, ModelEndpoint } from '../../../src/shared/studio.ts'
import { api, describe } from '../team.ts'
import { ModelEditor, type EditorProps, type ModelSource } from './ModelEditor.tsx'

const label = (route: ModelEndpoint) => route.kind === 'custom' ? route.baseUrl
  : route.kind === 'go' ? 'OpenCode Go' : 'DeepSeek 官方 API'

type Group = { title: string; id: string; sources: ModelSource[]; managed?: ModelEndpoint }

function groups({ launch, current, subscriptions, custom }: ModelApiState) {
  const rows: Group[] = []
  const models = [...new Set([launch.model, ...launch.additional?.models ?? []])]
  const active = current.provider === launch.provider && current.model === launch.model ||
    current.provider === launch.additional?.provider && models.includes(current.model)
  const startup: ModelSource = {
    kind: 'launch', provider: launch.provider, configured: !launch.go || launch.source !== 'missing', models,
    source: !launch.go ? undefined : launch.source === 'dsh' ? '本机 DSH' : '环境配置',
    selected: active ? current.model : undefined,
  }
  if (!launch.go) rows.push({ title: '启动配置', id: launch.provider, sources: [startup] })
  for (const managed of [...subscriptions, ...custom]) {
    const { provider, kind } = managed
    const inherited = kind === 'go' && launch.go && startup.configured
    const sources: ModelSource[] = [{
      ...managed,
      source: managed.configured ? 'Spark 密钥' : '手动输入密钥',
      selected: current.provider === provider && managed.models.includes(current.model) ? current.model : undefined,
    }]
    if (inherited) sources.unshift(startup)
    rows.push({ title: label(managed), id: provider, sources, managed })
  }
  return rows
}

type CardProps = EditorProps & {
  group: Group
  open: () => void
  focus: boolean
  status: ReactNode
}

function ModelCard({ group: { sources, title }, open, focus, status, ...editor }: CardProps) {
  const current = sources.find(source => source.selected && source.configured)
  const [source, setSource] = useState(current ?? sources[0])
  const { busy, editing } = editor
  return <section aria-label={title} className="spark-stack">
    <div className="spark-row">
      <div className="spark-row spark-grow spark-api-title">
        <h3>{title}</h3>
        {current ? <Tag tone="info">当前默认</Tag> : <Tag>{source.configured ? '已配置' : '未配置'}</Tag>}
      </div>
      {!editing && <Button size="sm" variant="outline" disabled={busy} autoFocus={focus} onClick={open}>
        {source.configured ? '管理' : '配置'}
      </Button>}
    </div>
    {status}
    {editing && sources.length === 1 && source.configured && source.source && <small className="spark-subtle">{source.source}</small>}
    {editing && sources.length > 1 && <label>配置来源
      <select disabled={busy} value={source.provider}
        onChange={event => setSource(sources.find(row => row.provider === event.currentTarget.value)!)}>
        {sources.map(row => <option key={row.provider} value={row.provider}>{row.source}</option>)}
      </select>
    </label>}
    {(source.configured || editing) &&
      <ModelEditor key={source.provider} route={source} {...editor} />}
  </section>
}

type Feedback = { kind: 'pending' | 'issue' | 'notice'; text: string; target?: string }

export function ModelApiSettings({ customPanel }: { customPanel: HTMLElement | null }) {
  const [state, setState] = useState<ModelApiState>()
  const [feedback, setFeedback] = useState<Feedback>()
  const busy = feedback?.kind === 'pending'
  const [editing, setEditing] = useState<string>()
  const [returnFocus, setReturnFocus] = useState<string>()
  const [confirm, setConfirm] = useState<ModelEndpoint>()
  const [advanced, setAdvanced] = useState(false)
  const message = useRef<HTMLDivElement>(null)

  function edit(next?: string, restore?: string) {
    setEditing(next)
    setReturnFocus(restore)
    setFeedback(undefined)
  }
  useEffect(() => {
    if (customPanel) edit('new')
    else setEditing(current => current === 'new' ? undefined : current)
    setAdvanced(false)
  }, [customPanel])
  async function request(task: () => Promise<ModelApiState>, pending: string, notice: string, target?: string) {
    setFeedback({ kind: 'pending', text: pending, target })
    try {
      const next = await task()
      setState(next)
      setEditing(undefined)
      setReturnFocus(target === 'new' ? next.current.provider : target)
      setFeedback(notice ? { kind: 'notice', text: notice, target } : undefined)
    } catch (error) {
      setFeedback({ kind: 'issue', text: describe(error), target })
    }
  }
  const refresh = () => request(() => api('modelApi', {}, AbortSignal.timeout(10000)),
    '正在读取模型设置…', state ? '已刷新' : '')
  useEffect(() => { void refresh() }, [])
  useEffect(() => {
    if (!busy) message.current?.focus({ preventScroll: true })
    message.current?.scrollIntoView({ block: 'nearest' })
  }, [feedback])

  const issue = feedback?.kind === 'issue'
  const status = feedback && <div ref={message} tabIndex={-1} className="spark-api-feedback spark-row"
    role={issue ? 'alert' : 'status'}>
    <span className="spark-grow">{feedback.text}</span>
    {issue && <Button size="sm" onClick={refresh}>{state ? '重新加载' : '重试'}</Button>}
  </div>
  if (!state) return <div className="spark-api spark-stack">{status}</div>

  const rows = groups(state)
  const save = (input: ModelApiChange, target: string) => void request(
    () => api('saveModelApi', input, AbortSignal.timeout(15000)), '正在保存…', '', target,
  )
  const cancel = () => edit(undefined, editing)
  return <div className="spark-api spark-stack">
    <div className="spark-row spark-api-default">
      <div className="spark-grow" aria-live="polite">默认模型：{state.modelNeedsSetup ? '未配置' : state.current.model}</div>
      <Button size="sm" icon={<IconRefreshOutlineRegular />} disabled={busy} onClick={refresh}>刷新</Button>
    </div>
    {!feedback?.target && status}
    {rows.map(group => <ModelCard key={group.id + state.revision + (editing === group.id ? '-editing' : '')}
      group={group} busy={busy} editing={editing === group.id} focus={returnFocus === group.id}
      open={() => edit(group.id)} cancel={cancel} clear={() => setConfirm(group.managed)}
      status={feedback?.target === group.id && status} ifMatch={state.revision}
      save={change => save(change, group.id)} />)}
    {customPanel && !advanced && createPortal(<div className="spark-api spark-api-create spark-stack">
      {feedback?.target === 'new' && status}
      {editing === 'new' && <ModelEditor busy={busy} editing ifMatch={state.revision}
        cancel={cancel} save={change => save(change, 'new')} />}
      <div className="spark-row spark-api-actions">
        {editing !== 'new' && <Button autoFocus={returnFocus === 'new'} size="sm" variant="outline" disabled={busy}
          onClick={() => edit('new')}>快速配置</Button>}
        <Button size="sm" disabled={busy} onClick={() => { edit(); setAdvanced(true) }}>更多协议与选项</Button>
      </div>
    </div>, customPanel)}
    {confirm && <Modal open title="清除密钥？" className="spark-modal spark-api-confirm" contentClassName="spark-scroll"
      tone="warning" closeLabel="关闭"
      onClose={() => setConfirm(undefined)}
      footer={<>
        <Button data-modal-autofocus="" onClick={() => setConfirm(undefined)}>取消</Button>
        <Button variant="primary" className="spark-danger" onClick={() => {
          setConfirm(undefined)
          void request(() => api('clearModelKey', { provider: confirm.provider, ifMatch: state.revision }, AbortSignal.timeout(15000)),
            '正在清除密钥…', '已清除密钥', confirm.provider)
        }}>确认清除</Button>
      </>}>
      <div className="spark-api-removal" tabIndex={0}>
        将移除 Spark 中保存的密钥。此配置下的模型需重新填写密钥才能使用。
        <bdi dir="ltr">{label(confirm)}</bdi>
      </div>
    </Modal>}
  </div>
}
