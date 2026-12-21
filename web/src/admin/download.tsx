import './download.css'
import * as Dialog from '@radix-ui/react-alert-dialog'
import { type RefObject, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Download } from '../../../src/relay/installers.ts'
import { size } from './format.ts'
import { requestDeadline } from './requestDeadline.ts'
import { Icon } from './icons.tsx'

const platforms = {
  'darwin-arm64': { name: 'macOS', description: 'Apple 芯片 · DMG' },
  'win32-x64': { name: 'Windows', description: 'x64 · EXE' },
  android: { name: 'Android', description: '8.0 及以上 · APK' },
}
type Target = keyof typeof platforms
// A browser can suggest an OS family, not the device's processor. iPadOS
// also uses a desktop Mac user agent when requesting a desktop site.
function currentSystem(): Target | undefined {
  const { userAgent, maxTouchPoints } = navigator
  if (/\b(iPad|iPhone|iPod|Windows Phone)\b/i.test(userAgent)) return
  if (/\bAndroid\b/i.test(userAgent)) return 'android'
  if (/\bWindows NT\b/i.test(userAgent)) return 'win32-x64'
  if (/\bMacintosh\b/i.test(userAgent) && maxTouchPoints < 2 && !/\bMobile\b/i.test(userAgent)) return 'darwin-arm64'
}

const system = currentSystem()
const supported = Object.keys(platforms) as Target[]
const targets = system ? [system, ...supported.filter(target => target !== system)] : supported
const downloadPath = /^\/v1\/downloads\/([^/]+)\/[a-f0-9]{64}$/

async function readPublic(path: string, signal: AbortSignal, timeout: number) {
  const deadline = requestDeadline(timeout, signal)
  try {
    const response = await fetch(path, {
      cache: 'no-store', redirect: 'error', mode: 'same-origin', credentials: 'omit', signal: deadline.signal,
    })
    if (!response.ok) throw new Error()
    return await response.json()
  } finally { deadline.dispose() }
}

async function readInstallers(signal: AbortSignal): Promise<Download[] | null> {
  try {
    const { installers } = await readPublic('/v1/downloads', signal, 15_000)
    if (!Array.isArray(installers) || !installers.every(item =>
      targets.includes(item.target) && typeof item.url === 'string' && downloadPath.exec(item.url)?.[1] === item.target &&
      typeof item.name === 'string' && item.name && typeof item.version === 'string' && /^\d+\.\d+\.\d+$/.test(item.version) &&
      Number.isSafeInteger(item.size) && item.size > 0 && typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256)
    ) || new Set(installers.map(item => item.target)).size !== installers.length) return null
    return installers.sort((a, b) => targets.indexOf(a.target) - targets.indexOf(b.target))
  } catch {
    return null
  }
}

function useDownloads() {
  const [files, setFiles] = useState<Download[] | null>()
  const [dingTalk, setDingTalk] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let request: AbortController | undefined
    let timer: number | undefined
    let lastRead = -Infinity
    let loading = false
    let wakePending = false
    let disconnected = false
    function pause() {
      window.clearTimeout(timer)
      request?.abort()
      loading = false
      wakePending = false
    }
    async function read() {
      if (document.hidden || disconnected || loading) return
      pause()
      lastRead = performance.now()
      loading = true
      request = new AbortController()
      const { signal } = request
      // Keep the last confirmed guidance while checking, without delaying the files.
      void readPublic('/v1/auth/methods', signal, 5_000)
        .then(methods => methods?.dingtalk === true, () => false)
        .then(enabled => { if (!signal.aborted) setDingTalk(enabled) })
      const next = await readInstallers(signal)
      if (signal.aborted) return
      loading = false
      if (!next?.length) {
        request.abort()
        setDingTalk(false)
      }
      setFiles(next)
      if (wakePending) wake()
      else timer = window.setTimeout(read, 60_000)
    }
    // Returning to one tab can trigger pageshow, visibilitychange and focus together.
    function wake() {
      if (document.hidden) return pause()
      if (disconnected) return
      if (loading) {
        wakePending = true
        return
      }
      window.clearTimeout(timer)
      timer = window.setTimeout(read, Math.max(150, lastRead + 3_000 - performance.now()))
    }
    function offline() {
      disconnected = true
      pause()
      setDingTalk(false)
      setFiles(null)
    }
    function online() {
      if (!disconnected) return wake()
      disconnected = false
      void read()
    }
    function restore(event: PageTransitionEvent) {
      if (!event.persisted) return
      if (navigator.onLine) online()
      else offline()
    }
    void read()
    window.addEventListener('pagehide', pause)
    window.addEventListener('pageshow', restore)
    window.addEventListener('focus', wake)
    window.addEventListener('online', online)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', wake)
    return () => {
      pause()
      window.removeEventListener('pagehide', pause)
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('focus', wake)
      window.removeEventListener('online', online)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [attempt])

  function retry() {
    setFiles(undefined)
    setAttempt(value => value + 1)
  }
  return { files, dingTalk, retry }
}

