import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import * as AlertDialog from '@radix-ui/react-alert-dialog'
import type { DesktopAccessState } from '../../../src/shared/studio.ts'
import { accountHandle, handleFormat, pattern } from '../friends/account-handle.ts'
import './login.css'

type Handoff = { attempt: string; controller: AbortController }
type Action = 'login' | 'loginDingTalk' | 'cancelDingTalk' | 'loginMethods' | 'state' | 'resume' | 'logout'
type Status = DesktopAccessState['status'] | 'opening' | 'dingtalk' | 'disconnected'
const disconnected = '无法连接本机工作台，请重试。'

async function post(action: Action, body: object = {}, signal?: AbortSignal) {
  const response = await fetch('/spark/' + action, {
    mode: 'same-origin', credentials: 'same-origin', redirect: 'error', method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'X-Spark-Client': '1' }, body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.message || disconnected)
  return result
}

function SwitchAccount({ submit }: { submit(): void }) {
  return <AlertDialog.Root>
    <AlertDialog.Trigger className="secondary">切换账号</AlertDialog.Trigger>
    <AlertDialog.Portal>
      <AlertDialog.Overlay className="overlay" />
      <AlertDialog.Content className="dialog">
        <AlertDialog.Title>退出当前账号？</AlertDialog.Title>
        <AlertDialog.Description>将清除本机登录，下次需要重新登录。</AlertDialog.Description>
        <div className="actions">
          <AlertDialog.Cancel className="secondary">取消</AlertDialog.Cancel>
          <AlertDialog.Action onClick={submit}>退出并切换</AlertDialog.Action>
        </div>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>
}

function Login() {
  const [status, setStatus] = useState<Status>('opening')
  const [error, setError] = useState('')
  const [provider, setProvider] = useState<'password' | 'dingtalk' | 'unavailable' | 'retrying'>('password')
  const [attempt, setAttempt] = useState(0)
  const [processing, setProcessing] = useState(false)
  const account = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const handoff = useRef<Handoff | null>(null)
  const feedback = useRef<HTMLParagraphElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const form = status === 'signin' || status === 'expired'
  const waiting = status === 'dingtalk'
  const retrying = provider === 'retrying'

  function fail() {
    setStatus('disconnected')
    setError(disconnected)
  }

  async function refresh(automatic = false, message = '') {
    try {
      const { access }: { access: DesktopAccessState } = await post('state')
      if (!access) return location.replace('/')
      if (access.status === 'resume' && automatic) return enter('resume')
      setStatus(access.status)
      setError(message || access.message || '')
    } catch { fail() }
  }

  async function enter(method: 'login' | 'loginDingTalk' | 'resume', body: object = {}) {
    const request = method === 'loginDingTalk' ? { attempt: crypto.randomUUID(), controller: new AbortController() } : null
    handoff.current = request
    if (password.current) password.current.value = ''
    setError('')
    setProcessing(true)
    if (request) setStatus('dingtalk')
    if (method === 'resume') setStatus('opening')
    try {
      await post(method, request ? { attempt: request.attempt } : body, request?.controller.signal)
      if (!request || request === handoff.current) location.replace('/')
    } catch (error) {
      if (request && request !== handoff.current) return
      handoff.current = null
      const message = error instanceof Error && !(error instanceof TypeError) ? error.message : disconnected
      await refresh(false, message)
      setProcessing(false)
    }
  }

  async function changeAccount() {
    setStatus('opening')
    // An offline logout still clears the local account and returns a warning.
    await post('logout').catch(() => {})
    await refresh()
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (processing) return
    void enter('login', { handle: accountHandle(account.current!.value), password: password.current!.value })
  }

  function cancel() {
    const current = handoff.current
    if (!current) return
    handoff.current = null
    current.controller.abort()
    void post('cancelDingTalk', { attempt: current.attempt }, AbortSignal.timeout(3000)).catch(() => {})
    setStatus('signin')
    setProcessing(false)
  }

  useEffect(() => { void refresh(true) }, [])
  useEffect(() => {
    if (!form || processing) return
    const check = new AbortController()
    void post('loginMethods', {}, check.signal).then(methods => {
      if (check.signal.aborted) return
      if (methods.unavailable) setProvider('unavailable')
      else setProvider(methods.dingtalk === true ? 'dingtalk' : 'password')
    }).catch(() => { if (!check.signal.aborted) setProvider('unavailable') })
    return () => check.abort()
  }, [form, processing, attempt])
  useEffect(() => {
    if (waiting) cancelButton.current?.focus()
    else if (error) feedback.current?.focus()
    else if (form && !processing && !password.current?.matches(':focus')) account.current?.focus()
  }, [status, error, processing])
  useEffect(() => {
    function key(event: KeyboardEvent) { if (event.key === 'Escape') cancel() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  return <section className="panel" aria-labelledby="title">
    <div className="brand"><img alt="" width="46" height="46" src="/spark.svg" /><span>Spark Harness</span></div>
    <h1 id="title">{form ? '登录星火' : waiting ? '等待钉钉授权' : status === 'opening' ? '正在打开工作台' : '恢复登录'}</h1>
    <form hidden={!form} onSubmit={submit} onInput={() => setError('')}>
      <label>账号<input ref={account} name="handle" placeholder="输入团队账号" autoComplete="username"
        required pattern={pattern} autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={processing}
        title={handleFormat} onInput={({ currentTarget: field }) => {
          field.setCustomValidity(field.validity.patternMismatch ? handleFormat : '')
        }} /></label>
      <label>密码<input ref={password} type="password" name="password" placeholder="输入密码"
        required minLength={8} maxLength={256} disabled={processing} autoComplete="current-password" /></label>
      {form && error && <p role="alert" ref={feedback} tabIndex={-1}>{error}</p>}
      <button className="submit" type="submit" disabled={processing} aria-busy={processing}>
        {processing ? '正在登录…' : '登录'}</button>
      {provider === 'dingtalk' && <button type="button" disabled={processing} className="secondary" onClick={() => void enter('loginDingTalk')}>
        钉钉一键登录</button>}
      {provider === 'unavailable' || retrying ? <>
        <button type="button" className="secondary" disabled={processing || retrying} aria-busy={retrying}
          onClick={() => {
            setProvider('retrying')
            setAttempt(n => n + 1)
          }}>重试获取登录方式</button>
        <small role="status">{retrying ? '正在获取登录方式…' : '暂时无法获取登录方式，请检查网络。'}</small>
      </> : <small>没有账号？请联系管理员开通或配置团队。</small>}
    </form>
    {waiting ? <div className="progress">
      <p role="status">请在系统浏览器中完成授权，5 分钟内有效。</p>
      <button className="secondary" ref={cancelButton} onClick={cancel}>取消登录</button>
    </div> : status === 'opening' ? <div role="status" className="loading" aria-label="正在连接" /> : !form &&
      <div className="progress">
        {error && <p role="alert" tabIndex={-1} ref={feedback}>{error}</p>}
        <button onClick={() => status === 'disconnected' ? location.replace('/') : void enter('resume')}>重试</button>
        {status !== 'disconnected' && <SwitchAccount submit={() => void changeAccount()} />}
      </div>}
  </section>
}

createRoot(document.getElementById('entry')!).render(<Login />)
