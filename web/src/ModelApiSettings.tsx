import { useEffect, useId, useRef, useState } from 'react'
import {
  Button, IconPlusOutlineRegular, IconRefreshOutlineRegular, Input, Modal, SegmentedControl, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelApiChange, ModelApiState, ModelEndpoint } from '../../src/shared/studio.ts'
import { api, describe } from './team.ts'

const tabs = [
  { value: 'subscriptions', label: '订阅' }, { value: 'custom', label: '自定义 API' },
] as const
const label = (route: ModelEndpoint) => route.kind === 'custom' ? route.baseUrl
  : route.kind === 'go' ? 'OpenCode Go' : 'DeepSeek 官方 API'

type EditorProps = {
  route?: ModelEndpoint
  selected?: string
  busy: boolean
  cancel?: () => void
  save: (model: string, key?: string, baseUrl?: string) => void
  clear?: () => void
}

/** Editing a saved endpoint never retargets it. A new address always starts with an empty password field. */
function Editor({ route, selected, busy, cancel, save, clear }: EditorProps) {
  const [address, setAddress] = useState('')
  const [choice, setChoice] = useState(selected ?? route?.models[0] ?? '')
  const password = useRef<HTMLInputElement>(null)
  const configured = route?.configured
  return <form className="spark-api-editor spark-stack" autoComplete="off" onSubmit={event => {
    event.preventDefault()
    if (busy) return
    const key = password.current!
    const entered = key.value.trim()
    key.value = ''
    const model = choice || String(new FormData(event.currentTarget).get('model')).trim()
    save(model, entered || undefined, address.trim())
  }}>
    {!route && <>
      <label>API 地址
        <Input type="url" required value={address} disabled={busy} maxLength={2048}
          autoCapitalize="none" spellCheck={false} placeholder="https://example.com/v1"
          onChange={event => setAddress(event.currentTarget.value)} />
      </label>
      <small className="spark-subtle">填写可信的 OpenAI 兼容地址，不含 /chat/completions。远程地址须使用 HTTPS。</small>
    </>}
    {route && <label>模型
      <select value={choice} disabled={busy} onChange={event => setChoice(event.currentTarget.value)}>
        {route.models.map(model => <option key={model}>{model}</option>)}
        {route.kind === 'custom' && <option value="">添加模型…</option>}
      </select>
    </label>}
    {!choice && <label>模型 ID
      <Input name="model" required maxLength={256} disabled={busy} autoCapitalize="none" spellCheck={false}
        placeholder="输入服务商提供的模型 ID" />
    </label>}
    <label>API 密钥
      <Input key={address} ref={password} type="password" required={!configured} maxLength={8192} disabled={busy}
        autoComplete="off" autoCapitalize="none" spellCheck={false}
        placeholder={configured ? '留空保留此地址的密钥' : '输入此服务的独立密钥'} />
    </label>
    <div className="spark-row spark-api-actions">
      {configured && <Button className="spark-api-clear" type="button" size="sm" disabled={busy} onClick={clear}>清除密钥</Button>}
      {cancel && <Button type="button" disabled={busy} onClick={cancel}>取消</Button>}
      <Button type="submit" variant="primary" disabled={busy}>保存并设为默认</Button>
    </div>
  </form>
}

