import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  Button, IconCloseOutlineRegular, IconUsersOutlineRegular, Input, Modal, StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { api, describe } from './team.ts'

type SignInProps = { relay: string; connection: ReactNode }

export function SignIn(props: SignInProps) {
  const [open, setOpen] = useState(true)
  if (open) return <SignInDialog {...props} onClose={() => setOpen(false)} />
  return <div className="spark-signin-entry spark-stack spark-scroll">
    <IconUsersOutlineRegular size={32} />
    <h1>好友</h1>
    <span className="spark-subtle">与好友聊天，或向已授权的 Agent 交办任务。</span>
    {props.connection}
    <Button variant="primary" onClick={() => setOpen(true)}>登录团队</Button>
  </div>
}

export function SignInDialog({ relay, connection, onClose }: SignInProps & { onClose: () => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const account = useRef<HTMLInputElement>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const register = mode === 'register'
  const title = register ? '创建团队账号' : '登录团队'

  useEffect(() => {
    feedback.current?.focus({ preventScroll: true })
    // Keep the actions immediately below the error in view on short screens.
    feedback.current?.scrollIntoView({ block: 'start' })
  }, [error])
  function close() {
    if (!busy) onClose()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const handle = String(data.get('handle')).trim().toLowerCase()
    const password = String(data.get('password'))
    setBusy(true)
    setError('')
    try {
      if (register) {
        await api('register', { handle, password, displayName: String(data.get('displayName')).trim(),
          invite: String(data.get('invite')) })
      } else await api('login', { handle, password })
    } catch (error) {
      setError(describe(error))
    } finally { setBusy(false) }
  }

  return <Modal open headless title={title} onClose={close} className="spark-modal spark-signin-dialog">
    <header className="spark-row">
      <img src="/spark.svg" width={44} height={44} alt="" />
      <h2>{title}</h2>
      <Button aria-label="关闭" disabled={busy} onClick={close}><IconCloseOutlineRegular size={16} /></Button>
    </header>
    <form className="spark-signin spark-stack spark-scroll" onSubmit={submit} onInput={() => setError('')}>
      <small className="spark-subtle">团队中转 · <bdi dir="ltr">{relay}</bdi></small>
      {connection}
      <label>账号<Input name="handle" ref={account} data-modal-autofocus required disabled={busy}
        minLength={3} maxLength={32} pattern="[a-zA-Z0-9_\-]{3,32}" autoCapitalize="none" autoCorrect="off"
        autoComplete="username" placeholder={register ? '3–32 位字母、数字、_ 或 -' : '输入团队账号'} /></label>
      {register && <label>昵称<Input name="displayName" required disabled={busy} maxLength={48}
        autoComplete="nickname" placeholder="好友看到的名字" /></label>}
      <label key={mode}>密码<Input name="password" type="password" minLength={8} maxLength={256} required
        disabled={busy} autoComplete={register ? 'new-password' : 'current-password'}
        placeholder={register ? '至少 8 个字符' : '输入密码'} /></label>
      {register && <label>邀请码<Input name="invite" type="password" maxLength={256} autoComplete="off"
        disabled={busy} placeholder="未设置时可留空" /></label>}
      {error && <div ref={feedback} tabIndex={-1} role="alert" className="spark-error">{error}</div>}
      <div className="spark-stack spark-signin-actions">
        <Button type="submit" variant="primary" disabled={busy} aria-busy={busy}>
          {busy && <StateDot state="ongoing" />}{register ? '注册并登录' : '登录'}
        </Button>
        <div className="spark-row">
          <span>{register ? '已有账号？' : '还没有账号？'}</span>
          <Button disabled={busy} onClick={() => {
            setError('')
            setMode(register ? 'login' : 'register')
            account.current?.focus()
          }}>{register ? '返回登录' : '注册账号'}</Button>
        </div>
      </div>
    </form>
  </Modal>
}
