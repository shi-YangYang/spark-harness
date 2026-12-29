import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button, IconRefreshOutlineRegular, Modal, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelApiChange, ModelApiState, ModelEndpoint, StudioState } from '../../../src/shared/studio.ts'
import { api, describe } from '../team.ts'
import { ModelEditor, type EditorProps, type ModelSource } from './ModelEditor.tsx'
import { modelConflict, useModelCheck } from './useModelCheck.ts'

const label = (route: ModelEndpoint) => route.kind === 'custom' ? route.baseUrl
  : route.kind === 'go' ? 'OpenCode Go' : 'DeepSeek 官方 API'

type Group = { title: string; id: string; sources: ModelSource[]; managed?: ModelEndpoint }

function groups({ launch, current, subscriptions, custom, modelNeedsSetup }: ModelApiState) {
  const rows: Group[] = []
  const models = [...new Set([launch.model, ...launch.additional?.models ?? []])]
  const active = current.provider === launch.provider && current.model === launch.model ||
    current.provider === launch.additional?.provider && models.includes(current.model)
  const startup: ModelSource = {
    kind: 'launch', provider: launch.provider, configured: !launch.go || launch.source !== 'missing', models,
    source: !launch.go ? undefined : launch.source === 'dsh' ? '本机 DSH' : '环境配置',
    selected: active && !modelNeedsSetup ? current.model : undefined,
  }
  if (!launch.go) rows.push({ title: '启动配置', id: launch.provider, sources: [startup] })
  for (const managed of [...subscriptions, ...custom]) {
    const { provider, kind } = managed
    const inherited = kind === 'go' && launch.go && startup.configured
    const sources: ModelSource[] = [{
      ...managed,
      source: managed.configured ? 'Spark 密钥' : '手动输入密钥',
      selected: !modelNeedsSetup && current.provider === provider && managed.models.includes(current.model)
        ? current.model : undefined,
    }]
    if (inherited) sources.unshift(startup)
    rows.push({ title: label(managed), id: provider, sources, managed })
  }
  return rows
}

type CardProps = EditorProps & {
  group: Group
  open: () => void
  locked: boolean
  focus: boolean
  status: ReactNode
}

function ModelCard({ group: { sources, title }, open, locked, focus, status, ...editor }: CardProps) {
  const current = sources.find(source => source.selected && source.configured)
  const [source, setSource] = useState(current ?? sources[0])
  const { busy, mode } = editor
  const editing = mode === 'edit'
  const summary = [
    (!editing || sources.length === 1) && source.source,
    !mode && !source.selected && source.models[0],
    !mode && source.models.length > 1 && source.models.length + ' 个模型',
  ].filter(Boolean).join(' · ')
  return <section aria-label={title} className="spark-stack" data-active={mode}>
    <div className="spark-row">
      <div className="spark-row spark-grow spark-api-title">
        <h3>{title}</h3>
        {source.selected && source.configured ? <Tag tone="info">当前默认</Tag>
          : <Tag>{source.configured ? '已配置' : '未配置'}</Tag>}
      </div>
      {!mode && <Button size="sm" variant="outline" disabled={busy || locked} autoFocus={focus} onClick={open}>
        {source.configured ? '管理' : '配置'}
      </Button>}
    </div>
    {status}
    {source.configured && summary && <small className="spark-subtle">{summary}</small>}
    {editing && sources.length > 1 && <label>配置来源
      <select disabled={busy} value={source.provider}
        onChange={event => {
          open()
          setSource(sources.find(row => row.provider === event.currentTarget.value)!)
        }}>
        {sources.map(row => <option key={row.provider} value={row.provider}>{row.source}</option>)}
      </select>
    </label>}
    {!locked && (source.configured || editing) &&
      <ModelEditor key={source.provider} route={source} {...editor} />}
  </section>
}

type Feedback = { kind: 'pending' | 'issue' | 'notice'; text: string; target?: string; reload?: boolean }
type Draft = { target: string; mode: 'edit' | 'pick' }
const pendingText = { read: '正在读取模型设置…', save: '正在保存…', clear: '正在清除密钥…' }

