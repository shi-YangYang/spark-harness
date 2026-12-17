import { execFile, spawn } from 'node:child_process'
import type { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

// The desktop shell is part of this installation, never a file in a downloaded workbench.
const root = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../../' : '../../../', import.meta.url))
const entry = join(root, 'scripts', 'workbench', 'desktop', 'main.cjs')

function environment(...extra: string[]) {
  const env: NodeJS.ProcessEnv = {}
  for (const name of ['PATH', 'SystemRoot', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'TMP', 'TEMP', ...extra]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return env
}

async function electron(signal: AbortSignal) {
  // Electron 44 downloads its binary on first require. Run its installer explicitly
  // with a private environment so neither installer nor GUI inherits model/relay keys.
  try {
    const install = fileURLToPath(import.meta.resolve('electron/install.js'))
    const directory = dirname(install)
    const pathFile = join(directory, 'path.txt')
    const dist = join(directory, 'dist')
    const installed = () => {
      if (!existsSync(pathFile)) return
      const path = resolve(dist, readFileSync(pathFile, 'utf8'))
      if (path.startsWith(dist + sep) && existsSync(path)) return path
    }
    const path = installed()
    if (path) return path
    console.log('正在安装 Spark Harness 桌面运行时…')
    await promisify(execFile)(process.execPath, [install], {
      signal, cwd: root, env: environment('HOME', 'USERPROFILE', 'LOCALAPPDATA', 'XDG_CACHE_HOME', 'electron_config_cache'),
    })
    const downloaded = installed()
    if (downloaded) return downloaded
  } catch { /* Do not forward installer output. */ }
  throw new Error('无法安装桌面运行时，请检查网络并执行 npm ci')
}

/** Keep the input pipe open as a lifetime lease. EOF also closes the window if the parent dies. */
export async function runDesktop(home: string, login: string, signal: AbortSignal, views: EventEmitter<{ view: [string] }>) {
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new Error('无法打开桌面窗口，请在已登录图形桌面的终端启动')
  }
  let executable = await electron(signal)
  if (process.platform === 'darwin') {
    const helper = pathToFileURL(join(root, 'scripts/workbench/mac-local.mjs')).href
    const { localMacElectron } = await import(helper)
    try { executable = await localMacElectron(root, executable, signal) }
    catch (cause) {
      throw new Error('无法准备 macOS 桌面，请检查项目的 .spark-desktop 目录和系统签名工具', { cause })
    }
  } else if (process.platform === 'win32') {
    const helper = pathToFileURL(join(root, 'scripts/workbench/windows-local.mjs')).href
    const { localWindowsElectron } = await import(helper)
    try { executable = await localWindowsElectron(root, executable, signal) }
    catch (cause) {
      throw new Error('无法准备 Windows 桌面，请检查项目的 .spark-desktop 目录和 Electron 依赖', { cause })
    }
  }
  signal.throwIfAborted()
  const profile = join(home, 'desktop')
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  const child = spawn(executable, ['--user-data-dir=' + profile, entry], {
    cwd: root, stdio: ['pipe', 'pipe', 'ignore'],
    env: {
      ...environment('DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'),
      HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile,
    },
  })
  const ready = Promise.withResolvers<boolean>()
  const failed = () => ready.reject(new Error('无法加载桌面窗口，请检查图形环境和工作台安装'))
  const closed = new Promise<boolean>(resolve => child.once('close', code => {
    // A clean Quit during initialization cancels startup, not a ready window.
    if (code === 0) ready.resolve(false)
    else failed()
    resolve(code === 0)
  }))
  const deadline = setTimeout(() => ready.reject(new Error('桌面窗口加载超时')), 45_000)
  let kill: NodeJS.Timeout | undefined
  const close = () => {
    if (kill || child.exitCode !== null || child.signalCode !== null) return
    child.stdin.end()
    kill = setTimeout(() => child.kill('SIGKILL'), 4000)
  }
  signal.addEventListener('abort', close, { once: true })
  child.on('error', failed)
  child.stdin.on('error', failed)
  const output = createInterface({ input: child.stdout })
  const show = (view: string) => { if (child.stdin.writable) child.stdin.write(view + '\n') }
  output.on('error', failed)
  output.on('line', line => { if (line === 'ready') ready.resolve(true) })
  try {
    child.stdin.write(login + '\n')
    views.on('view', show)
    if (!await ready.promise) return
    clearTimeout(deadline)
    if (!signal.aborted) console.log('Spark Harness 桌面已启动')
    if (!await closed && !signal.aborted) throw new Error('桌面窗口意外退出')
  } finally {
    views.off('view', show)
    signal.removeEventListener('abort', close)
    clearTimeout(deadline)
    close()
    await closed
    clearTimeout(kill)
  }
}
