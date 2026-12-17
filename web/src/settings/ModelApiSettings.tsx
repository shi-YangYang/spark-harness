import { useEffect, useId, useRef, useState } from 'react'
import {
  Button, IconPlusOutlineRegular, IconRefreshOutlineRegular, Input, Modal, SegmentedControl, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelApiChange, ModelApiState, ModelEndpoint } from '../../../src/shared/studio.ts'
import { api, describe } from '../team.ts'

const tabs = [
  { value: 'subscriptions', label: '订阅' }, { value: 'custom', label: '自定义 API' },
] as const
const label = (route: ModelEndpoint) => route.kind === 'custom' ? route.baseUrl
  : route.kind === 'go' ? 'OpenCode Go' : 'DeepSeek 官方 API'

// Suggest only a literal suffix removal. Do not serialize the parsed URL:
// the user must be able to review the exact host and prefix before saving.
function chatBaseAddress(input: string) {
  const address = input.trim()
  const suffix = /\/chat\/completions\/?$/.exec(address)
  if (!suffix) return
  const base = address.slice(0, suffix.index)
  if (!/^https?:\/\/[^/@?#\\\s]+(?:\/[^?#\\\s]*)?$/i.test(base)) return
  let url: URL
  try { url = new URL(base) } catch { return }
  if (url.protocol === 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return base
}

// Switching from the inspection removes its button. Keep an existing nav focus.
function focusApiTitle(title: HTMLHeadingElement | null) {
  if (document.activeElement === document.body) title?.focus()
}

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
  const [keyCleared, setKeyCleared] = useState(false)
  const [choice, setChoice] = useState(selected ?? route?.models[0] ?? '')
  const form = useRef<HTMLFormElement>(null)
  const addressInput = useRef<HTMLInputElement>(null)
  const hint = useId()
  const password = useRef<HTMLInputElement>(null)
  const base = !route && chatBaseAddress(address)
  const configured = route?.configured
  const enteringModel = !choice
  function changeAddress(next: string) {
    if (password.current?.value) setKeyCleared(true)
    setAddress(next)
  }
  useEffect(() => { form.current?.scrollIntoView({ block: 'nearest' }) }, [enteringModel])
  return <form ref={form} className="spark-api-editor spark-stack" autoComplete="off" onSubmit={event => {
    event.preventDefault()
    if (busy || base) return
    const key = password.current!
    const entered = key.value.trim()
    key.value = ''
    const model = choice || String(new FormData(event.currentTarget).get('model')).trim()
    save(model, entered || undefined, address.trim())
  }}>
    {!route && <>
      <label>API 地址
        <Input ref={addressInput} type="url" required autoFocus={!!cancel} value={address} disabled={busy} maxLength={2048}
          aria-describedby={hint} aria-invalid={!!base}
          autoCapitalize="none" spellCheck={false} placeholder="https://example.com/v1"
          onChange={event => changeAddress(event.currentTarget.value)} />
      </label>
      <div className="spark-row spark-api-hint">
        <small id={hint} role="status" className="spark-subtle">
          {base ? '请移除 /chat/completions，发送时会自动补上。'
            : '仅填可信的 OpenAI 兼容地址，不含 /chat/completions。远程须用 HTTPS。'}
          {keyCleared && <strong>地址已更改，密钥已清空，请重新填写。</strong>}
        </small>
        {base && <Button size="sm" variant="outline" type="button" disabled={busy} onClick={() => {
          changeAddress(base)
          addressInput.current?.focus()
        }}>使用基础地址</Button>}
      </div>
    </>}
    {route && <label>模型
      <select autoFocus value={choice} disabled={busy} onChange={event => setChoice(event.currentTarget.value)}>
        {route.models.map(model => <option key={model}>{model}</option>)}
        {route.kind === 'custom' && <option value="">添加模型…</option>}
      </select>
    </label>}
    {enteringModel && <label>模型 ID
      <Input name="model" required maxLength={256} disabled={busy} autoCapitalize="none" spellCheck={false}
        placeholder="输入服务商提供的模型 ID" />
    </label>}
    <label>API 密钥
      <Input key={address} ref={password} type="password" required={!configured} maxLength={8192} disabled={busy}
        onChange={() => { if (keyCleared) setKeyCleared(false) }}
        autoComplete="off" autoCapitalize="none" spellCheck={false}
        placeholder={configured ? '留空保留此地址的密钥' : '输入此服务的独立密钥'} />
    </label>
    <div className="spark-row spark-api-actions">
      {configured && <Button className="spark-api-clear" type="button" size="sm" disabled={busy} onClick={clear}>清除密钥</Button>}
      {cancel && <Button type="button" disabled={busy} onClick={cancel}>取消</Button>}
      <Button type="submit" variant="primary" disabled={busy || !!base}>保存并设为默认</Button>
    </div>
  </form>
}

type Feedback = { kind: 'pending' | 'issue' | 'notice'; text: string; target?: string }

export function ModelApiSettings() {
  const id = useId()
  const [tab, setTab] = useState<typeof tabs[number]['value']>('subscriptions')
  const [state, setState] = useState<ModelApiState>()
  const [feedback, setFeedback] = useState<Feedback>()
  const busy = feedback?.kind === 'pending'
  const [editing, setEditing] = useState<string>()
  const [returnFocus, setReturnFocus] = useState<string>()
  const [confirm, setConfirm] = useState<ModelEndpoint>()
  const message = useRef<HTMLDivElement>(null)

  function edit(next?: string, restore?: string) {
    setEditing(next)
    setReturnFocus(restore)
    setFeedback(undefined)
  }

  async function request(task: () => Promise<ModelApiState>, pending: string, notice: string, target?: string) {
    setFeedback({ kind: 'pending', text: pending, target })
    try {
      setState(await task())
      setEditing(undefined)
      setFeedback(notice ? { kind: 'notice', text: notice } : undefined)
    } catch (error) {
      setFeedback({ kind: 'issue', text: describe(error), target })
    }
  }
  const refresh = () => request(() => api('modelApi', {}, AbortSignal.timeout(10000)),
    '正在读取 API 设置…', state ? '已刷新' : '')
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
  if (!state) return <div className="spark-api spark-stack"><h2>API</h2>{status}</div>

  const { launch, current, revision: ifMatch } = state
  const fromLaunch = current.provider === launch.provider && current.model === launch.model
  const available = !launch.go || launch.source !== 'missing'
  const source = launch.source === 'dsh' ? '本机 DSH' : '环境变量'
  const active = [...state.subscriptions, ...state.custom].find(row => row.provider === current.provider)
  const missing = fromLaunch ? !available : active && !active.configured
  const fallback = current.provider === launch.provider && !fromLaunch
  const name = fromLaunch ? (launch.go ? 'OpenCode Go · ' + source : '启动配置')
    : active ? label(active) : '模型设置'
  const save = (input: ModelApiChange, target?: string) => request(
    () => api('saveModelApi', input, AbortSignal.timeout(15000)), '正在保存…', '已设为默认', target,
  )
  const chooseLaunch = <Button variant="outline" size="sm" disabled={busy}
    onClick={() => void save({ kind: 'launch', ifMatch })}>使用{source}</Button>
  const add = tab === 'custom' && (!state.custom.length || editing === 'new')
  const cancel = () => edit(undefined, editing)
  return <div className="spark-api spark-stack">
    <div>
      <div className="spark-row">
        <h2 ref={focusApiTitle} tabIndex={-1} className="spark-grow">API</h2>
        <Button size="sm" icon={<IconRefreshOutlineRegular />} disabled={busy} onClick={refresh}>刷新</Button>
      </div>
      <div className="spark-api-default">默认模型：{missing || fallback ? '未配置' : current.model}</div>
      <div className="spark-subtle">{fallback ? '启动模型已更改，请重新选择'
        : missing ? '请配置订阅或自定义 API。' : `${name} · 用于新会话和之后的好友任务。`}</div>
    </div>
    <SegmentedControl id={id} label="API 类型" options={tabs} value={tab} disabled={busy}
      onChange={next => { setTab(next); edit() }} />
    {!feedback?.target && status}
    <div className="spark-stack" role="tabpanel" id={id + '-' + tab + '-panel'} aria-labelledby={id + '-' + tab}>
      {state[tab].map(route => {
        const selected = current.provider === route.provider && route.models.includes(current.model)
        const desktop = route.kind === 'go' && launch.go && available
        const open = editing === route.provider
        const configure = route.configured ? '管理' : desktop ? '另设密钥' : '配置'
        const model = selected ? current.model : route.models[0]
        const use = (model: string, key?: string) => void save(route.kind === 'custom'
          ? { kind: 'custom', baseUrl: route.baseUrl, model, key, ifMatch }
          : { kind: route.kind, model, key, ifMatch }, route.provider)
        return <section key={route.provider} aria-label={label(route)} className="spark-stack">
          <div className="spark-row">
            <div className="spark-row spark-grow spark-api-title">
              <h3>{label(route)}</h3>
              {(selected && route.configured || desktop && fromLaunch) && <Tag tone="info">当前默认</Tag>}
              {!route.configured && !desktop && <Tag tone="warning">缺少密钥</Tag>}
            </div>
            {!open && <Button size="sm" variant="outline" disabled={busy}
              autoFocus={returnFocus === route.provider} onClick={() => edit(route.provider)}>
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
          {feedback?.target === route.provider && status}
          {open && <>
            {route.kind !== 'custom' && <small className="spark-subtle">{route.baseUrl}</small>}
            <Editor route={route} selected={model} busy={busy} save={use}
              clear={() => setConfirm(route)} cancel={cancel} />
          </>}
        </section>
      })}
      {add ? <section className="spark-stack">
        <h3>添加自定义 API</h3>
        {feedback?.target === 'new' && status}
        <Editor busy={busy} cancel={state.custom.length ? cancel : undefined}
          save={(model, key, baseUrl) => void save({ kind: 'custom', baseUrl: baseUrl!, model, key, ifMatch }, 'new')} />
      </section> : tab === 'custom' && <Button variant="outline" disabled={busy}
        icon={<IconPlusOutlineRegular />} autoFocus={returnFocus === 'new'} onClick={() => edit('new')}>添加自定义 API</Button>}
      {tab === 'custom' && !launch.go && <section className="spark-row">
        <span className="spark-grow">启动配置 · {launch.model}</span>
        {fromLaunch ? <Tag tone="info">当前默认</Tag> : chooseLaunch}
      </section>}
    </div>
    {confirm && <Modal open title="清除密钥？" className="spark-modal spark-api-confirm" contentClassName="spark-scroll"
      tone="warning" closeLabel="关闭"
      onClose={() => setConfirm(undefined)}
      footer={<>
        <Button data-modal-autofocus="" onClick={() => setConfirm(undefined)}>取消</Button>
        <Button variant="primary" className="spark-danger" onClick={() => {
          setConfirm(undefined)
          void request(() => api('clearModelKey', { provider: confirm.provider, ifMatch }, AbortSignal.timeout(15000)),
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
