import { createHash, sign } from 'node:crypto'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { gzipSync } from 'node:zlib'
import { manifestBytes, releaseWebFiles, verifyRelease } from '../../src/shared/release.ts'
import { runtimeFingerprint } from '../../src/updates/runtime.ts'
import { releaseVersion } from '../release-version.mjs'
import { readSource } from './publish.mjs'

export function workbenchPayload(version, notes) {
  const files = readdirSync('dist/src', { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
    .map(entry => relative('.', join(entry.parentPath, entry.name)).split(sep).join('/')).sort()
  const records = [...files, ...releaseWebFiles].map(path => path + '\t' + readSource(path).toString('base64'))
  const payload = gzipSync(records.join('\n'))
  const metadata = {
    format: 1, app: 'spark-harness', version, notes, runtime: runtimeFingerprint(process.cwd()),
    size: payload.length, sha256: createHash('sha256').update(payload).digest('hex'),
  }
  return { metadata, payload }
}

export function signWorkbench({ metadata, payload }, { key, actual }) {
  const signature = sign(null, manifestBytes(metadata), key).toString('base64')
  const bytes = Buffer.concat([manifestBytes({ ...metadata, signature }), Buffer.from('\n'), payload])
  const { manifest } = verifyRelease(bytes, actual)
  return { bytes, manifest }
}

// Only the ordinary build job runs the compiler and assembles the unsigned input.
if (import.meta.main) {
  const { version } = releaseVersion(JSON.parse(readSource('package.json')))
  const { metadata, payload } = workbenchPayload(version, 'Spark Harness ' + version)
  mkdirSync('dist/update-input', { recursive: true })
  writeFileSync('dist/update-input/workbench.bin', Buffer.concat([manifestBytes(metadata), Buffer.from('\n'), payload]), { flag: 'wx' })
}
