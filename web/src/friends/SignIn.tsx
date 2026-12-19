import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  Button, IconCloseOutlineRegular, IconGlobeOutlineRegular, IconUsersOutlineRegular, Input, Modal, StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { accountHandle, HandleInput } from './AccountFields.tsx'
import { advanceToPassword } from './account-handle.ts'
import { api, ApiError, describe } from '../team.ts'

type SignInProps = { relay: string; connection: ReactNode }
type Handoff = { attempt: string; controller: AbortController }

export function SignIn(props: SignInProps) {
  const [open, setOpen] = useState(true)
  if (open) return <SignInDialog {...props} onClose={() => setOpen(false)} />
  return <div className="spark-signin-entry spark-stack spark-scroll">
    <IconUsersOutlineRegular size={32} />
    <h1>好友</h1>
    <span className="spark-subtle">登录后，与已向你开放的好友 Agent 聊天。</span>
    {props.connection}
    <Button variant="primary" onClick={() => setOpen(true)}>登录 Spark</Button>
  </div>
}

function cancelHandoff({ attempt, controller }: Handoff) {
  controller.abort()
  // Closing the request also ends the handoff if the explicit cancel cannot arrive.
  void api('cancelDingTalk', { attempt }, AbortSignal.timeout(3000)).catch(() => {})
}

export function SignInDialog({ relay, connection, onClose }: SignInProps & { onClose: () => void }) {
  const [enabled, setEnabled] = useState(false)
  const [developmentHandle, setDevelopmentHandle] = useState<string>()
  const [enteredHandle, setEnteredHandle] = useState('')
  const [busy, setBusy] = useState<'password' | 'dingtalk'>()
  const [error, setError] = useState<{ message: string; retryPassword?: boolean }>()
  const errorId = useId()
  const account = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const handoff = useRef<Handoff | null>(null)
  const waiting = busy === 'dingtalk'

  useEffect(() => {
    if (waiting) return
    const check = new AbortController()
    void api('loginMethods', {}, check.signal).then(methods => {
      if (check.signal.aborted) return
      setEnabled(methods.dingtalk === true)
      setDevelopmentHandle(methods.developmentHandle)
    }).catch(() => {
      if (check.signal.aborted) return
      setEnabled(false)
      setDevelopmentHandle(undefined)
    })
    return () => check.abort()
  }, [relay, waiting])

  useEffect(() => () => {
    if (handoff.current) cancelHandoff(handoff.current)
    handoff.current = null
  }, [])

  useEffect(() => {
    if (waiting) cancelButton.current?.focus()
    else if (error?.retryPassword) {
      password.current?.focus()
      feedback.current?.scrollIntoView({ block: 'nearest' })
    } else if (error) {
      feedback.current?.focus({ preventScroll: true })
      feedback.current?.scrollIntoView({ block: 'start' })
    } else if (!busy && !password.current?.matches(':focus')) account.current?.focus()
  }, [busy, error, waiting])

  function close() {
    if (busy !== 'password') onClose()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const handle = accountHandle(String(data.get('handle')))
    if (password.current) password.current.value = ''
    setBusy('password')
    setError(undefined)
    try { await api('login', { handle, password: String(data.get('password')) }) }
    catch (error) {
      setError({ message: describe(error), retryPassword: error instanceof ApiError && error.code === 'credentials' })
    } finally { setBusy(undefined) }
  }

  async function signInWithDingTalk() {
    if (!enabled || busy || handoff.current) return
    const request = { attempt: crypto.randomUUID(), controller: new AbortController() }
    handoff.current = request
    if (password.current) password.current.value = ''
    setBusy('dingtalk')
    setError(undefined)
    try {
      await api('loginDingTalk', { attempt: request.attempt }, request.controller.signal)
    } catch (error) {
      if (handoff.current !== request) return
      if (error instanceof ApiError && error.code === 'dingtalk_disabled') setEnabled(false)
      setError({ message: describe(error) })
    } finally {
      if (handoff.current === request) {
        handoff.current = null
        setBusy(undefined)
      }
    }
  }

  function cancel() {
    if (handoff.current) cancelHandoff(handoff.current)
    handoff.current = null
    setBusy(undefined)
  }

  return <Modal open headless title="登录 Spark" onClose={close} className="spark-modal spark-signin-dialog">
    <header className="spark-row">
      <img src="/spark.svg" width={44} height={44} alt="" />
      <h2>登录 Spark</h2>
      <Button aria-label="关闭" disabled={busy === 'password'} onClick={close}><IconCloseOutlineRegular size={16} /></Button>
    </header>
    <form className="spark-signin spark-stack spark-scroll" onSubmit={submit} onInput={() => setError(undefined)}>
      {connection}
      <label hidden={waiting}>账号<HandleInput name="handle" ref={account} disabled={!!busy} autoComplete="username"
        enterKeyHint="next" onKeyDown={event => advanceToPassword(event, password.current)}
        onChange={event => setEnteredHandle(accountHandle(event.target.value))} placeholder="输入账号" /></label>
      <label hidden={waiting}>密码<Input name="password" ref={password} type="password"
        aria-describedby={error?.retryPassword ? errorId : undefined}
        minLength={enteredHandle === developmentHandle ? 3 : 8} maxLength={256}
        required disabled={!!busy} autoComplete="current-password" placeholder="输入密码" /></label>
      {error && <div id={errorId} ref={feedback} tabIndex={-1} role="alert" className="spark-error">{error.message}</div>}
      <div className="spark-stack spark-signin-actions">
        {waiting ? <>
          <div className="spark-dingtalk-status" role="status">
            <strong><StateDot state="ongoing" />等待钉钉授权</strong>
            请在系统浏览器中完成授权，5 分钟内有效。
          </div>
          <Button type="button" ref={cancelButton} variant="outline" onClick={cancel}>取消登录</Button>
        </> : <>
          <Button type="submit" variant="primary" disabled={!!busy} aria-busy={!!busy}>
            {busy && <StateDot state="ongoing" />}登录
          </Button>
          {enabled && <>
            <span className="spark-signin-divider" aria-hidden="true">或</span>
            <Button type="button" className="spark-dingtalk" variant="outline" disabled={!!busy}
              title="在系统浏览器中授权" onClick={signInWithDingTalk}><IconGlobeOutlineRegular size={19} />钉钉一键登录</Button>
          </>}
        </>}
      </div>
    </form>
  </Modal>
}
