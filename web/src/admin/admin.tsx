import './admin.css'
import './console.css'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { BundleState } from '../../../src/relay/release-bundle.ts'
import { type AccountQuery, type AdminAPI, type AuditQuery, openSession, secure } from './api.ts'
import { Icon } from './icons.tsx'
import { ReleaseBundle } from './ReleaseBundle.tsx'
import { Releases, useArchive } from './Releases.tsx'
import { Accounts, accountDefaults } from './Accounts.tsx'
import { Login } from './Login.tsx'
import { Official } from './Official.tsx'
import { Audit } from './Audit.tsx'
import { preventFileNavigation } from './controls.tsx'

type Session = { api: AdminAPI; initial: BundleState }
const sections = {
  releases: { label: '版本管理', icon: 'package' },
  accounts: { label: '账号管理', icon: 'users' },
  login: { label: '登录管理', icon: 'shield' },
  official: { label: 'spark订阅', icon: 'key' },
  audit: { label: '操作记录', icon: 'clock' },
} as const
type Section = keyof typeof sections | 'history'

function Console({ session, logout }: { session: Session; logout(): void }) {
  const [section, setSection] = useState<Section>('releases')
  const [seed, setSeed] = useState<BundleState | undefined>(session.initial)
  const [writing, setWriting] = useState(false)
  const archive = useArchive()
  const accounts = useRef<AccountQuery | undefined>(undefined)
  const audit = useRef<AuditQuery | undefined>(undefined)
  const { api } = session
  function navigate(next: Section) {
    setSeed(undefined)
    setSection(next)
  }
  useEffect(() => {
    document.title = (section === 'history' ? '历史版本管理' : sections[section].label) + ' · Spark 管理台'
    window.scrollTo(0, 0)
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true })
  }, [section])
  return <div className="console">
    <aside>
      <div className="brand">
        <img width="36" height="36" alt="" src="/myadmin/spark.svg" />
        <strong>Spark 管理台</strong>
      </div>
      <nav aria-label="管理控制台">
        {(Object.keys(sections) as (keyof typeof sections)[]).map(key =>
          <button key={key} aria-current={(section === 'history' ? 'releases' : section) === key ? 'page' : undefined}
            disabled={writing} onClick={() => navigate(key)}>
            <Icon name={sections[key].icon} size={19} />{sections[key].label}
          </button>)}
      </nav>
      <div className="identity">
        <span className="avatar"><Icon name="person" size={19} /></span>
        <strong>管理员</strong>
        <button className="icon-button plain" title="退出登录" aria-label="退出登录" onClick={logout}>
          <Icon name="logout" />
        </button>
      </div>
    </aside>
    <main>
      {section === 'releases' && <ReleaseBundle api={api} seed={seed}
        history={() => navigate('history')} publishing={setWriting} />}
      {section === 'history' && <Releases api={api} view={archive} back={() => navigate('releases')} />}
      {section === 'accounts' && <Accounts api={api} filters={accounts} writing={setWriting} />}
      {section === 'login' && <Login api={api} writing={setWriting} />}
      {section === 'official' && <Official api={api} writing={setWriting} />}
      {section === 'audit' && <Audit api={api} filters={audit} lookUp={handle => {
        accounts.current = { ...accountDefaults, q: handle }
        navigate('accounts')
      }} />}
    </main>
  </div>
}

function Admin() {
  const credential = useRef<HTMLInputElement>(null)
  const connection = useRef<AdminAPI | null>(null)
  const [session, setSession] = useState<Session>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function logout(message = '') {
    connection.current?.close()
    connection.current = null
    if (credential.current) credential.current.value = ''
    setSession(undefined)
    setBusy(false)
    setError(message)
    document.title = 'Spark 管理台'
  }

  useEffect(() => {
    const clear = () => logout()
    window.addEventListener('pagehide', clear)
    window.addEventListener('dragover', preventFileNavigation, true)
    window.addEventListener('drop', preventFileNavigation, true)
    return () => {
      window.removeEventListener('pagehide', clear)
      window.removeEventListener('dragover', preventFileNavigation, true)
      window.removeEventListener('drop', preventFileNavigation, true)
    }
  }, [])

  async function signIn() {
    if (connection.current || !credential.current) return
    setError('')
    setBusy(true)
    try {
      const api = openSession(credential.current.value, () => logout('管理员密码已失效，请重新登录'))
      credential.current.value = ''
      connection.current = api
      const initial = await api.bundle()
      if (connection.current === api) setSession({ api, initial })
    } catch (reason) {
      logout(reason instanceof Error ? reason.message : '登录失败，请重试')
      credential.current?.focus()
    } finally { setBusy(false) }
  }

  if (session) return <Console session={session} logout={() => logout()} />
  return <main className="entrance">
    <form className="sign-in" autoComplete="off" onSubmit={event => { event.preventDefault(); void signIn() }}>
      <img width="58" height="58" alt="" src="/myadmin/spark.svg" />
      <h1>Spark 管理台</h1>
      {secure ? <>
        <label htmlFor="credential">管理员密码</label>
        <div className="credential">
          <Icon name="key" size={19} />
          <input type="password" id="credential" ref={credential} readOnly={busy}
            autoFocus autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            required placeholder="输入管理员密码" />
        </div>
        {error && <p className="field-error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>
          {busy ? '登录中…' : '登录控制台'}<Icon name="arrow" />
        </button>
        <small><Icon name="shield" size={16} />刷新页面后需重新登录</small>
      </> : <p role="alert" className="notice error">请通过 HTTPS 访问控制台</p>}
    </form>
  </main>
}

createRoot(document.getElementById('admin')!).render(<Admin />)
