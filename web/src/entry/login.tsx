import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import * as AlertDialog from '@radix-ui/react-alert-dialog'
import type { DesktopAccessState } from '../../../src/shared/studio.ts'
import { accountHandle, advanceToPassword, handleFormat, pattern } from '../friends/account-handle.ts'
import { serviceMessage } from '../service-message.ts'
import './login.css'

type Handoff = { attempt: string; controller: AbortController }
type Action = 'login' | 'loginDingTalk' | 'cancelDingTalk' | 'loginMethods' | 'state' | 'resume' | 'logout'
type Status = DesktopAccessState['status'] | 'opening' | 'dingtalk' | 'disconnected'
const disconnected = '无法连接本机工作台，请重试。'

class LoginError extends Error {
  readonly code: string
  constructor(result: { code: string; message: unknown }) {
    super(serviceMessage(result.message, '登录未完成，请稍后重试。'))
    this.code = result.code
  }
}

async function post(action: Action, body: object = {}, signal?: AbortSignal) {
  const response = await fetch('/spark/' + action, {
    mode: 'same-origin', credentials: 'same-origin', redirect: 'error', method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'X-Spark-Client': '1' }, body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw new LoginError(result)
  return result
}

type Provider = 'password' | 'dingtalk' | 'unavailable'
const firstRetry = 30_000
const refreshInterval = 120_000

// Preserve the cooldown across focus changes and failed sign-ins. This hook can only read options.
function useLoginMethods(active: boolean) {
  const [provider, setProvider] = useState<Provider>('password')
  const schedule = useRef({ due: 0, retry: firstRetry })
  useEffect(() => {
    if (!active) return
    const timing = schedule.current
    let pending: AbortController | undefined
    let timer: number | undefined
    function pause() {
      window.clearTimeout(timer)
      timer = undefined
      pending?.abort()
      pending = undefined
    }
    async function read() {
      const controller = new AbortController()
      pending = controller
      timing.due = performance.now() + timing.retry
      let next: Provider = 'unavailable'
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
        const methods = await post('loginMethods', {}, signal)
        if (!methods.unavailable && typeof methods.dingtalk === 'boolean') {
          next = methods.dingtalk ? 'dingtalk' : 'password'
        }
      } catch { /* Keep password sign-in available. */ }
      if (controller.signal.aborted) return
      pending = undefined
      setProvider(next)
      timing.due = performance.now() + (next === 'unavailable' ? timing.retry : refreshInterval)
      timing.retry = next === 'unavailable' ? Math.min(refreshInterval, timing.retry * 2) : firstRetry
      scheduleRead()
    }
    function scheduleRead() {
      if (document.hidden) return pause()
      if (pending || timer !== undefined) return
      const wait = Math.ceil(timing.due - performance.now())
      if (wait <= 0) void read()
      else timer = window.setTimeout(() => {
        timer = undefined
        scheduleRead()
      }, wait)
    }
    scheduleRead()
    document.addEventListener('visibilitychange', scheduleRead)
    return () => {
      document.removeEventListener('visibilitychange', scheduleRead)
      pause()
    }
  }, [active])
  return { provider, disableDingTalk: () => setProvider('password') }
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
  const [retryPassword, setRetryPassword] = useState(false)
  const [processing, setProcessing] = useState(false)
  const account = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const handoff = useRef<Handoff | null>(null)
  const feedback = useRef<HTMLParagraphElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const form = status === 'signin' || status === 'expired'
  const waiting = status === 'dingtalk'
  const { provider, disableDingTalk } = useLoginMethods(form && !processing)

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
      setError(message || (access.message ? serviceMessage(access.message, disconnected) : ''))
    } catch { fail() }
  }

  async function enter(method: 'login' | 'loginDingTalk' | 'resume', body: object = {}) {
    const request = method === 'loginDingTalk' ? { attempt: crypto.randomUUID(), controller: new AbortController() } : null
    handoff.current = request
    if (password.current) password.current.value = ''
    setError('')
    setRetryPassword(false)
    setProcessing(true)
    if (request) setStatus('dingtalk')
    if (method === 'resume') setStatus('opening')
    try {
      await post(method, request ? { attempt: request.attempt } : body, request?.controller.signal)
      if (!request || request === handoff.current) location.replace('/')
    } catch (error) {
      if (request && request !== handoff.current) return
      handoff.current = null
      if (error instanceof LoginError && error.code === 'dingtalk_disabled') disableDingTalk()
      setRetryPassword(method === 'login' && error instanceof LoginError && error.code === 'credentials')
      const message = error instanceof LoginError ? error.message : disconnected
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
    if (waiting) cancelButton.current?.focus()
    else if (!processing && form && error && retryPassword) {
      password.current?.focus()
      feedback.current?.scrollIntoView({ block: 'nearest' })
    } else if (!processing && error) feedback.current?.focus()
    else if (form && !processing && !password.current?.matches(':focus')) account.current?.focus()
  }, [status, error, processing, retryPassword])
  useEffect(() => {
    function key(event: KeyboardEvent) { if (event.key === 'Escape') cancel() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  return <section className="panel" aria-labelledby="title">
    <div className="brand"><img alt="" width="46" height="46" src="/spark.svg" /><span>Spark Harness</span></div>
    <h1 id="title">{form ? '登录 Spark' : waiting ? '等待钉钉授权' : status === 'opening' ? '正在打开工作台' : '恢复登录'}</h1>
    <form hidden={!form} onSubmit={submit} onInput={() => setError('')}>
      <label>账号<input ref={account} name="handle" placeholder="输入账号" autoComplete="username"
        enterKeyHint="next" onKeyDown={event => advanceToPassword(event, password.current)}
        required pattern={pattern} autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={processing}
        title={handleFormat} onInput={({ currentTarget: field }) => {
          field.setCustomValidity(field.validity.patternMismatch ? handleFormat : '')
        }} /></label>
      <label>密码<input ref={password} type="password" name="password" placeholder="输入密码"
        aria-describedby={error && retryPassword ? 'login-error' : undefined}
        required minLength={8} maxLength={256} disabled={processing} autoComplete="current-password" /></label>
      {form && error && <p id="login-error" role="alert" ref={feedback} tabIndex={-1}>{error}</p>}
      <button className="submit" type="submit" disabled={processing} aria-busy={processing}>
        {processing ? '正在登录…' : '登录'}</button>
      {provider === 'dingtalk' && <button type="button" disabled={processing} className="secondary" onClick={() => void enter('loginDingTalk')}>
        钉钉一键登录</button>}
      {provider === 'unavailable' && !processing && !error
        ? <small role="status">暂时无法获取登录方式，请检查网络。</small>
        : <small>没有账号？请联系管理员开通。</small>}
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
