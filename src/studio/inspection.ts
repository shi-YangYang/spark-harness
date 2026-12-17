import { createRequire } from 'node:module'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { fetchRelay, type RelayAuthority } from '../shared/relay-http.ts'
import type { RuntimeReport } from '../shared/studio.ts'
import type { Social } from './social.ts'

const require = createRequire(import.meta.url)
const health = z.strictObject({ ok: z.literal(true) })

function inspectStorage(db: DatabaseSync): RuntimeReport['storage'] {
  try {
    // Exercise the actual studio database without selecting any personal data.
    db.prepare('SELECT count(*) FROM main.sqlite_schema').get()
    return 'readable'
  } catch {
    return 'error'
  }
}

async function inspectRelay(base: string, authority?: RelayAuthority): Promise<RuntimeReport['relay']> {
  const signal = AbortSignal.timeout(2500)
  try {
    // Social already validated and normalized the configured base, including any reverse-proxy prefix.
    const response = await fetchRelay(base + '/healthz', { headers: { Accept: 'application/json' }, signal }, authority)
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (response.status !== 200 || type !== 'application/json' || !response.body) {
      await response.body?.cancel()
      return 'invalid'
    }
    const chunks: Uint8Array[] = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.length
      if (bytes > 1024) return 'invalid'
      chunks.push(chunk)
    }
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString())
    return health.safeParse(data).success ? 'healthy' : 'invalid'
  } catch (error) {
    if (signal.aborted) return 'timeout'
    return error instanceof SyntaxError ? 'invalid' : 'unavailable'
  }
}

/** Multiple owner tabs share one in-flight check, never a cached result or a team credential. */
export function createRuntimeInspector(db: DatabaseSync, social: Pick<Social, 'relay' | 'status'>, currentModel: () => string,
  authority?: RelayAuthority) {
  let pending: Promise<RuntimeReport> | undefined
  async function inspect(): Promise<RuntimeReport> {
    const relay = await inspectRelay(social.relay, authority)
    // A different owner tab may have signed in or changed the default model during the probe.
    return {
      time: Date.now(),
      webVersion: require('@deepseek-ai/dsh-web-app/package.json').version,
      nodeVersion: process.versions.node,
      storage: inspectStorage(db), relay, team: social.status, model: currentModel() ? 'configured' : 'missing',
    }
  }
  return () => pending ??= inspect().finally(() => { pending = undefined })
}
