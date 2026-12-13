import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  Button, IconCloseOutlineRegular, IconUsersOutlineRegular, Input, Modal, StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { api, describe } from './team.ts'

export function SignIn({ relay, connection }: { relay: string; connection: ReactNode }) {
  const [mode, setMode] = useState<'login' | 'register' | 'closed'>('login')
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
    if (busy) return
    setError('')
    setMode('closed')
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

  if (mode === 'closed') return <div className="spark-page">
    <div className="spark-signin-entry spark-stack">
      <IconUsersOutlineRegular size={32} />
      <h1>好友</h1>
      <span className="spark-subtle">登录后，与好友和他们的助手聊天。</span>
      {connection}
      <Button variant="primary" onClick={() => setMode('login')}>登录团队</Button>
    </div>
  </div>

  return <Modal open headless title={title} onClose={close} className="spark-modal spark-signin-dialog">
    <header className="spark-row">
      <img src="/spark.svg" width={26} height={26} alt="" />
      <h2 className="spark-grow">{title}</h2>
      <Button aria-label="关闭" disabled={busy} onClick={close}><IconCloseOutlineRegular size={16} /></Button>
    </header>
    <form className="spark-signin spark-stack spark-scroll" onSubmit={submit} onInput={() => setError('')}>
      <small className="spark-subtle">团队中转 · {relay}</small>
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
      <div className="spark-row spark-signin-actions">
        <Button disabled={busy} onClick={() => {
          setError('')
          setMode(register ? 'login' : 'register')
          account.current?.focus()
        }}>{register ? '返回登录' : '注册账号'}</Button>
        <Button type="submit" variant="primary" disabled={busy} aria-busy={busy}>
          {busy && <StateDot state="ongoing" />}{register ? '注册并登录' : '登录'}
        </Button>
      </div>
    </form>
  </Modal>
}
