import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRelay } from './relay/index.ts'

const env = process.env
const mode = process.argv[2] ?? 'all'
const home = resolve(env.SPARK_HOME || join(homedir(), '.spark-harness'))
const local = '127.0.0.1'
let team: Server | undefined
let studio: { server: Server; close(): Promise<void> } | undefined

function port(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback
  if (!/^\d+$/.test(value) || Number(value) > 65535) throw new Error('端口应为 0 到 65535 之间的整数')
  return Number(value)
}

async function listen(server: Server, host: string, port: number) {
  server.listen(port, host)
  await once(server, 'listening')
  return (server.address() as AddressInfo).port
}

async function start() {
  if (!['all', 'studio', 'relay'].includes(mode)) throw new Error('启动模式只支持 studio 或 relay')
  let relayPort = port(env.SPARK_RELAY_PORT, 4311)
  const host = !env.SPARK_RELAY_HOST || env.SPARK_RELAY_HOST === 'localhost' ? local : env.SPARK_RELAY_HOST
  if (mode === 'relay' || (mode === 'all' && !env.SPARK_RELAY_URL)) {
    const invite = env.SPARK_INVITE
    if (host !== local && host !== '::1' && !invite?.trim()) {
      throw new Error('非回环中转服务必须设置 SPARK_INVITE')
    }
    if (invite && invite.length > 256) throw new Error('SPARK_INVITE 最长为 256 个字符')
    team = createRelay({ database: join(home, 'relay.sqlite'), invite })
    relayPort = await listen(team, host, relayPort)
    console.log('spark-harness 中转：http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + relayPort)
  }
  if (mode === 'relay') return
  const { createStudio } = await import('./studio/index.ts')
  const webRoot = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../dist/web/' : '../web/', import.meta.url))
  const relay = env.SPARK_RELAY_URL || 'http://' + (host === '::1' ? '[::1]' : local) + ':' + relayPort
  studio = createStudio({ home, relay, webRoot })
  const studioPort = await listen(studio.server, local, port(env.SPARK_PORT, 4310))
  console.log('spark-harness 工作台：http://' + local + ':' + studioPort)
}

let stopping: Promise<void> | undefined
const stop = () => stopping ??= (async () => {
  try { await studio?.close() }
  catch { console.error('工作台关闭异常'); process.exitCode = 1 }
  finally { team?.close() }
})()

try {
  await start()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void stop())
} catch (error) {
  await stop()
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'EADDRINUSE') console.error('端口已被占用，请检查 SPARK_PORT 和 SPARK_RELAY_PORT')
  else if (code === 'ENOENT') console.error('缺少运行文件，请先执行 npm run build')
  else if (error instanceof Error && /^[\u4e00-\u9fff]|^SPARK_INVITE/.test(error.message)) console.error(error.message)
  else console.error('启动失败，请检查服务地址、模型配置与数据目录权限')
  process.exitCode = 1
}
