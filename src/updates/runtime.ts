import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { kernelLayout } from '../kernel.ts'
import { assertKernelLock, readKernelManifest } from '../kernel-contract.ts'

// Native and queue components ship only with the installation, not a workbench update.
export const wechatRevision = 'ad7c5206e6e89c7d7c2e337669cb9b46231bb1ab'

/** Bind to the original installation, not the currently active update directory. */
export function runtimeFingerprint(root: string) {
  const read = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8'))
  const { packages } = read('package-lock.json')
  assertKernelLock(packages)
  const kernel = readKernelManifest(kernelLayout(root).kernel)
  // The kernel build-key covers the raw lockfile (including the application version).
  // Use the actual kernel outputs and stable package entries instead.
  delete packages[''].version
  const runtime = { launcher: 'spark-workbench/1', packages, kernel, wechat: wechatRevision }
  const normalized = JSON.stringify(runtime, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  })
  return createHash('sha256').update(normalized).digest('hex')
}
