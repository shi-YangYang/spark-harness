import { readFileSync } from 'node:fs'
import { isIPv6 } from 'node:net'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

// Source and standalone relay: src/shared. Production workbench: dist/src/shared.
// Never discover .env in an arbitrary workspace from which Spark was launched.
const defaultFile = new URL(import.meta.url.endsWith('.ts') ? '../../.env' : '../../../.env', import.meta.url)

function readSettings(file?: string, fallback: string | URL = defaultFile) {
  try {
    return parseEnv(readFileSync(file || fallback, 'utf8'))
  } catch (error) {
    if (!file && (error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new Error('无法读取环境文件，请检查 SPARK_ENV_FILE 或安装目录的 .env')
  }
}

// Only the source desktop's loopback relay calls this. The public fixture
// lives with the development tools, outside both production builds.
export function developmentMember(home: string) {
  const { SPARK_DEV_HANDLE: handle, SPARK_DEV_PASSWORD: password } = readSettings(undefined, join(home, '.env'))
  if (password) return { handle, password }
  const defaults = readSettings(undefined, new URL('../../scripts/workbench/dev-member.env', import.meta.url))
  // Never apply the public password to a different, explicitly configured member.
  if (handle && handle !== defaults.SPARK_DEV_HANDLE) return { handle }
  if (defaults.SPARK_DEV_HANDLE) return { handle: defaults.SPARK_DEV_HANDLE, password: defaults.SPARK_DEV_PASSWORD }
}

function settings(env: NodeJS.ProcessEnv, fallback?: string) {
  const file: NodeJS.ProcessEnv = readSettings(env.SPARK_ENV_FILE, fallback)
  return (...keys: string[]) => {
    const values: NodeJS.ProcessEnv = {}
    for (const key of keys) {
      const value = env[key] ?? file[key]
      if (value !== undefined) values[key] = value
    }
    return values
  }
}

export function publisherEnvironment(env: NodeJS.ProcessEnv = process.env) {
  return settings(env)('SPARK_UPDATE_PUBLIC_KEY', 'SPARK_UPDATE_PRIVATE_KEY_FILE')
}

/** Keep file settings out of process.env, subprocesses and unrelated services. */
export function sparkEnvironment(env: NodeJS.ProcessEnv = process.env, fallback?: string) {
  const pick = settings(env, fallback)
  const common = pick('SPARK_HOME', 'SPARK_RELAY_HOST', 'SPARK_RELAY_PORT', 'SPARK_PUBLIC_HOST', 'SPARK_HTTPS_PORT')
  const publicKey = pick('SPARK_UPDATE_PUBLIC_KEY')
  const studio: NodeJS.ProcessEnv = {
    ...common, ...publicKey,
    ...pick('SPARK_RELAY_URL', 'SPARK_RELAY_CA_FILE', 'SPARK_PORT', 'SPARK_WORKSPACE',
      'SPARK_PERSONA', 'SPARK_BASE_URL', 'SPARK_MODEL', 'SPARK_API_KEY'),
    HOME: env.HOME, USERPROFILE: env.USERPROFILE, OPENCODE_GO_API_KEY: env.OPENCODE_GO_API_KEY,
  }
  return {
    studio,
    // A desktop connected to a remote relay must not consume server credentials.
    get relay(): NodeJS.ProcessEnv {
      const secrets = pick('SPARK_ADMIN_PASSWORD', 'SPARK_DINGTALK_KEY')
      const legacy = pick('SPARK_INVITE').SPARK_INVITE
      if (legacy && [secrets.SPARK_ADMIN_PASSWORD, secrets.SPARK_DINGTALK_KEY].includes(legacy)) {
        throw new Error('请勿将旧邀请码用于 SPARK_ADMIN_PASSWORD 或 SPARK_DINGTALK_KEY')
      }
      if (publicKey.SPARK_UPDATE_PUBLIC_KEY && secrets.SPARK_ADMIN_PASSWORD === publicKey.SPARK_UPDATE_PUBLIC_KEY) {
        throw new Error('管理员密码 SPARK_ADMIN_PASSWORD 不得复用更新公钥')
      }
      return { ...common, ...secrets }
    },
  }
}

export function isDnsHostname(host: string) {
  return host.length <= 253 &&
    host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
}

export function remoteRelayUrl(env: NodeJS.ProcessEnv, packagedRelayUrl?: string) {
  if (env.SPARK_RELAY_URL) return env.SPARK_RELAY_URL
  const host = env.SPARK_PUBLIC_HOST?.trim()
  if (!host) return packagedRelayUrl

  const ipv6 = isIPv6(host)
  const url = URL.parse(ipv6 ? `https://[${host}]` : `https://${host}`)
  if (!url || (!ipv6 && (url.hostname !== host.toLowerCase() || !isDnsHostname(host)))) {
    throw new Error('请将 SPARK_PUBLIC_HOST 设为 IP 或域名，不含协议、端口或路径')
  }
  const port = env.SPARK_HTTPS_PORT || '443'
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('请将 SPARK_HTTPS_PORT 设为 1 到 65535 之间的整数')
  }
  url.port = port
  return url.origin
}
