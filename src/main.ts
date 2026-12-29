import { EventEmitter, once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { createDevelopmentRelay, createRelay } from './relay/index.ts'
import { remoteRelayUrl, sparkEnvironment } from './shared/environment.ts'

// Standalone relay runs this source file without the desktop or kernel modules.
const runtime = import.meta.url.endsWith('.js') ? await import('./kernel.ts') : undefined
const packaged = runtime?.packagedRuntime
const mode = packaged ? 'all' : process.argv[2] ?? 'all'
// Only the TypeScript desktop runs as a local workspace. The standalone
// relay also ships this source file, but keeps its configured data root.
const development = import.meta.filename.endsWith('.ts') && mode !== 'relay'
const local = '127.0.0.1'
let team: Server | undefined
let studio: { close(): Promise<void> } | undefined
const interrupt = new AbortController()

function port<T>(value: string | undefined, fallback: T) {
  if (value === undefined) return fallback
  if (!/^\d+$/.test(value) || Number(value) > 65535) throw new Error('端口应为 0 到 65535 之间的整数')
  return Number(value)
}

async function listen(server: Server, host: string, port: number) {
  server.listen(port, host)
  await once(server, 'listening', { signal: interrupt.signal })
  return (server.address() as AddressInfo).port
}

function configuration() {
  if (!packaged) return sparkEnvironment()
  const home = process.env.SPARK_HOME
  const file = process.env.SPARK_ENV_FILE
  if (!home || !isAbsolute(home) || (file && !isAbsolute(file))) throw new Error('桌面配置须使用绝对路径')
  // The Electron lock already belongs to this home. The file cannot redirect it.
  const environment = sparkEnvironment(process.env, join(home, '.env'))
  environment.studio.SPARK_UPDATE_PUBLIC_KEY ||= runtime?.packagedUpdatePublicKey
  return environment
}

async function start() {
  if (!['all', 'studio', 'relay'].includes(mode)) throw new Error('启动模式只支持 studio 或 relay')
  if (packaged) {
    if (!process.send || process.argv.length !== 2 || process.execArgv.length) throw new Error('桌面入口无效')
    if (!process.connected) return
    process.once('disconnect', () => void stop())
  }
  const config = configuration()
  const client = config.studio
  const root = resolve(client.SPARK_HOME || join(homedir(), '.spark-harness'))
  const home = development ? join(root, 'development') : root
  const remote = mode === 'relay' ? undefined : remoteRelayUrl(client, runtime?.packagedRelayUrl)
  let relayPort = port(client.SPARK_RELAY_PORT, 6667)
  let developmentHandle: string | undefined
  const host = !client.SPARK_RELAY_HOST || client.SPARK_RELAY_HOST === 'localhost' ? local : client.SPARK_RELAY_HOST
  if (mode === 'relay' || (mode === 'all' && !remote)) {
    const env = config.relay
    if (host !== local && host !== '::1' && !env.SPARK_ADMIN_PASSWORD) {
      throw new Error('非回环中转服务必须设置 SPARK_ADMIN_PASSWORD')
    }
    const options = {
      database: join(home, 'relay.sqlite'), publicHost: env.SPARK_PUBLIC_HOST, httpsPort: env.SPARK_HTTPS_PORT,
      dingtalkKey: env.SPARK_DINGTALK_KEY || undefined,
      adminPassword: env.SPARK_ADMIN_PASSWORD || undefined,
    }
    if (development) {
      const relay = await createDevelopmentRelay(options, host)
      team = relay.server
      if (interrupt.signal.aborted) { team.close(); return }
      developmentHandle = relay.developmentHandle
    } else team = createRelay(options)
    relayPort = await listen(team, host, relayPort)
    if (mode === 'relay') console.log('spark-harness 中转：http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + relayPort)
    else if (!packaged) console.log('Spark Harness 本机中转端口：' + relayPort)
  }
  if (mode === 'relay') return
  const entry = await import('./studio/entry.ts')
  const launch = development ? entry.startDevelopmentStudio : entry.startDesktopStudio
  const relay = remote || 'http://' + (host === '::1' ? '[::1]' : local) + ':' + relayPort
  const views = new EventEmitter<{ view: [string] }>()
  const app = await launch({
    home, relay, developmentHandle, port: port(client.SPARK_PORT, { preferred: 6666 }), env: client, signal: interrupt.signal,
    onView(view) {
      if (!packaged) views.emit('view', view)
      else if (process.connected) process.send!({ sparkView: view })
    },
  })
  if (interrupt.signal.aborted) return app.close()
  studio = app
  if (app.fallbackFrom !== undefined) {
    console.warn(`工作台默认端口 ${app.fallbackFrom} 已被占用，已改用端口 ${new URL(app.url).port}`)
  }
  void app.stopped.then(() => {
    if (!stopping) {
      console.error('工作台进程意外退出')
      process.exitCode = 1
      void stop()
    }
  })
  if (packaged) {
    if (!process.connected) return stop()
    await new Promise<void>((resolve, reject) => {
      process.send!({ sparkLogin: app.url }, (error: Error | null) => error ? reject(error) : resolve())
    })
    return // Private lifetime lease and native update confirmations only.
  }
  const { runDesktop } = await import('./desktop/index.ts')
  interrupt.signal.throwIfAborted()
  await runDesktop(home, app.url, interrupt.signal, views)
  await stop()
}

let stopping: Promise<void> | undefined
const stop = () => stopping ??= (async () => {
  interrupt.abort()
  team?.close()
  try { await studio?.close() }
  catch { console.error('工作台关闭异常'); process.exitCode = 1 }
  if (packaged && process.connected) process.disconnect()
})()

// npm can forward a signal already delivered to the process group. Keep joining the same shutdown.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void stop())
try {
  await start()
} catch (error) {
  const cancelled = interrupt.signal.aborted
  await stop()
  if (!cancelled) process.exitCode = 1
  if (!cancelled && !packaged) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EADDRINUSE') console.error('端口已被占用，请检查 SPARK_PORT 和 SPARK_RELAY_PORT')
    else if (code === 'ENOENT') console.error('缺少运行文件，请先执行 npm run build')
    else if (error instanceof Error && /^[\u4e00-\u9fff]/.test(error.message)) console.error(error.message)
    else console.error('启动失败，请检查服务地址、模型配置与数据目录权限')
  }
}
