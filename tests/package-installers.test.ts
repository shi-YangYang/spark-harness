import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { desktopRuntime } from './desktop-runtime.ts'

const scripts = new URL('../scripts/workbench/', import.meta.url)
const { installerInventory } = await import(new URL('distribution-windows.mjs', scripts).href)

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spark installers ')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('the shell binds the target Node and runtime to two independent hashes without copying sources', async t => {
  const { root, shell: dir, project, stage } = desktopRuntime(fixture(t), 'win32')
  await stage()
  assert.deepEqual(readdirSync(dir).sort(), [
    'access.cjs', 'desktop.cjs', 'geometry.cjs', 'integrity.cjs', 'integrity.json',
    'main.cjs', 'menu.cjs', 'package.json', 'packaged.cjs',
    'preload.cjs', 'renderer.cjs', 'upgrade.cjs', 'workbench.cjs',
  ])
  const integrity = JSON.parse(readFileSync(join(dir, 'integrity.json'), 'utf8'))
  assert.deepEqual(Object.keys(integrity).sort(), ['code', 'kernel'])
  assert.equal(integrity.kernel, createHash('sha256').update(readFileSync(join(root, 'kernel.json'))).digest('hex'))
  assert.match(integrity.code, /^[a-f0-9]{64}$/)
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')), {
    name: project.name, version: project.version, license: project.license, main: 'main.cjs',
  })
})

test('shell staging rejects unsafe kernel paths and invalid file hashes before publishing', async t => {
  const { root, entry, stage, hash } = desktopRuntime(fixture(t))
  const kernel = JSON.parse(readFileSync(join(root, 'kernel.json'), 'utf8'))
  writeFileSync(join(root, 'kernel.json'), JSON.stringify({ ...kernel, dsh: '0.3.0-rc.1' }))
  await assert.rejects(stage(), /内核版本/)
  for (const file of ['node_modules/../' + entry, 'node_modules//example/data.json', entry]) {
    const files = { [file]: file === entry ? '0'.repeat(64) : hash }
    writeFileSync(join(root, 'kernel.json'), JSON.stringify({ ...kernel, files }))
    await assert.rejects(stage(), /重新安装/)
  }
})

test('Windows cleanup visits only enumerated paths, children before parents, and refuses linked trees', t => {
  const root = fixture(t)
  const payload = join(root, 'payload')
  mkdirSync(join(payload, 'resources/runtime'), { recursive: true })
  writeFileSync(join(payload, 'resources/runtime/a$5.js'), '')
  const { checks, cleanup } = installerInventory(payload)
  assert.ok(checks.includes('StrCpy $0 "$Tree\\resources\\runtime"'))
  assert.deepEqual(cleanup.split('\n'), [
    'Delete "$Tree\\resources\\runtime\\a$$5.js"', 'RMDir "$Tree\\resources\\runtime"', 'RMDir "$Tree\\resources"',
  ])
  symlinkSync(root, join(payload, 'linked'), 'junction')
  assert.throws(() => installerInventory(payload), /不允许链接/)
})

test('installer publication pairs checksums, preserves old releases and refuses linked output', t => {
  const root = fixture(t)
  const installers = join(root, 'dist/installers')
  mkdirSync(installers, { recursive: true })
  writeFileSync(join(installers, 'old.dmg'), 'old')
  const publish = (file: string) => spawnSync(process.execPath, ['--input-type=module', '-e',
    'import { publishInstaller } from ' + JSON.stringify(new URL('dist.mjs', scripts).href)
      + '; await publishInstaller(process.argv[1])', file,
  ], { cwd: root, encoding: 'utf8' })
  writeFileSync(join(root, 'current.exe'), 'current')
  const result = publish('current.exe')
  assert.equal(result.status, 0, result.stderr)
  const expected = createHash('sha256').update('current').digest('hex')
  assert.equal(readFileSync(join(installers, 'current.exe.sha256'), 'utf8'), expected + '  current.exe\n')
  writeFileSync(join(root, 'current.exe'), 'changed')
  assert.match(publish('current.exe').stderr, /发行文件已存在/)
  assert.equal(readFileSync(join(installers, 'current.exe'), 'utf8'), 'current')
  assert.equal(readFileSync(join(installers, 'old.dmg'), 'utf8'), 'old')
  rmSync(installers, { recursive: true })
  symlinkSync(root, installers, 'junction')
  assert.match(publish('current.exe').stderr, /real directory/)
})
