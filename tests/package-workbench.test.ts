import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'spark-workbench-build-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const path = (file: string) => join(cwd, file)
  return {
    path,
    write(file: string, value: string) {
      mkdirSync(dirname(path(file)), { recursive: true })
      writeFileSync(path(file), value)
    },
    read: (file: string) => readFileSync(path(file), 'utf8'),
    list: (dir: string) => readdirSync(path(dir)).sort(),
    run: (...args: string[]) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8' }),
  }
}

test('the compiled SDK policy cannot register a second spark-harness browser client', async t => {
  const f = fixture(t)
  const { stageSdkPolicy } = await import(new URL('../scripts/workbench/publish.mjs', import.meta.url).href)
  f.write('dist/src/sdk/program-files.js', 'export {}')
  stageSdkPolicy(f.path('dist'))
  const boundary = JSON.parse(f.read('dist/src/sdk/package.json'))
  assert.equal(boundary.type, 'module')
  assert.notEqual(boundary.name, 'spark-harness')
  assert.equal(boundary.dsh, undefined)
  assert.match(f.read('dist/src/sdk/program-files.patch.yml'), /program-files\.js/)
})

test('dev runs the source entry only after preparation and preserves the compiled server', t => {
  const f = fixture(t)
  const dev = () => f.run('scripts/workbench/dev.mjs', 'studio')
  cpSync('scripts/workbench', f.path('scripts/workbench'), { recursive: true })
  cpSync('scripts/build-admin.mjs', f.path('scripts/build-admin.mjs'))
  cpSync('src/shared/android-version.ts', f.path('src/shared/android-version.ts'))
  cpSync('src/shared/upload.ts', f.path('src/shared/upload.ts'))
  cpSync('web/src/service-message.ts', f.path('web/src/service-message.ts'))
  cpSync('web/src/admin', f.path('web/src/admin'), { recursive: true })
  cpSync('web/src/entry', f.path('web/src/entry'), { recursive: true })
  cpSync('web/src/friends/account-handle.ts', f.path('web/src/friends/account-handle.ts'))
  symlinkSync(resolve('node_modules'), f.path('node_modules'), 'junction')
  f.write('package.json', JSON.stringify({ name: 'fixture', type: 'module', exports: { './client': './dist/web/client.js' } }))
  f.write('vendor/dsh-unregulated/SOURCE.json', JSON.stringify({ version: 'test', files: {} }))
  f.write('web/src/plugin.tsx', 'export const fixture = true')
  f.write('web/public/spark.svg', 'original')
  f.write('web/public/spark.png', 'image')
  f.write('scripts/build-kernel.mjs', '')
  f.write('src/main.ts', 'const mode: string = process.argv[2]; console.log("source", mode)')
  f.write('dist/src/main.js', 'throw new Error("stale production entry")')

  const started = dev()
  assert.equal(started.status, 0, started.stderr)
  assert.match(started.stdout, /source studio/)
  assert.equal(f.read('dist/src/main.js'), 'throw new Error("stale production entry")')
  assert.deepEqual(f.list('dist/web'), ['client.js', 'entry', 'spark.png', 'spark.svg'])
  assert.deepEqual(f.list('dist/web/entry'), ['index.html', 'login.css', 'login.js', 'monitor.js'])
  assert.deepEqual(f.list('dist/admin'),
    ['admin.css', 'admin.js', 'download.css', 'download.html', 'download.js', 'index.html', 'spark.svg'])
  assert.deepEqual(f.list('dist/vendor/dsh-unregulated'), ['SOURCE.json'])

  f.write('web/public/spark.svg', 'updated')
  f.write('scripts/build-kernel.mjs', 'throw new Error("preflight failed")')
  const failed = dev()
  assert.notEqual(failed.status, 0)
  assert.match(failed.stderr, /preflight failed/)
  assert.doesNotMatch(failed.stdout, /source studio/)
  assert.equal(f.read('dist/web/spark.svg'), 'original')
  assert.equal(f.read('dist/admin/spark.svg'), 'original')
})

test('workbench publish reverses earlier replacements if the last staged directory cannot be moved', t => {
  const f = fixture(t)
  const outputs = ['src', 'vendor/dsh-unregulated', 'web']
  const helper = new URL('../scripts/workbench/publish.mjs', import.meta.url).href
  const publish = () => f.run('--input-type=module', '-e', `
    import { cpSync } from 'node:fs'
    import { publish } from ${JSON.stringify(helper)}
    await publish(${JSON.stringify(outputs)}, stage => cpSync('prepared', stage, { recursive: true }))
  `)
  for (const name of outputs) f.write('dist/' + name + '/old', name)
  f.write('dist/relay/data', 'separate')
  f.write('dist/vendor/other', 'unrelated')
  f.write('prepared/src/main.js', 'new')
  f.write('prepared/vendor/dsh-unregulated/LICENSE', 'new')
  // The final rename fails after the first two swaps and the backup of the old Web bundle.
  const failed = publish()
  assert.notEqual(failed.status, 0)
  assert.match(failed.stderr, /ENOENT.*rename.*web/)
  for (const name of outputs) assert.equal(f.read('dist/' + name + '/old'), name)
  assert.deepEqual(f.list('dist'), ['relay', 'src', 'vendor', 'web'])

  f.write('prepared/web/client.js', 'new')
  const retry = publish()
  assert.equal(retry.status, 0, retry.stderr)
  assert.deepEqual(f.list('dist/src'), ['main.js'])
  assert.deepEqual(f.list('dist/vendor/dsh-unregulated'), ['LICENSE'])
  assert.deepEqual(f.list('dist/web'), ['client.js'])
  assert.equal(f.read('dist/relay/data'), 'separate')
  assert.equal(f.read('dist/vendor/other'), 'unrelated')
  assert.deepEqual(f.list('dist'), ['relay', 'src', 'vendor', 'web'])
})

test('resource packaging trusts only listed regular files and refuses linked output ancestors', t => {
  const f = fixture(t)
  const build = () => f.run(resolve('scripts/workbench/package-unregulated.mjs'))
  const source = 'vendor/dsh-unregulated/'
  const files = { 'docs/README.md': createHash('sha256').update('sample').digest('hex') }
  const manifest = JSON.stringify({ version: 'test', files })
  f.write(source + 'SOURCE.json', manifest)
  f.write(source + 'docs/README.md', 'sample')
  f.write(source + '.env', 'local')
  const first = build()
  assert.equal(first.status, 0, first.stderr)
  assert.deepEqual(f.list('dist/' + source), ['SOURCE.json', 'docs'])
  assert.equal(f.read('dist/' + source + 'SOURCE.json'), manifest)

  f.write('private/README.md', 'sample')
  rmSync(f.path(source + 'docs'), { recursive: true })
  symlinkSync(f.path('private'), f.path(source + 'docs'), 'dir')
  assert.match(build().stderr, /regular file/)
  assert.equal(f.read('dist/' + source + 'docs/README.md'), 'sample')
  rmSync(f.path(source + 'docs'))
  f.write(source + 'docs/README.md', 'sample')
  rmSync(f.path('dist/vendor'), { recursive: true })
  symlinkSync(f.path('private'), f.path('dist/vendor'), 'dir')
  assert.match(build().stderr, /real directory/)
  assert.deepEqual(f.list('private'), ['README.md'])
  assert.deepEqual(f.list('dist'), ['vendor'])
})
