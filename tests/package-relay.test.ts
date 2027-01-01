import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

test('Caddy extends the write idle window only for public installer files', () => {
  const config = readFileSync('Caddyfile', 'utf8')
  const download = /^\s*timeouts\s+\/v1\/downloads\/\*\s*\{\s*write_timeout\s+5m\s*\}/m
  assert.match(config, download)
  assert.doesNotMatch(config.replace(download, ''), /^\s*(?:write_timeout|write_idle)\b/m)
})

test('standalone relay: publish a fresh package from the Docker inputs without losing old data', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'spark-package-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const script = 'scripts/package-relay.mjs'
  const build = () => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' })
  const inputs = readFileSync('.dockerignore', 'utf8').split(/\r?\n/).filter(s => s.startsWith('!')).map(s => s.slice(1))
  const runtime = [
    'LICENSE', 'package.json', 'package-lock.json', 'src/main.ts', 'src/relay/accounts.ts', 'src/relay/admin.ts',
    'src/relay/android-manifest.ts', 'src/relay/apk.ts', 'src/shared/android-version.ts',
    'src/relay/audit.ts', 'src/relay/contacts.ts', 'src/relay/dingtalk.ts', 'src/relay/dingtalk-provider.ts',
    'src/relay/desktop-files.ts', 'src/relay/desktop-releases.ts', 'src/shared/desktop-release.ts',
    'src/relay/events.ts', 'src/relay/http.ts', 'src/relay/index.ts', 'src/relay/installers.ts', 'src/relay/login.ts',
    'src/relay/messages.ts', 'src/relay/mobile.ts', 'src/relay/release-bundle.ts', 'src/relay/release-catalog.ts',
    'src/relay/official.ts', 'src/relay/official-response.ts', 'src/relay/official-settings.ts', 'src/shared/model-endpoint.ts',
    'src/relay/releases.ts', 'src/relay/uploads.ts', 'src/shared/upload.ts',
    'src/shared/database.ts', 'src/shared/environment.ts', 'src/shared/mobile-wire.ts', 'src/shared/notifications.ts',
    'src/shared/relay-http.ts', 'src/shared/release.ts', 'src/shared/release-bundle.ts', 'src/shared/team.ts',
  ]
  assert.deepEqual(inputs.sort(), [
    ...runtime, script, 'scripts/build-admin.mjs', 'web/public/spark.svg', 'web/src/service-message.ts',
    'web/src/admin/index.html',
    'web/src/admin/download.html', 'web/src/admin/download.tsx', 'web/src/admin/download.css', 'web/src/admin/format.ts',
    'web/src/admin/admin.css', 'web/src/admin/admin.tsx', 'web/src/admin/api.ts', 'web/src/admin/requestDeadline.ts',
    'web/src/admin/transport.ts', 'web/src/admin/upload.ts',
    'web/src/admin/icons.tsx', 'web/src/admin/controls.tsx', 'web/src/admin/dialogs.tsx',
    'web/src/admin/Releases.tsx', 'web/src/admin/ReleaseBundle.tsx', 'web/src/admin/ReleaseDrawer.tsx',
    'web/src/admin/Accounts.tsx', 'web/src/admin/Login.tsx', 'web/src/admin/Official.tsx', 'web/src/admin/Audit.tsx', 'web/src/admin/console.css',
  ].sort())
  const docker = readFileSync('Dockerfile', 'utf8').replace(/\\\r?\n/g, ' ')
  assert.match(docker, /^COPY web\/src\/service-message\.ts web\/src\/$/m)
  const shared = docker.split(/\r?\n/).filter(line => /^COPY .* src\/shared\/$/.test(line))
    .flatMap(line => line.split(/\s+/).slice(1, -1))
  assert.deepEqual(shared.sort(), inputs.filter(name => name.startsWith('src/shared/')).sort())
  symlinkSync(resolve('node_modules'), join(cwd, 'node_modules'), 'junction')
  for (const name of inputs) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true })
    copyFileSync(name, join(cwd, name))
  }
  const dist = join(cwd, 'dist')
  const out = join(dist, 'relay')
  mkdirSync(join(out, 'src/relay'), { recursive: true })
  writeFileSync(join(out, 'src/relay/obsolete.ts'), 'stale')
  writeFileSync(join(out, 'relay.sqlite'), 'local data')
  writeFileSync(join(cwd, 'src/relay/.env'), 'local file')
  writeFileSync(join(cwd, 'src/relay/unrelated.ts'), 'not a dependency')
  const first = build()
  assert.equal(first.status, 0, first.stderr)
  const backup = readdirSync(dist).find(name => name.startsWith('.relay-backup-'))
  assert.ok(backup)
  assert.equal(readFileSync(join(dist, backup, 'relay/relay.sqlite'), 'utf8'), 'local data')
  const entries = readdirSync(out, { recursive: true, withFileTypes: true }).filter(entry => !entry.isDirectory())
  assert.ok(entries.every(entry => entry.isFile()))
  const files = entries.map(entry => relative(out, join(entry.parentPath, entry.name)))
  assert.deepEqual(files.sort(), [...runtime, 'dist/admin/index.html', 'dist/admin/admin.js',
    'dist/admin/admin.css', 'dist/admin/spark.svg', 'dist/admin/download.html', 'dist/admin/download.js',
    'dist/admin/download.css'].map(name => join(name)).sort())
  const smoke = spawnSync(process.execPath, ['--input-type=module', '--eval',
    "import { createRelay } from './src/relay/index.ts'; createRelay({ database: ':memory:' }).close()",
  ], { cwd: out, encoding: 'utf8' })
  assert.equal(smoke.status, 0, smoke.stderr)
  const download = readFileSync(join(out, 'dist/admin/download.js'), 'utf8')
  assert.match(download, /\/v1\/downloads/)
  assert.match(download, /Android/)
  assert.doesNotMatch(download, /\/v1\/admin|Bearer |Basic |管理令牌|管理员密码/)
  assert.doesNotMatch(readFileSync(join(out, 'dist/admin/download.html'), 'utf8'), /\/admin\//)
  const lock = JSON.parse(readFileSync(join(out, 'package-lock.json'), 'utf8'))
  assert.deepEqual(Object.keys(lock.packages), ['', 'node_modules/zod'])
  assert.deepEqual(lock.packages[''].dependencies, { zod: lock.packages['node_modules/zod'].version })
  assert.equal(lock.packages[''].scripts.start, 'node src/main.ts relay')

  const scriptPath = join(out, 'dist/admin/admin.js')
  const minimal = readFileSync(scriptPath)
  assert.ok(minimal.toString('utf8').startsWith('"use strict";'))
  assert.match(minimal.toString('utf8'), /OpenCode Go API Key/)
  assert.match(minimal.toString('utf8'), /Basic /)
  assert.match(minimal.toString('utf8'), /X-Spark-Upload-Id/)
  assert.doesNotMatch(minimal.toString('utf8'), /Bearer |SPARK_ADMIN_PASSWORD/)
  copyFileSync('tsconfig.json', join(cwd, 'tsconfig.json'))
  const again = build()
  assert.equal(again.status, 0, again.stderr)
  assert.ok(readFileSync(scriptPath).equals(minimal), 'Admin bundle must not depend on the checkout tsconfig')
  const original = readFileSync(join(out, 'src/main.ts'))
  const style = join(cwd, 'web/src/admin/admin.css')
  rmSync(style)
  symlinkSync(join(cwd, 'src/relay/.env'), style)
  const unsafe = build()
  assert.notEqual(unsafe.status, 0)
  assert.match(unsafe.stderr, /regular file/)
  rmSync(style)
  copyFileSync('web/src/admin/admin.css', style)
  writeFileSync(join(cwd, 'src/main.ts'), 'new entry')
  const source = join(cwd, 'src/relay/messages.ts')
  rmSync(source)
  symlinkSync(join(cwd, 'src/relay/.env'), source)
  const failed = build()
  assert.notEqual(failed.status, 0)
  assert.match(failed.stderr, /regular file/)
  assert.deepEqual(readFileSync(join(out, 'src/main.ts')), original)
  assert.deepEqual(readdirSync(dist).sort(), [backup, 'relay'])
})
