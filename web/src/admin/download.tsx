import './download.css'
import * as Dialog from '@radix-ui/react-alert-dialog'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Download } from '../../../src/relay/installers.ts'
import { size } from './format.ts'
import { Icon } from './icons.tsx'

const platforms = {
  'darwin-arm64': { name: 'macOS', description: 'Apple 芯片 · DMG' },
  'win32-x64': { name: 'Windows', description: 'x64 · EXE' },
  android: { name: 'Android', description: '8.0 及以上 · APK' },
}
type Target = keyof typeof platforms
const targets: Target[] = /Android/i.test(navigator.userAgent)
  ? ['android', 'darwin-arm64', 'win32-x64'] : ['darwin-arm64', 'win32-x64', 'android']
const downloadPath = /^\/v1\/downloads\/([^/]+)\/[a-f0-9]{64}$/

async function dingTalkEnabled(signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch('/v1/auth/methods', {
      cache: 'no-store', redirect: 'error', mode: 'same-origin', credentials: 'omit',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    })
    return response.ok && (await response.json())?.dingtalk === true
  } catch {
    return false
  }
}

function useDownloads() {
  const [files, setFiles] = useState<Download[] | null>()
  const [dingTalk, setDingTalk] = useState(false)
  const request = useRef<{ controller: AbortController; loadingFiles: boolean } | null>(null)
  const load = useCallback(async (manual = false) => {
    if (request.current?.loadingFiles && !manual) return
    request.current?.controller.abort()
    const controller = new AbortController()
    const current = { controller, loadingFiles: true }
    request.current = current
    // Login guidance must never delay a download or outlive the refresh that requested it.
    setDingTalk(false)
    void dingTalkEnabled(controller.signal).then(enabled => {
      if (!controller.signal.aborted) setDingTalk(enabled)
    })
    if (manual) setFiles(undefined)
    try {
      const response = await fetch('/v1/downloads', {
        cache: 'no-store', redirect: 'error', mode: 'same-origin', credentials: 'omit',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      })
      if (!response.ok) throw new Error()
      const { installers } = await response.json()
      if (!Array.isArray(installers) || !installers.every(item =>
        targets.includes(item.target) && downloadPath.exec(item.url)?.[1] === item.target &&
        typeof item.name === 'string' && typeof item.version === 'string' &&
        Number.isSafeInteger(item.size) && typeof item.sha256 === 'string')) throw new Error()
      if (!controller.signal.aborted) setFiles(installers)
    } catch {
      if (!controller.signal.aborted) setFiles(null)
    } finally {
      current.loadingFiles = false
    }
  }, [])

  useEffect(() => {
    function refresh() { if (!document.hidden) void load() }
    function offline() {
      request.current?.controller.abort()
      request.current = null
      setDingTalk(false)
      setFiles(null)
    }
    function restore(event: PageTransitionEvent) { if (event.persisted) refresh() }
    void load()
    window.addEventListener('pageshow', restore)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', refresh)
    const timer = window.setInterval(refresh, 60000)
    return () => {
      request.current?.controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [load])
  return { files, dingTalk, reload: () => void load(true) }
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
      <g fill="#ffb26e">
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
    {target === 'android' && <g fill="none" stroke="#72d9a3" strokeWidth="2.4" strokeLinecap="round">
      <rect x="7" y="2" width="18" height="28" rx="4" />
      <path d="M14 25.5h4" />
    </g>}
    {target === 'win32-x64' && <path fill="#75baff" d="M2 2h13v13H2zM17 2h13v13H17zM2 17h13v13H2zM17 17h13v13H17z" />}
    {target === 'darwin-arm64' && <path d="M22.1 1c.1 2-.8 4-2 5.2C19 7.4 17.3 8.4 15.6 8c-.1-1.7.8-3.6 1.9-4.8C18.6 2 20.5 1.1 22.1 1ZM27 10.9c-4.9 3-4.8 9.4.9 11.9-1.4 3.6-4.4 8.1-6.8 8.1-2 0-2.8-1.3-5.2-1.3s-3.5 1.3-5.2 1.3C7.1 30.9 3 22 3 17.2 3 11.6 6.8 8 11 8c2.2 0 3.5 1.4 5.1 1.4 1.2 0 3.2-1.5 5.6-1.5 2.3 0 4.1 1 5.3 3Z" />}
  </svg>
}

function Guide({ file, signIn }: { file: Download; signIn: string }) {
  return <Dialog.Root>
    <Dialog.Trigger className="text-button">
      安装说明<Icon name="right" size={14} />
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Content className="veil" role="dialog">
        <section className="guide">
          <div className="row">
            <Dialog.Title>{platforms[file.target].name} 安装说明</Dialog.Title>
            <Dialog.Cancel className="text-button" aria-label="关闭"><Icon name="close" size={22} /></Dialog.Cancel>
          </div>
          <Dialog.Description>{file.name}</Dialog.Description>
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

function Downloads() {
  const { files, dingTalk, reload } = useDownloads()
  const signIn = dingTalk ? '使用钉钉登录 Spark' : '登录 Spark'
  return <main>
    <Ember />
    <h1>下载 <span>Spark Harness</span></h1>
    <p className="intro"><span>在电脑上使用本地 AI，</span><span>用 Android 手机继续工作。</span></p>
    <section className="platforms" aria-label="安装包" aria-busy={files === undefined}>
      {targets.map(target => {
        const { name, description } = platforms[target]
        const file = files?.find(item => item.target === target)
        return <article key={target} aria-label={name}>
          <div className="platform">
            <PlatformIcon target={target} />
            <div><h2>{name}</h2><p>{description}</p></div>
          </div>
          {file ? <a href={file.url} download={file.name} className="download">
            <Icon name="download" size={20} />下载 {name} 版
          </a> : <button className="download" disabled>
            {files === undefined ? '正在获取版本…' : files === null ? '暂时不可用' : '暂未发布'}
          </button>}
          {file && <div className="row">
            <span>v{file.version} · {size(file.size)}</span>
            <Guide key={file.url} file={file} signIn={signIn} />
          </div>}
        </article>
      })}
    </section>
    {files === null ? <div className="footer" role="alert">
      暂时无法获取安装包，请检查网络。<button className="text-button" onClick={reload}>重试</button>
    </div> : <div className="footer">
      <span>{files?.length === 0 ? '管理员发布后，就可以在这里下载。' : `安装后，请${signIn}。`}</span>
      <button className="text-button" disabled={!files} onClick={reload}><Icon name="refresh" size={15} />刷新版本</button>
    </div>}
  </main>
}

createRoot(document.getElementById('download')!).render(<Downloads />)
