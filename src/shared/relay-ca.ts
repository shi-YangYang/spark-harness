import { X509Certificate } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { RelayAuthority } from './relay-http.ts'

/** A private issuer belongs to this configured relay, never to the process,
 * model providers or URLs returned in an API response. */
export function relayAuthority(relay: string, file?: string): RelayAuthority | undefined {
  if (!file) return
  const base = new URL(relay)
  if (!isAbsolute(file) || base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('请为 HTTPS 中转设置绝对路径 SPARK_RELAY_CA_FILE')
  }
  let ca: Buffer
  try {
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error()
    ca = readFileSync(file)
    if (!ca.includes('-----BEGIN CERTIFICATE-----') || !new X509Certificate(ca).ca) throw new Error()
  } catch { throw new Error('无法读取中转 CA 证书，请检查 SPARK_RELAY_CA_FILE') }
  const prefix = base.pathname.replace(/\/$/, '') + '/'
  return url => {
    if (url.origin !== base.origin || url.username || url.password || !url.pathname.startsWith(prefix)) {
      throw new Error('中转地址与证书配置不一致')
    }
    return ca
  }
}
