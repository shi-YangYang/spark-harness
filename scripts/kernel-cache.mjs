import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { kernelIdentity, kernelIntact } from '../src/kernel-contract.ts'

export function kernelBuildKey(root) {
  const key = createHash('sha256').update([process.platform, process.arch, process.version].join(':'))
  for (const file of [
    'package.json', 'package-lock.json', 'node_modules/.package-lock.json', 'vendor/dsh-unregulated/SOURCE.json',
    'scripts/workbench/package-unregulated.mjs', 'scripts/workbench/publish.mjs',
    'scripts/build-kernel.mjs', 'scripts/kernel-patch.mjs', 'scripts/kernel-preflight.mjs',
    'scripts/kernel-runtime.mjs', 'scripts/kernel-cache.mjs', 'src/kernel-contract.ts',
    'src/kernel-plugin/unregulated.js',
  ]) key.update(readFileSync(join(root, file)))
  return key.digest('hex')
}

// The runtime contract checks critical entrypoints. The build cache also covers
// lazy modules, native executables and assets without hashing them on app launch.
export function runtimeDigest(root) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  function visit(relative) {
    const path = join(root, relative)
    const info = lstatSync(path)
    if (info.isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(relative + '/' + name)
      return
    }
    if (!info.isFile()) throw new Error('Unexpected file in kernel: ' + relative)
    hash.update(JSON.stringify([relative, info.mode & 0o111, info.size]))
    const fd = openSync(path, 'r')
    try {
      let bytes
      while ((bytes = readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, bytes))
    } finally { closeSync(fd) }
  }
  visit('node_modules')
  return hash.digest('hex')
}

/** A reusable cache must carry the complete, structurally valid patch report. */
export function validPatchReport(report) {
  if (!Array.isArray(report) || report.length !== kernelIdentity.patches) return false
  const ids = new Set()
  for (const row of report) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false
    if (!Number.isInteger(row.patch_id) || typeof row.name !== 'string' || typeof row.status !== 'string' || !row.status) return false
    for (const field of ['applied', 'already', 'missing']) {
      if (!Number.isInteger(row[field]) || row[field] < 0) return false
    }
    if (ids.has(row.patch_id)) return false
    ids.add(row.patch_id)
  }
  return true
}

export function reusableKernel(root, key) {
  try {
    const stamp = readFileSync(join(root, 'build-key'), 'utf8')
    if (!stamp.startsWith(key + ':') || !kernelIntact(root)) return false
    const report = JSON.parse(readFileSync(join(root, 'patch-report.json'), 'utf8'))
    return validPatchReport(report) && stamp === key + ':' + runtimeDigest(root)
  } catch { return false }
}