function OfficialCard({ official, selected, ifMatch, busy, save, conflict, feedback }: {
  official: ModelApiState['official']; selected: boolean; feedback: ReactNode
} & Pick<EditorProps, 'ifMatch' | 'busy' | 'save' | 'conflict'>) {
  const { model, status } = official
  const fee = useId()
  const probe = useModelCheck(conflict)
  const disabled = busy || !!probe.pending
  const available = status === 'configured'
  return <section aria-label="spark订阅" className="spark-stack">
    <div className="spark-row">
      <div className="spark-row spark-grow spark-api-title">
        <h3>spark订阅</h3>
        {selected ? <Tag tone="info">当前默认</Tag> : available && <Tag>已配置</Tag>}
      </div>
      {available && !selected && <Button size="sm" variant="outline" disabled={disabled}
        onClick={() => save({ kind: 'official', model, ifMatch })}>设为默认</Button>}
    </div>
    <small className="spark-subtle">{model}</small>
    {available ? <div className="spark-row spark-api-checks">
      <Button size="sm" variant="outline" disabled={disabled} aria-describedby={fee}
        onClick={() => void probe.check({ action: 'test', target: { kind: 'official' }, model, ifMatch })}>
        {probe.pending ? '测试中…' : '测试连通性'}
      </Button>
      <small className="spark-subtle" id={fee}>测试发一次短请求，可能产生少量费用</small>
    </div> : <small className="spark-subtle">
      {status === 'conflict' ? `个人提供商已占用 ID ${official.provider}，无法使用「spark订阅」`
        : status === 'signed-out' ? '请先登录 Spark' : status === 'missing' ? '尚未开通，请联系管理员' : '暂时不可用，请刷新或联系管理员'}
    </small>}
    {probe.notice && <div className="spark-api-feedback" role={probe.notice.error ? 'alert' : 'status'}>
      {probe.notice.text}
    </div>}
    {feedback}
  </section>
}

