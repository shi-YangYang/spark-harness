import assert from 'node:assert/strict'
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

const { copyKernelRuntime } = await import(new URL('../scripts/kernel-runtime.mjs', import.meta.url).href)
const { runtimeDigest } = await import(new URL('../scripts/kernel-cache.mjs', import.meta.url).href)

function fixture(t: TestContext, dependencies: string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spark runtime-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const app = { name: 'app', dependencies: Object.fromEntries(dependencies.map(name => [name, '*'])) }
  const packages: Record<string, object> = { '': app }
  const write = (file: string, body: string) => {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
  }
  write('package.json', JSON.stringify(app))
  return {
    root, write,
    pkg(path: string, fields: object = {}) {
      const name = path.split('/node_modules/').at(-1)
      const manifest = { name, version: '1', integrity: 'locked-' + name, ...fields }
      packages['node_modules/' + path] = manifest
      write('node_modules/' + path + '/package.json', JSON.stringify(manifest))
      write('node_modules/' + path + '/index.js', 'module.exports = ' + JSON.stringify(path))
    },
    build(dir = 'stage', platform = 'win32') {
      const stage = join(root, dir)
      mkdirSync(stage)
      write('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages }))
      write('node_modules/.package-lock.json', JSON.stringify({ packages }))
      copyKernelRuntime({ root, stage, platform, arch: 'x64' })
      return stage
    },
  }
}

test('runtime stages only locked production packages with target binaries and live plugin resources', t => {
  const f = fixture(t, ['@deepseek-ai/plugin', 'node-pty', 'koffi'])
  f.pkg('@deepseek-ai/plugin', {
    dependencies: { debug: '1' }, peerDependencies: { peer: '1' },
    optionalDependencies: { '@deepseek-ai/dsh-cua-windows': '1', mac: '1', other: '1' },
  })
  f.pkg('peer')
  f.pkg('@deepseek-ai/dsh-cua-windows', { optional: true, os: ['win32'], cpu: ['x64'] })
  f.pkg('mac', { optional: true, os: ['darwin'] })
  f.pkg('other', { optional: true, cpu: ['arm64'] })
  f.pkg('debug')
  f.pkg('node-pty')
  f.pkg('koffi')
  f.pkg('electron', { dev: true })
  f.pkg('orphan')
  const kept = [
    'debug/src/index.js', '@deepseek-ai/plugin/lib/types/api.js', '@deepseek-ai/plugin/skills/run.ts',
    '@deepseek-ai/plugin/docs/DETAIL.zh.md', '@deepseek-ai/plugin/resources/schema.sql', '@deepseek-ai/plugin/LICENSE',
    'node-pty/prebuilds/win32-x64/conpty.node', 'debug/dist/providers/data/.manifest.json',
    '@deepseek-ai/dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.exe',
    'koffi/src/koffi/src/static.cjs', 'koffi/src/koffi/src/static.js',
  ]
  const skipped = [
    'node-pty/prebuilds/darwin-arm64/pty.node', 'node-pty/prebuilds/win32-x64/conpty.pdb', '.bin/tool',
    '@deepseek-ai/plugin/node_modules/local/index.js', '@deepseek-ai/plugin/src/client.tsx',
    '@deepseek-ai/dsh-cua-windows/native/bin/win-arm64/LICENSE', 'koffi/src/koffi/src/call.cc',
    'debug/test/debug.js', 'debug/.env', 'debug/index.js.map', 'debug/types.d.mts',
  ]
  for (const file of [...kept, ...skipped]) f.write('node_modules/' + file, file)
  const stage = f.build()
  const modules = join(stage, 'node_modules')
  for (const file of kept) assert.equal(readFileSync(join(modules, file), 'utf8'), file)
  for (const file of [...skipped, 'orphan', 'electron', 'mac', 'other']) assert.ok(!existsSync(join(modules, file)), file)
  assert.ok(existsSync(join(modules, 'peer/index.js')))
  const original = runtimeDigest(stage)
  f.write('stage/node_modules/@deepseek-ai/plugin/resources/schema.sql', 'changed')
  assert.notEqual(runtimeDigest(stage), original)
})

test('macOS stages executable helpers, including when npm install scripts were disabled', { skip: process.platform === 'win32' }, t => {
  const f = fixture(t, ['node-pty', 'tool'])
  f.pkg('node-pty')
  f.pkg('tool')
  const helper = 'node_modules/node-pty/prebuilds/darwin-x64/spawn-helper'
  const binary = 'node_modules/tool/bin/program'
  f.write(helper, 'helper')
  f.write(binary, 'program')
  chmodSync(join(f.root, helper), 0o644)
  chmodSync(join(f.root, binary), 0o755)
  const stage = f.build('mac', 'darwin')
  assert.equal(statSync(join(f.root, helper)).mode & 0o777, 0o644)
  for (const file of [helper, binary]) assert.equal(statSync(join(stage, file)).mode & 0o111, 0o111)
})

test('identical scoped Zod leaves share one copy without shadowing Spark in ESM or CJS', async t => {
  const plugins = ['@deepseek-ai/one', '@deepseek-ai/two']
  const f = fixture(t, ['zod', ...plugins])
  f.pkg('zod', { version: '2', integrity: 'root' })
  for (const name of plugins) {
    f.pkg(name, { dependencies: { zod: '1' }, type: 'module' })
    f.pkg(name + '/node_modules/zod')
    f.write('node_modules/' + name + '/index.js', 'export { default } from "zod"')
  }
  const stage = f.build()
  const main = createRequire(join(stage, 'package.json'))
  assert.equal(main('zod'), 'zod')
  for (const name of plugins) {
    const entry = main.resolve(name)
    assert.equal(createRequire(entry).resolve('zod'), join(stage, 'node_modules/@deepseek-ai/node_modules/zod/index.js'))
    assert.equal((await import(pathToFileURL(entry).href)).default, '@deepseek-ai/one/node_modules/zod')
  }

  f.pkg('@deepseek-ai/two/node_modules/zod', { integrity: 'different' })
  const split = createRequire(join(f.build('split'), 'package.json'))
  for (const name of plugins) assert.equal(createRequire(split.resolve(name))('zod'), name + '/node_modules/zod')
})

test('a missing nested dependency, stale installation or linked package cannot be borrowed from elsewhere', t => {
  const f = fixture(t, ['consumer'])
  f.pkg('consumer', { dependencies: { helper: '1' } })
  f.write('node_modules/helper/package.json', '{}')
  assert.throws(() => f.build('missing'), /Missing locked runtime dependency: helper/)
  f.pkg('helper', { dev: true })
  assert.throws(() => f.build('dev'), /Missing locked runtime dependency: helper/)
  f.pkg('helper')
  f.write('node_modules/helper/package.json', '{"name":"helper","version":"2"}')
  assert.throws(() => f.build('stale'), /disagrees/)
  f.pkg('helper')
  symlinkSync(join(f.root, 'node_modules/helper'), join(f.root, 'node_modules/consumer/linked'), 'junction')
  assert.throws(() => f.build('linked'), /Unsupported runtime file/)
})
