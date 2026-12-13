import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { test } from 'node:test'

test('standalone relay: publish a fresh package from the Docker inputs without losing old data', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'spark-package-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const script = 'scripts/package-relay.mjs'
  const build = () => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' })
  const inputs = readFileSync('.dockerignore', 'utf8').split(/\r?\n/).filter(s => s.startsWith('!')).map(s => s.slice(1))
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
  assert.deepEqual(files.sort(), inputs.filter(input => input !== script).map(name => join(name)).sort())
  const lock = JSON.parse(readFileSync(join(out, 'package-lock.json'), 'utf8'))
  assert.deepEqual(Object.keys(lock.packages), ['', 'node_modules/zod'])
  assert.deepEqual(lock.packages[''].dependencies, { zod: lock.packages['node_modules/zod'].version })
  assert.equal(lock.packages[''].scripts.start, 'node src/main.ts relay')

  const again = build()
  assert.equal(again.status, 0, again.stderr)
  const original = readFileSync(join(out, 'src/main.ts'))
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
