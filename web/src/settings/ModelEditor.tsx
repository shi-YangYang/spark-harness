import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelApiChange, ModelTarget } from '../../../src/shared/studio.ts'
import { useModelCheck } from './useModelCheck.ts'

export type ModelSource = {
  kind: ModelTarget['kind']
  provider: string
  configured: boolean
  models: string[]
  baseUrl?: string
  source?: string
  selected?: string
}
export type EditorProps = {
  route?: ModelSource
  ifMatch: string
  mode?: 'edit' | 'pick'
  busy: boolean
  pick?: () => void
  conflict: (message: string) => void
  save: (change: ModelApiChange) => void
  cancel: () => void
  clear?: () => void
  renderActions?: (filled: boolean) => ReactNode
}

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

/** Only an explicit submit can change the default. Passwords stay in this editor;
 * existing keys are resolved exclusively by the host, never echoed to a field. */
export function ModelEditor({ route, ifMatch, mode, busy, pick, conflict, save, cancel, clear, renderActions }: EditorProps) {
  const [address, setAddress] = useState('')
  const [keyCleared, setKeyCleared] = useState(false)
  const [hasKey, setHasKey] = useState(false)
  const initial = route?.selected ?? route?.models[0] ?? ''
  const [choice, setChoice] = useState(initial)
  const [typed, setTyped] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const addressInput = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const hint = useId()
  const fee = useId()
  const probe = useModelCheck(conflict)
  const base = !route && chatBaseAddress(address)
  const configured = route?.configured
  const ids = probe.models?.length ? probe.models : route?.models
  const model = choice || typed.trim()
  const pending = busy || !!probe.pending
  const ready = !pending && !base && (!!route || !!address.trim()) && (configured || hasKey)
  const editing = mode === 'edit'
  const showPicker = !!mode
  const canSelect = model !== route?.selected
  const unverified = !!model && route && route.kind !== 'custom' && !route.models.includes(model) &&
    !probe.models?.includes(model) && probe.notice?.tested !== model
  const showTestHint = !!unverified && !probe.notice
  const launch = route?.kind === 'launch'

  function resetConnection() {
    probe.reset()
    if (choice && !route?.models.includes(choice)) setChoice(initial)
  }
  function changeAddress(next: string) {
    resetConnection()
    if (password.current?.value) setKeyCleared(true)
    setHasKey(false)
    setAddress(next)
  }
  function target(): ModelTarget {
    if (launch) return { kind: 'launch' }
    const key = password.current?.value.trim() || undefined
    return !route || route.kind === 'custom'
      ? { kind: 'custom', key, baseUrl: route?.baseUrl ?? address.trim() }
      : { kind: route.kind, key }
  }
  async function listModels() {
    if (!showPicker) pick?.()
    const models = await probe.check({ action: 'list', ifMatch, target: target() })
    // Only seed a blank draft; fetching is never a change to the saved selection.
    if (!model && models?.length) setChoice(models[0])
  }
  useEffect(() => {
    if (showPicker || probe.notice) form.current?.scrollIntoView({ block: 'nearest' })
  }, [showPicker, !!choice, showTestHint, probe.notice])

  const editor = <form ref={form} className={editing ? 'spark-api-editor spark-stack' : 'spark-api-model spark-stack'}
    autoComplete="off" onSubmit={event => {
      event.preventDefault()
      if (!ready || !model || unverified || !editing && !canSelect) return
      const endpoint = target()
      if (password.current?.value) {
        password.current.value = ''
        setHasKey(false)
        // A failed write must not leave a hidden selection from a discarded key.
        if (choice && !route?.models.includes(choice)) { setTyped(choice); setChoice('') }
        probe.reset()
      }
      save({ ...endpoint, model, ifMatch })
    }}>
    {!route && <>
      <label>API 地址
        <Input ref={addressInput} type="url" required autoFocus value={address} disabled={busy} maxLength={2048}
          aria-describedby={hint} aria-invalid={!!base}
          autoCapitalize="none" spellCheck={false} placeholder="输入服务商提供的基础地址"
          onChange={event => changeAddress(event.currentTarget.value)} />
      </label>
      <div className="spark-row spark-api-hint">
        <small id={hint} role="status" className="spark-subtle">
          {base ? '请移除 /chat/completions，发送时会自动补上。' : '使用 OpenAI 兼容基础地址，远程服务需使用 HTTPS。'}
          {keyCleared && <strong>地址已更改，密钥已清空，请重新填写。</strong>}
        </small>
        {base && <Button size="sm" variant="outline" type="button" disabled={busy} onClick={() => {
          changeAddress(base)
          addressInput.current?.focus()
        }}>使用基础地址</Button>}
      </div>
    </>}
    {showPicker && (!!ids?.length || !!choice) && <label>模型
      <select autoFocus={editing && !!route} value={choice} disabled={busy}
        onChange={event => { probe.reset(true); setChoice(event.currentTarget.value); setTyped('') }}>
        {choice && !ids?.includes(choice) && <option value={choice}>{choice}（原选择）</option>}
        {ids?.map(id => <option key={id}>{id}</option>)}
        <option value="">手动输入模型 ID</option>
      </select>
    </label>}
    {showPicker && !choice && <label>模型 ID
      <Input name="model" value={typed} required maxLength={256} disabled={busy} autoCapitalize="none" spellCheck={false}
        placeholder="输入服务商提供的模型 ID" onChange={event => { probe.reset(true); setTyped(event.currentTarget.value) }} />
    </label>}
    {editing && !launch && <label>API 密钥
      <Input key={address} ref={password} type="password" required={!configured} maxLength={8192} disabled={busy}
        onChange={event => {
          resetConnection()
          setHasKey(!!event.currentTarget.value.trim())
          setKeyCleared(false)
        }}
        autoComplete="off" autoCapitalize="none" spellCheck={false}
        placeholder={configured ? '留空保留此地址的密钥' : '输入此服务的独立密钥'} />
    </label>}
    <div className="spark-row spark-api-checks">
      <Button size="sm" variant="outline" type="button" disabled={!ready}
        onClick={() => void listModels()}>
        {probe.pending === 'list' ? '获取中…' : '获取模型'}
      </Button>
      <Button size="sm" variant="outline" type="button" disabled={!ready || !model} aria-describedby={fee}
        onClick={() => void probe.check({ action: 'test', model, ifMatch, target: target() })}>
        {probe.pending === 'test' ? '测试中…' : '测试连通性'}
      </Button>
      <small className="spark-subtle" id={fee}>测试发一次短请求，可能产生少量费用</small>
      {!showPicker && !route?.selected &&
        <Button type="submit" size="sm" variant="outline" disabled={pending}>设为默认</Button>}
    </div>
    {probe.notice && <div className="spark-api-feedback" role={probe.notice.error ? 'alert' : 'status'}>
      {probe.notice.text}
    </div>}
    {showTestHint && <small className="spark-subtle">请先测试手动输入的模型</small>}
    {showPicker && <div className="spark-row spark-api-actions">
      {editing && configured && !launch &&
        <Button className="spark-api-clear" type="button" size="sm" disabled={pending} onClick={clear}>清除密钥</Button>}
      <Button type="button" disabled={busy} onClick={() => {
        if (!editing) { probe.reset(); setChoice(initial); setTyped('') }
        cancel()
      }}>取消</Button>
      {(editing || canSelect) && <Button type="submit" variant="primary" disabled={!ready || !model || !!unverified}>
        {editing ? '保存并设为默认' : '设为默认'}
      </Button>}
    </div>}
  </form>
  return <>{editor}{renderActions?.(!!(address || model || hasKey))}</>
}