export function ModelApiSettings() {
  const id = useId()
  const [tab, setTab] = useState<typeof tabs[number]['value']>('subscriptions')
  const [state, setState] = useState<ModelApiState>()
  const [busy, setBusy] = useState(true)
  const [feedback, setFeedback] = useState({ issue: '', notice: '' })
  const [editing, setEditing] = useState<string>()
  const [confirm, setConfirm] = useState<ModelEndpoint>()
  const message = useRef<HTMLDivElement>(null)

  async function request(task: () => Promise<ModelApiState>, notice = '') {
    setBusy(true)
    setFeedback({ issue: '', notice: '' })
    try {
      setState(await task())
      setEditing(undefined)
      setFeedback({ issue: '', notice })
    } catch (error) {
      setFeedback({ issue: describe(error), notice: '' })
    } finally { setBusy(false) }
  }
  const refresh = () => request(() => api('modelApi', {}, AbortSignal.timeout(10000)))
  useEffect(() => { void refresh() }, [])
  useEffect(() => { message.current?.scrollIntoView({ block: 'nearest' }) }, [feedback])

  if (!state) return feedback.issue ? <div className="spark-row" role="alert">
    {feedback.issue}<Button onClick={refresh}>重试</Button>
  </div> : <span role="status">正在读取 API 设置…</span>

  const { launch, current, revision: ifMatch } = state
  const fromLaunch = current.provider === launch.provider && current.model === launch.model
  const available = !launch.go || launch.source !== 'missing'
  const source = launch.source === 'dsh' ? '本机 DSH' : '环境变量'
  const active = [...state.subscriptions, ...state.custom].find(row => row.provider === current.provider)
  const missing = fromLaunch ? !available : active && !active.configured
  const fallback = current.provider === launch.provider && !fromLaunch
  const name = fromLaunch ? (launch.go ? 'OpenCode Go · ' + source : '启动配置')
    : active ? label(active) : '模型设置'
  const save = (input: ModelApiChange) => request(
    () => api('saveModelApi', input, AbortSignal.timeout(15000)), '已设为默认',
  )
  const chooseLaunch = <Button variant="outline" size="sm" disabled={busy}
    onClick={() => void save({ kind: 'launch', ifMatch })}>使用{source}</Button>
  const add = tab === 'custom' && (!state.custom.length || editing === 'new')
  return <div className="spark-api spark-stack">
    <div>
      <div className="spark-row">
        <h2 className="spark-grow">API</h2>
        <Button size="sm" icon={<IconRefreshOutlineRegular />} disabled={busy} onClick={refresh}>刷新</Button>
      </div>
      <div className="spark-api-default">默认模型：{current.model}</div>
      <div className="spark-subtle">{missing ? '需配置密钥' : fallback ? '启动模型已更改，请重新选择' : name}
        {' · '}用于新会话和之后的好友代答。</div>
    </div>
    <SegmentedControl id={id} label="API 类型" options={tabs} value={tab} disabled={busy}
      onChange={next => { setTab(next); setEditing(undefined); setFeedback({ issue: '', notice: '' }) }} />
    {(busy || feedback.issue || feedback.notice) && <div ref={message} className="spark-row"
      role={feedback.issue ? 'alert' : 'status'}>{busy ? '正在更新…' : feedback.issue || feedback.notice}
      {feedback.issue && <Button size="sm" onClick={refresh}>重新加载</Button>}
    </div>}
    <div className="spark-stack" role="tabpanel" id={id + '-' + tab + '-panel'} aria-labelledby={id + '-' + tab}>
      {state[tab].map(route => {
        const selected = current.provider === route.provider && route.models.includes(current.model)
        const desktop = route.kind === 'go' && launch.go && available
        const open = editing === route.provider
        const configure = route.configured ? '管理' : desktop ? '另设密钥' : '配置'
        const model = selected ? current.model : route.models[0]
        const use = (model: string, key?: string) => void save(route.kind === 'custom'
          ? { kind: 'custom', baseUrl: route.baseUrl, model, key, ifMatch }
          : { kind: route.kind, model, key, ifMatch })
        return <section key={route.provider} aria-label={label(route)} className="spark-stack">
          <div className="spark-row">
            <h3>{label(route)}</h3>
            {(selected && route.configured || desktop && fromLaunch) && <Tag tone="info">当前默认</Tag>}
            {!route.configured && !desktop && <Tag tone="warning">缺少密钥</Tag>}
            {!open && <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(route.provider)}>
              {configure}
            </Button>}
          </div>
          {desktop && <div className="spark-row">
            <span className="spark-grow spark-subtle">{source} · {launch.model}</span>
            {!fromLaunch && chooseLaunch}
          </div>}
          {(!desktop || route.configured) && <div className="spark-row">
            <span className="spark-grow spark-subtle">{route.configured && 'Spark 密钥 · '}{model}
              {route.models.length > 1 && ' 等 ' + route.models.length + ' 个模型'}</span>
            {!selected && route.configured && !open &&
              <Button size="sm" variant="outline" disabled={busy} onClick={() => use(model)}>设为默认</Button>}
          </div>}
          {open && <>
            {route.kind !== 'custom' && <small className="spark-subtle">{route.baseUrl}</small>}
            <Editor route={route} selected={model} busy={busy} save={use}
              clear={() => setConfirm(route)} cancel={() => setEditing(undefined)} />
          </>}
        </section>
      })}
      {add ? <section className="spark-stack">
        <h3>添加自定义 API</h3>
        <Editor busy={busy} cancel={state.custom.length ? () => setEditing(undefined) : undefined}
          save={(model, key, baseUrl) => void save({ kind: 'custom', baseUrl: baseUrl!, model, key, ifMatch })} />
      </section> : tab === 'custom' && <Button variant="outline" disabled={busy}
        icon={<IconPlusOutlineRegular />} onClick={() => setEditing('new')}>添加自定义 API</Button>}
      {tab === 'custom' && !launch.go && <section className="spark-row">
        <span className="spark-grow">启动配置 · {launch.model}</span>
        {fromLaunch ? <Tag tone="info">当前默认</Tag> : chooseLaunch}
      </section>}
    </div>
    {confirm && <Modal open title="清除密钥？" className="spark-modal" tone="warning" closeLabel="关闭"
      onClose={() => setConfirm(undefined)}
      description={'将移除 ' + label(confirm) + ' 在 Spark 中保存的密钥。此配置下的模型需重新填写密钥才能使用。'}
      footer={<>
        <Button data-modal-autofocus="" onClick={() => setConfirm(undefined)}>取消</Button>
        <Button variant="primary" className="spark-danger" onClick={() => {
          setConfirm(undefined)
          void request(() => api('clearModelKey', { provider: confirm.provider, ifMatch }, AbortSignal.timeout(15000)), '已清除密钥')
        }}>确认清除</Button>
      </>} />}
  </div>
}
