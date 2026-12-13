import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { modelGateway } from '../sdk/gateway.ts'
import type { Preferences } from '../shared/studio.ts'
import { TeamClient } from '../shared/team.ts'
import { profile, seedProfile } from './profile.ts'
import { studioSettings } from './settings.ts'
import { kernelRequire } from '../kernel.ts'


function environment(home: string, token: string, settings: Preferences) {
  const env: NodeJS.ProcessEnv = {
    HOME: home, USERPROFILE: home, DSH_HOME: home, DSH_PRIMARY_RUNTIME: '', DSH_TELEMETRY_DISABLED: '1',
    SPARK_ROUTE_TOKEN: token, DSH_SPARK_PERSONA: settings.persona, DSH_SPARK_MODEL: settings.model,
  }
  for (const key of ['PATH', 'SystemRoot', 'LANG', 'LC_ALL', 'TZ', 'SHELL', 'TMPDIR', 'TMP', 'TEMP', 'DISPLAY', 'WAYLAND_DISPLAY']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

function loginLink(child: ChildProcess, signal?: AbortSignal) {
  const ready = Promise.withResolvers<string>()
  const startup = AbortSignal.timeout(60_000)
  const stop = () => ready.reject(new Error('启动工作台已取消'))
  const timeout = () => ready.reject(new Error('工作台启动超时'))
  signal?.addEventListener('abort', stop, { once: true })
  startup.addEventListener('abort', timeout, { once: true })
  let conflict = false
  // Neither CLI stream is forwarded. The launch token belongs only in the interactive entry link.
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
    if (chunk.includes('EADDRINUSE')) conflict = true
    if (/^spark-(?:harness|model) \(/m.test(chunk)) ready.reject(new Error('工作台插件加载失败，请检查构建和配置'))
  })
  child.once('message', ({ sparkLogin }: { sparkLogin?: string }) => {
    if (sparkLogin && /^http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+$/.test(sparkLogin)) ready.resolve(sparkLogin)
    else ready.reject(new Error('工作台未返回本机登录链接'))
  })
  child.once('error', ready.reject)
  child.once('close', () => ready.reject(new Error(conflict ? '工作台端口已被占用，请检查 SPARK_PORT' : '工作台未能启动，请检查构建和配置')))
  return ready.promise.finally(() => {
    signal?.removeEventListener('abort', stop)
    startup.removeEventListener('abort', timeout)
  })
}

export type StudioOptions = {
  home: string
  relay: string
  port: number
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
}

/** The official CLI owns the Web listener, signed browser logins, sessions, tools and UI. */
export async function startStudio({ home, relay, port, env = process.env, signal }: StudioOptions) {
  signal?.throwIfAborted()
  new TeamClient(relay)
  home = resolve(home)
  const settings = studioSettings(home, env)
  const native = join(home, 'native')
  mkdirSync(native, { recursive: true, mode: 0o700 })
  const runtimeRequire = kernelRequire()
  seedProfile(native, runtimeRequire.resolve)
  const temp = mkdtempSync(join(home, '.launch-'))
  const patch = join(temp, 'spark.patch.yml')
  let gateway: Awaited<ReturnType<typeof modelGateway>> | undefined
  let child: ChildProcess | undefined
  let closing: Promise<void> | undefined
  const stopped = Promise.withResolvers<void>()
  const cleanup = () => {
    gateway?.close()
    rmSync(temp, { force: true, recursive: true })
  }
  const close = () => closing ??= (async () => {
    if (!child) return cleanup()
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    const timer = setTimeout(() => child?.kill('SIGKILL'), 8000)
    try { await stopped.promise }
    finally { clearTimeout(timer) }
  })()
  try {
    gateway = await modelGateway(settings.baseUrl, env.SPARK_API_KEY ?? '')
    writeFileSync(patch, JSON.stringify(profile(home, relay, settings, gateway.url, runtimeRequire.resolve)), { mode: 0o600 })
    signal?.throwIfAborted()
    child = spawn(process.execPath, [
      runtimeRequire.resolve('@deepseek-ai/dsh/lib/bin.js'), '--profile', 'web', '--patch', patch,
      '--host', '127.0.0.1', '--port', String(port), '--no-open',
    ], {
      cwd: settings.workspace, env: environment(native, gateway.token, settings),
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    child.once('close', () => {
      cleanup()
      stopped.resolve()
    })
    const url = await loginLink(child, signal)
    return { url, close, stopped: stopped.promise }
  } catch (error) {
    await close()
    throw error
  }
}