function Ember() {
  return <div className="ember" aria-hidden="true">
    <svg viewBox="0 0 1200 260" fill="none">
      <defs>
        <linearGradient id="trail">
          <stop stopColor="#ff491e" stopOpacity="0" />
          <stop offset=".26" stopColor="#ff6736" stopOpacity=".62" />
          <stop offset=".5" stopColor="#ff9c39" stopOpacity="0" />
          <stop offset=".74" stopColor="#ff743b" stopOpacity=".62" />
          <stop offset="1" stopColor="#ff491e" stopOpacity="0" />
        </linearGradient>
        <path id="star" d="M0-12Q1-1 11 0Q1 1 0 12Q-1 1-11 0Q-1-1 0-12" />
      </defs>
      <g stroke="url(#trail)">
        <path d="M0 9C185 9 235 195 528 157S894 34 1200 236" />
        <path d="M0 52C227 49 248 218 529 165S874 77 1200 170" opacity=".36" />
        <path d="M0 229C225 230 225 21 583 139S1018 137 1200 14" opacity=".48" />
      </g>
      <g className="stars">
        <use href="#star" x="317" y="132" />
        <use href="#star" x="861" y="87" />
        <use href="#star" transform="translate(939 173) scale(.6)" />
        <use href="#star" transform="translate(436 63) scale(.45)" />
      </g>
    </svg>
    <img src="/download/spark.svg" width="92" height="92" alt="" />
  </div>
}

function PlatformIcon({ target }: { target: Target }) {
  return <svg aria-hidden="true" width="38" height="38" fill="currentColor" viewBox="0 0 32 32">
    {target === 'android' && <g className="phone" fill="none" strokeWidth="2.4" strokeLinecap="round">
      <rect x="7" y="2" width="18" height="28" rx="4" />
      <path d="M14 25.5h4" />
    </g>}
    {target === 'win32-x64' && <path className="windows" d="M2 2h13v13H2zM17 2h13v13H17zM2 17h13v13H2zM17 17h13v13H17z" />}
    {target === 'darwin-arm64' && <path d="M22.1 1c.1 2-.8 4-2 5.2C19 7.4 17.3 8.4 15.6 8c-.1-1.7.8-3.6 1.9-4.8C18.6 2 20.5 1.1 22.1 1ZM27 10.9c-4.9 3-4.8 9.4.9 11.9-1.4 3.6-4.4 8.1-6.8 8.1-2 0-2.8-1.3-5.2-1.3s-3.5 1.3-5.2 1.3C7.1 30.9 3 22 3 17.2 3 11.6 6.8 8 11 8c2.2 0 3.5 1.4 5.1 1.4 1.2 0 3.2-1.5 5.6-1.5 2.3 0 4.1 1 5.3 3Z" />}
  </svg>
}

type GuideOptions = { signIn: string; focusOwner: RefObject<EventTarget | null> }

