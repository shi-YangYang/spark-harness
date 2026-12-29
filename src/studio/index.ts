import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { modelGateway } from '../sdk/gateway.ts'
import { GO_BASE_URL } from '../shared/model-endpoint.ts'
import type { Preferences } from '../shared/studio.ts'
import { TeamClient } from '../shared/team.ts'
import { claimHome } from './home.ts'
import { profile, seedProfile, wechatRoot } from './profile.ts'
import { studioModel, studioSettings } from './settings.ts'
import { logoutWechatOnHostExit, logoutWechatOnStartup } from './wechat/native.ts'
import { kernelRequire } from '../kernel.ts'
import { launchWorkbench, type Workbench } from '../updates/launcher.ts'

function environment(home: string, gateway: { token: string; url: string }, settings: Preferences, source: NodeJS.ProcessEnv) {
  const env: NodeJS.ProcessEnv = {
    HOME: home, USERPROFILE: home, DSH_HOME: home, DSH_PRIMARY_RUNTIME: '', DSH_TELEMETRY_DISABLED: '1',
    SPARK_ROUTE_TOKEN: gateway.token, SPARK_ROUTE_URL: gateway.url,
    // Stable per endpoint, unlike the launcher's temporary loopback port. No upstream URL in the child.
    SPARK_ROUTE_ID: createHash('sha256').update(settings.baseUrl).digest('hex'),
    DSH_SPARK_PERSONA: settings.persona, DSH_SPARK_MODEL: settings.model,
  }
  // Don't repoint the native profile at the desktop or inherit any desktop API keys.
  const desktopHome = source.HOME || source.USERPROFILE
  if (desktopHome && isAbsolute(desktopHome)) env.SPARK_DESKTOP_HOME = desktopHome
  if (source.SPARK_RELAY_CA_FILE) env.SPARK_RELAY_CA_FILE = source.SPARK_RELAY_CA_FILE
  for (const key of ['PATH', 'SystemRoot', 'LANG', 'LC_ALL', 'TZ', 'SHELL', 'TMPDIR', 'TMP', 'TEMP', 'DISPLAY', 'WAYLAND_DISPLAY']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

class WebPortInUse extends Error {}

function loginLink(child: ChildProcess, port: number, signal?: AbortSignal) {
  const ready = Promise.withResolvers<string>()
  const startup = AbortSignal.timeout(60_000)
  const stop = () => ready.reject(new Error('启动工作台已取消'))
  const timeout = () => ready.reject(new Error('工作台启动超时'))
  signal?.addEventListener('abort', stop, { once: true })
  startup.addEventListener('abort', timeout, { once: true })
  let conflict = false
  // Neither CLI stream is forwarded. Only accept the private entry for our own listener.
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
    if (chunk.includes('EADDRINUSE')) conflict = true
    if (/^spark-(?:harness|model) \(/m.test(chunk)) ready.reject(new Error('工作台插件加载失败，请检查构建和配置'))
  })
  child.once('message', ({ sparkLogin }: { sparkLogin?: string }) => {
    const match = typeof sparkLogin === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/\?token=[\w-]+$/.exec(sparkLogin)
    if (sparkLogin && match && Number(match[1]) <= 65535 && (!port || port === Number(match[1]))) ready.resolve(sparkLogin)
    else ready.reject(new Error('工作台未返回有效的本机入口'))
  })
  child.once('error', ready.reject)
  child.once('close', () => ready.reject(conflict
    ? new WebPortInUse(`工作台端口 ${port} 已被占用，请更改 SPARK_PORT 或用 SPARK_PORT=0 自动分配`)
    : new Error('工作台未能启动，请检查构建和配置')))
  return ready.promise.finally(() => {
    signal?.removeEventListener('abort', stop)
    startup.removeEventListener('abort', timeout)
  })
}

export type StudioOptions = {
  home: string
  relay: string
  developmentHandle?: string
  port: number | { preferred: number }
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
}

/** The desktop holds this reservation across team logins, host restarts and port retries. */
export function openStudioHome(home: string) {
  const lock = claimHome(home)
  const stop = new AbortController()
  const wechatReady = logoutWechatOnStartup(wechatRoot, home, stop.signal).then(() => true, () => false)
  return {
    wechatReady,
    async close() {
      stop.abort()
      await wechatReady
      lock.close()
    },
  }
}

/** Standalone internal host. Only publish its direct login link after the startup logout. */
export async function startStudio(options: StudioOptions) {
  const lock = openStudioHome(resolve(options.home))
  try {
    const app = await startNativeStudio(options)
    void app.stopped.then(() => lock.close())
    await lock.wechatReady
    return app
  } catch (error) {
    await lock.close()
    throw error
  }
}

/** The official CLI owns the Web listener, signed browser logins, sessions, tools and UI. */
export async function startNativeStudio({ home, relay, port, env = process.env, signal, developmentHandle }: StudioOptions,
  desktop?: Workbench) {
  signal?.throwIfAborted()
  new TeamClient(relay)
  home = resolve(home)
  let temp: string | undefined
  let gateway: Awaited<ReturnType<typeof modelGateway>> | undefined
  const cleanup = async () => {
    gateway?.close()
    if (!temp) return
    // Windows termination and crashes bypass the host's own logout and release.
    await logoutWechatOnHostExit({ root: wechatRoot, launchDirectory: temp })
      .catch(() => console.warn('无法确认中断的微信登录。'))
    // On Windows a parent-bound helper can briefly hold its private store after the host exits.
    await rm(temp, { force: true, recursive: true, maxRetries: 5 })
      .catch(() => console.warn('无法清理工作台临时目录。'))
  }
  try {
    const route = studioModel(env)
    const settings = studioSettings(home, env, route)
    const native = join(home, 'native')
    mkdirSync(native, { recursive: true, mode: 0o700 })
    const runtimeRequire = kernelRequire()
    // Finding a personal DSH credential is not an explicit choice for a new Spark workspace.
    const explicit = env.SPARK_BASE_URL || env.SPARK_MODEL || env.OPENCODE_GO_API_KEY
    seedProfile(native, runtimeRequire.resolve, route.baseUrl === GO_BASE_URL, explicit ? 'launch' : 'official')
    temp = mkdtempSync(join(home, '.launch-'))
    const patch = join(temp, 'spark.patch.yml')
    const model = gateway = await modelGateway(route.baseUrl, route.key, true)
    const startWeb = async (webPort: number, fallbackFrom?: number) => {
      signal?.throwIfAborted()
      const child = spawn(process.execPath, [
        runtimeRequire.resolve('@deepseek-ai/dsh/lib/bin.js'), '--profile', 'web', '--patch', patch,
        '--host', '127.0.0.1', '--port', String(webPort), '--no-open',
      ], {
        cwd: settings.workspace, env: environment(native, model, settings, env),
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true,
      })
      const stopped = new Promise<void>(resolve => child.once('close', () => resolve()))
      const locked = new Promise<void>(resolve => child.on('message', message => {
        if (message === 'spark:expired') resolve()
      }))
      let closing: Promise<void> | undefined
      const close = () => closing ??= (async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
        const timer = setTimeout(() => child.kill('SIGKILL'), 8000)
        try { await stopped }
        finally { clearTimeout(timer) }
      })()
      try {
        const url = await loginLink(child, webPort, signal)
        return { url, close, stopped, fallbackFrom, locked }
      } catch (error) {
        await close()
        throw error
      }
    }
    const start = async (workbench: Workbench) => {
      const overlay = profile(home, relay, settings, model.url, runtimeRequire.resolve, route.source, workbench, !!desktop,
        developmentHandle, temp)
      writeFileSync(patch, JSON.stringify(overlay), { mode: 0o600 })
      if (typeof port === 'number') return startWeb(port)
      try {
        return await startWeb(port.preferred)
      } catch (error) {
        if (!(error instanceof WebPortInUse) || workbench.updates.mode !== 'development' || !port.preferred) throw error
        return startWeb(0, port.preferred)
      }
    }
    const app = desktop ? await start(desktop) : await launchWorkbench(home, env.SPARK_UPDATE_PUBLIC_KEY, signal, start,
      { privateCA: !!env.SPARK_RELAY_CA_FILE })
    // Both spontaneous exit and close() must drain the same launch before a relogin or unlock.
    const stopped = app.stopped.then(cleanup)
    return { ...app, stopped, async close() { await app.close(); await stopped } }
  } catch (error) {
    await cleanup()
    throw error
  }
}
