import {
  copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, renameSync, rmdirSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { buildAdmin } from './build-admin.mjs'

// The relay is a separate trust boundary. Ship neither the SDK nor the workbench.
const files = [
  'LICENSE', 'src/main.ts', 'src/shared/team.ts', 'src/shared/database.ts', 'src/shared/environment.ts',
  'src/shared/android-version.ts', 'src/relay/android-manifest.ts', 'src/relay/apk.ts',
  'src/shared/desktop-release.ts', 'src/shared/mobile-wire.ts', 'src/shared/notifications.ts', 'src/shared/relay-http.ts',
  'src/shared/model-endpoint.ts', 'src/shared/release.ts', 'src/shared/release-bundle.ts', 'src/shared/upload.ts',
  'src/relay/accounts.ts', 'src/relay/desktop-files.ts', 'src/relay/desktop-releases.ts',
  'src/relay/admin.ts', 'src/relay/audit.ts', 'src/relay/contacts.ts', 'src/relay/dingtalk.ts',
  'src/relay/dingtalk-provider.ts', 'src/relay/events.ts', 'src/relay/http.ts', 'src/relay/index.ts',
  'src/relay/installers.ts', 'src/relay/login.ts', 'src/relay/messages.ts', 'src/relay/mobile.ts',
  'src/relay/official.ts', 'src/relay/official-response.ts', 'src/relay/official-settings.ts',
  'src/relay/release-bundle.ts', 'src/relay/release-catalog.ts', 'src/relay/releases.ts', 'src/relay/uploads.ts',
]

function source(file) {
  if (!lstatSync(file).isFile() || realpathSync(file) !== resolve(file)) {
    throw new Error('Expected a regular file with no symlinks: ' + file)
  }
  return file
}

const project = JSON.parse(readFileSync(source('package.json'), 'utf8'))
const lock = JSON.parse(readFileSync(source('package-lock.json'), 'utf8'))
const zod = lock.packages['node_modules/zod']
if (!zod.integrity || Object.keys(zod.dependencies ?? {}).length) {
  throw new Error('Review the relay dependency closure before packaging this version of zod')
}
const out = 'dist/relay'
const manifest = {
  name: 'spark-harness-relay', version: project.version, private: true,
  type: 'module', license: project.license, engines: project.engines,
  scripts: { start: 'node src/main.ts relay' },
  dependencies: { zod: zod.version },
}
function prepare(stage) {
  for (const file of files) {
    const target = join(stage, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(source(file), target)
  }
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  writeFileSync(join(stage, 'package-lock.json'), JSON.stringify({
    name: manifest.name, version: manifest.version, lockfileVersion: lock.lockfileVersion,
    requires: true, packages: { '': manifest, 'node_modules/zod': zod },
  }, null, 2) + '\n')
}

// Reuse an identical package, but never walk untrusted subtrees of a previous output.
function identical(stage, current) {
  const entries = readdirSync(stage, { withFileTypes: true })
  if (entries.length !== readdirSync(current).length) return false
  return entries.every(entry => {
    const next = join(stage, entry.name)
    const old = join(current, entry.name)
    const stat = lstatSync(old, { throwIfNoEntry: false })
    if (entry.isDirectory()) return stat?.isDirectory() && identical(next, old)
    return stat?.isFile() && stat.size === lstatSync(next).size && readFileSync(next).equals(readFileSync(old))
  })
}

mkdirSync('dist', { recursive: true })
if (!lstatSync('dist').isDirectory()) throw new Error('Expected dist to be a directory, not a link')
const work = mkdtempSync('dist/.relay-backup-')
const stage = join(work, 'next')
const previous = join(work, 'relay')
try {
  prepare(stage)
  await buildAdmin(join(stage, 'dist'))
  const old = lstatSync(out, { throwIfNoEntry: false })
  if (old && !old.isDirectory()) throw new Error('Expected a real directory: ' + out)
  if (!old || !identical(stage, out)) {
    // An old package might contain local data. Never delete it or merge it into a release.
    if (old) renameSync(out, previous)
    try {
      renameSync(stage, out)
    } catch (error) {
      if (old && !lstatSync(out, { throwIfNoEntry: false })) renameSync(previous, out)
      throw error
    }
  }
} finally {
  rmSync(stage, { recursive: true, force: true })
  if (lstatSync(previous, { throwIfNoEntry: false })) console.warn('旧中转目录已保留：' + previous)
  else rmdirSync(work)
}