export function ModelApiSettings({ customPanel, login, officialStatus, officialProbeEpoch }: {
  customPanel: HTMLElement | null; login?: string
} & Pick<StudioState, 'officialStatus' | 'officialProbeEpoch'>) {
  const [state, setState] = useState<ModelApiState>()
  const [reloadId, setReloadId] = useState(0)
  const [feedback, setFeedback] = useState<Feedback>()
  const pending = feedback?.kind === 'pending'
  const busy = pending && !!feedback.target
  const [draft, setDraft] = useState<Draft>()
  const requestId = useRef(0)
  const lastLogin = useRef(login)
  const [returnFocus, setReturnFocus] = useState<string>()
  const [confirm, setConfirm] = useState<ModelEndpoint>()
  const [advancedPanel, setAdvancedPanel] = useState<HTMLElement | null>(null)
  const message = useRef<HTMLDivElement>(null)

  function edit(next?: Draft, restore?: string) {
    // A late response belongs to the previous edit, even if a native panel
    // closes and reopens with the same provider id.
    requestId.current++
    setDraft(next)
    setReturnFocus(restore)
    setFeedback(undefined)
  }
  useLayoutEffect(() => {
    setAdvancedPanel(null)
    if (!state || draft && draft.target !== 'new') return
    if (customPanel) edit({ target: 'new', mode: 'edit' })
    else if (draft) edit()
  }, [customPanel, !!state])
  // Removing the quick editor reveals the native fields. Focus only on this
  // explicit switch, never on a later render or on a revealed password.
  useLayoutEffect(() => {
    advancedPanel?.querySelector<HTMLInputElement>(
      'input[type="text"]:enabled:not([readonly], [autocomplete$="password"])',
    )?.focus()
  }, [advancedPanel])
  function conflict(target: string, text: string) {
    setFeedback({ kind: 'issue', text, target, reload: true })
  }
  async function request(operation: keyof typeof pendingText, task: () => Promise<ModelApiState>, target?: string) {
    const id = ++requestId.current
    if (operation === 'read') setReloadId(id)
    setReturnFocus(undefined)
    setFeedback({ kind: 'pending', text: pendingText[operation], target })
    try {
      const next = await task()
      if (id !== requestId.current) return
      setState(next)
      if (target) {
        setDraft(undefined)
        setReturnFocus(target === 'new' && operation === 'save' ? next.current.provider : target)
      }
      setFeedback(operation === 'clear' ? { kind: 'notice', text: '已清除密钥', target } : undefined)
    } catch (error) {
      if (id !== requestId.current) return
      const changed = modelConflict(error)
      if (target && changed) conflict(target, changed)
      else setFeedback({ kind: 'issue', text: describe(error), target, reload: operation === 'read' })
    }
  }
  const readModels = () => api('modelApi', {}, AbortSignal.timeout(10000))
  const refresh = (target?: string) => request('read', readModels, target)
  useEffect(() => {
    void refresh()
    return () => { requestId.current++ }
  }, [])
  useEffect(() => {
    if (lastLogin.current === login || pending) return
    if (draft) {
      // Seed the new login's status stream without applying its snapshot or revision to the editor.
      if (login && officialStatus === 'unavailable') {
        void readModels().catch(() => { /* Keep the unavailable card; refresh fully when editing ends. */ })
      }
      return
    }
    lastLogin.current = login
    void refresh()
  }, [login, !!draft, pending])
  useEffect(() => {
    if (feedback?.kind !== 'issue') return
    message.current?.focus({ preventScroll: true })
    message.current?.scrollIntoView({ block: 'nearest' })
  }, [feedback])

  const issue = feedback?.kind === 'issue'
  const status = feedback && !(state && pending && !busy) && <div ref={message} tabIndex={-1} className="spark-api-feedback spark-row"
    role={issue ? 'alert' : 'status'}>
    <span className="spark-grow">{feedback.text}{issue && feedback.reload && draft && '重新加载将放弃本次编辑。'}</span>
    {issue && feedback.reload && <Button size="sm" onClick={() => refresh(feedback.target)}>
      {feedback.target ? '重新加载' : '重试'}
    </Button>}
  </div>
  if (!state) return <div className="spark-api spark-stack">{status}</div>

  const rows = groups(state)
  // Availability is live; keep the personal editor, its original revision and any draft key intact.
  const official = !officialStatus || state.official.status === 'conflict'
    ? state.official : { ...state.official, status: officialStatus }
  const probeKey = [state.revision, login, official.status, officialProbeEpoch, reloadId].join(':')
  const selected = official.status !== 'conflict' && state.current.provider === official.provider && state.current.model === official.model
  const save = (input: ModelApiChange, target: string) => void request(
    'save', () => api('saveModelApi', input, AbortSignal.timeout(15000)), target,
  )
  const cancel = () => edit(undefined, draft?.target)
  const creating = draft?.target === 'new'
  const otherDraft = !!draft && !creating
  const customActions = (filled: boolean) => <div className="spark-row spark-api-actions">
    {!creating && <Button autoFocus={returnFocus === 'new'} size="sm" variant="outline" disabled={busy || otherDraft}
      onClick={() => edit({ target: 'new', mode: 'edit' })}>快速配置</Button>}
    <Button size="sm" type="button" disabled={busy || otherDraft} onClick={() => { edit(); setAdvancedPanel(customPanel) }}>
      {filled ? '清空本次填写并切换协议' : '更多协议与选项'}
    </Button>
  </div>
  return <div className="spark-api spark-stack">
    <div className="spark-row spark-api-default">
      <div className="spark-grow" aria-live="polite">默认模型：{selected ? 'spark订阅 · ' + official.model
        : state.modelNeedsSetup ? '未配置' : state.current.model}</div>
      <Button size="sm" icon={<IconRefreshOutlineRegular />} disabled={pending || !!draft} onClick={() => refresh()}>
        {pending && !busy ? '刷新中…' : '刷新'}
      </Button>
    </div>
    {!feedback?.target && status}
    <OfficialCard key={probeKey} official={official} selected={selected} ifMatch={state.revision}
      busy={pending || !!draft} feedback={feedback?.target === official.provider && status}
      save={change => save(change, official.provider)} conflict={text => conflict(official.provider, text)} />
    {rows.map(group => {
      const target = group.id
      const mode = draft?.target === target ? draft.mode : undefined
      return <ModelCard key={target + state.revision + (mode === 'edit' ? '-editing' : '')}
        group={group} busy={busy} mode={mode} locked={!!draft && !mode} focus={returnFocus === target}
        open={() => edit({ target, mode: 'edit' })} pick={() => edit({ target, mode: 'pick' })}
        cancel={cancel} clear={() => setConfirm(group.managed)} conflict={text => conflict(target, text)}
        status={feedback?.target === target && status} ifMatch={state.revision}
        save={change => save(change, target)} />
    })}
    {customPanel && customPanel !== advancedPanel && createPortal(<div className="spark-api spark-api-create spark-stack">
      {feedback?.target === 'new' && status}
      {creating && <ModelEditor busy={busy} mode="edit" ifMatch={state.revision} renderActions={customActions}
        cancel={cancel} save={change => save(change, 'new')} conflict={text => conflict('new', text)} />}
      {otherDraft && <small className="spark-subtle">请先保存或取消上方的模型编辑</small>}
      {!creating && customActions(false)}
    </div>, customPanel)}
    {confirm && <Modal open title="清除密钥？" className="spark-modal spark-api-confirm" contentClassName="spark-scroll"
      tone="warning" closeLabel="关闭"
      onClose={() => setConfirm(undefined)}
      footer={<>
        <Button data-modal-autofocus="" onClick={() => setConfirm(undefined)}>取消</Button>
        <Button variant="primary" className="spark-danger" onClick={() => {
          setConfirm(undefined)
          void request('clear', () => api('clearModelKey',
            { provider: confirm.provider, ifMatch: state.revision }, AbortSignal.timeout(15000)), confirm.provider)
        }}>确认清除</Button>
      </>}>
      <div className="spark-api-removal" tabIndex={0}>
        将移除 Spark 中保存的密钥。此配置下的模型需重新填写密钥才能使用。
        <bdi dir="ltr">{label(confirm)}</bdi>
      </div>
    </Modal>}
  </div>
}
