import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { directory } from './publish.mjs'

// Concurrent launches publish only complete shells. Never replace a version
// another desktop could still be running.
export async function localShell(root, key, prepare) {
  const cache = join(root, '.spark-desktop')
  const target = join(cache, key)
  if (!directory(cache)) await mkdir(cache, { recursive: true, mode: 0o700 })
  if (directory(target)) return target
  const work = await mkdtemp(join(cache, '.prepare-'))
  try {
    const stage = join(work, 'next')
    await prepare(stage, work)
    try { await rename(stage, target) }
    catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code) || !directory(target)) throw error
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
  return target
}