function Guide({ file, signIn, focusOwner }: GuideOptions & { file: Download }) {
  const platform = platforms[file.target]
  return <Dialog.Root>
    <Dialog.Trigger className="text-button" aria-label={platform.name + ' 安装说明'}>
      安装说明<Icon name="right" size={14} />
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Content className="veil" role="dialog"
        onOpenAutoFocus={event => { focusOwner.current = event.target }}
        onCloseAutoFocus={event => {
          // Radix defers restoration. A more recent guide may already have opened and closed.
          if (focusOwner.current !== event.target) return event.preventDefault()
          focusOwner.current = null
          const active = document.activeElement
          if (active && active !== document.body && active !== document.documentElement) event.preventDefault()
        }}>
        <section className="guide">
          <div className="row">
            <Dialog.Title>{platform.name} 安装说明</Dialog.Title>
            <Dialog.Cancel className="text-button" aria-label="关闭"><Icon name="close" size={22} /></Dialog.Cancel>
          </div>
          <Dialog.Description>v{file.version} · {platform.description}</Dialog.Description>
          <ol>
            {file.target === 'android' ? <>
              <li>先在电脑上{signIn}，保持应用运行和电脑在线。</li>
              <li>在手机上打开下载的 .apk 文件，按提示安装。</li>
              <li>在手机上登录同一账号，即可连接电脑。</li>
            </> : file.target === 'darwin-arm64' ? <>
              <li>双击打开下载的 .dmg 文件。</li>
              <li>将 Spark Harness 拖到「应用程序」，再从那里打开。</li>
            </> : <>
              <li>双击下载的 .exe 文件。</li>
              <li>按安装向导完成安装，打开 Spark Harness。</li>
            </>}
            {file.target !== 'android' && <li>{signIn}。</li>}
          </ol>
        </section>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function Installer({ file, ...guide }: GuideOptions & { file: Download }) {
  const { target } = file
  const { name, description } = platforms[target]
  const [requirement, format] = description.split(' · ')
  const detail = (value: string) => <span><span className="separator"> · </span>{value}</span>
  const current = target === system
  return <article aria-label={name} className={current ? 'current' : undefined}>
    <div className="platform">
      <PlatformIcon target={target} />
      <div>
        <div className="platform-title">
          <h2>{name}</h2>
          {current && <span className="system">当前系统</span>}
        </div>
        <p className="file-info" id={target + '-format'}>{requirement}{detail(format)}</p>
      </div>
    </div>
    <a href={file.url} download={file.name} className="download" aria-label={'下载 ' + name + ' 版'}
      aria-describedby={target + '-format ' + target + '-version'}>
      <Icon name="download" size={20} /><span>下载<span> {name} 版</span></span>
    </a>
    <div className="row">
      <span className="file-info" id={target + '-version'}>v{file.version}{detail(size(file.size))}</span>
      <Guide key={file.url} file={file} {...guide} />
    </div>
  </article>
}

function Downloads() {
  const { files, dingTalk, retry } = useDownloads()
  const focusOwner = useRef<EventTarget | null>(null)
  const signIn = dingTalk ? '使用钉钉登录 Spark' : '登录 Spark'
  const missing = supported.filter(target => !files?.some(file => file.target === target))
  return <main>
    <Ember />
    <h1>下载 <span>Spark Harness</span></h1>
    {files === null ? <div className="unavailable" role="alert">
      <p>暂时无法获取安装包，请检查网络。</p>
      <button className="retry" onClick={retry}><Icon name="refresh" size={17} />重试</button>
    </div> : <>
      <p className="intro" role="status">
        {files === undefined ? '正在获取安装包…' : files.length === 0 ? '暂无可下载的安装包。' : <>
          <span>安装后，请{signIn}。</span>
          {system === 'android' && !missing.includes(system) && <span>使用手机时，请保持电脑在线。</span>}
        </>}
      </p>
      {!!files?.length && <>
        <section className="platforms" aria-label="安装包">
          {files.map(file => <Installer key={file.target} file={file} signIn={signIn} focusOwner={focusOwner} />)}
        </section>
        {missing.length > 0 && <p className="missing" aria-live="polite">
          暂无安装包：{missing.map(target => platforms[target].name).join('、')}
        </p>}
      </>}
    </>}
  </main>
}

createRoot(document.getElementById('download')!).render(<Downloads />)
