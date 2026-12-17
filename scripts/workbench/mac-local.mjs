import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { URL } from 'node:url'
import { promisify } from 'node:util'
import { directory } from './publish.mjs'

const run = promisify(execFile)
const name = 'Spark Harness'
const identifier = 'com.sparkharness.desktop.local'
const binary = 'Contents/MacOS/Electron'

// The Dock reads the running bundle, not app.setName(). Reuse the CLI runtime
// unchanged inside a local shell: its executable must stay named Electron.
export async function localMacElectron(root, executable, signal) {
  const original = resolve(executable, '../../..')
  const logo = readFileSync(join(root, 'dist/web/spark.png'))
  const key = createHash('sha256')
    .update(readFileSync(join(original, 'Contents/Info.plist')))
    .update(readFileSync(executable)).update(logo)
    .update(readFileSync(import.meta.filename))
    .update(readFileSync(new URL('./mac-icon.mjs', import.meta.url))).digest('hex')
  const cache = join(root, '.spark-desktop')
  const target = join(cache, key)
  const app = join(target, name + '.app')
  const options = { env: {}, signal }
  if (!directory(cache)) await mkdir(cache, { recursive: true, mode: 0o700 })
  if (!directory(target)) {
    const work = await mkdtemp(join(cache, '.prepare-'))
    try {
      const { macIcon } = await import('./mac-icon.mjs')
      const stage = join(work, 'next')
      const bundle = join(stage, name + '.app')
      const contents = join(bundle, 'Contents')
      signal.throwIfAborted()
      await cp(original, bundle, {
        recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
      })
      await run('/usr/libexec/PlistBuddy', [
        '-c', 'Set :CFBundleName ' + name, '-c', 'Set :CFBundleDisplayName ' + name,
        '-c', 'Set :CFBundleIdentifier ' + identifier, join(contents, 'Info.plist'),
      ], options)
      await rename(await macIcon(work, logo), join(contents, 'Resources/electron.icns'))
      await run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', bundle], options)
      // Concurrent launches publish only completed bundles. Never replace
      // an existing version another desktop could still be running.
      try { await rename(stage, target) }
      catch (error) {
        if (!['EEXIST', 'ENOTEMPTY'].includes(error.code) || !directory(target)) throw error
      }
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  }
  await run('/usr/bin/codesign', ['--verify', '--strict', '-R=identifier "' + identifier + '"', app], options)
  return join(app, binary)
}
