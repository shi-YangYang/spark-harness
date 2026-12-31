import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { parse } from 'yaml'
import { runtimeFingerprint, wechatRevision } from '../src/updates/runtime.ts'
import { desktopRuntime } from './desktop-runtime.ts'

const { bundleWechatOutbox, crossWindowsWechat, prepareWechatInputs } =
  await import(new URL('../scripts/workbench/wechat.mjs', import.meta.url).href)
const vendor = 'vendor/wx-bridge'
const { sha256, revision, baseRevision, nativeTree } = JSON.parse(readFileSync(join(vendor, 'SOURCE.json'), 'utf8'))
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

function temporary(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spark-wechat-package-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('public WeChat builds supply only the pinned native changes; tracked inputs are checked, not replaced', t => {
  const source = temporary(t)
  const license = readFileSync(join(vendor, 'LICENSE'), 'utf8')
  assert.equal(revision, '38238969f1dd8938f99e4be43ac41305d5c14786')
  assert.equal(revision, wechatRevision)
  assert.equal(baseRevision, 'fd33e32a563943d85558392788e7a00cd6561f0d')
  assert.equal(nativeTree, 'a2d24cae36c8160cc4368e08fe477e6030317791')
  assert.throws(() => prepareWechatInputs(source, 'wrong'), /版本/)
  writeFileSync(join(source, 'LICENSE'), 'other')
  assert.throws(() => prepareWechatInputs(source, baseRevision), /许可证/)
  writeFileSync(join(source, 'LICENSE'), license)
  assert.throws(() => prepareWechatInputs(source, revision), /ENOENT/)
  assert.equal(prepareWechatInputs(source, baseRevision).toString(), license)
  assert.equal(prepareWechatInputs(source, revision).toString(), license)

  const files = readdirSync(source, { recursive: true, withFileTypes: true }).filter(file => file.isFile())
  assert.deepEqual(files.map(file => file.name).sort(),
    ['LICENSE', 'classified_accounts.bin', 'gh_exclusions.bin', 'main.rs', 'mainland_china.bin', 'run_commands.rs'])
  for (const file of Object.keys(sha256).filter(file => !file.startsWith('server/'))) {
    assert.equal(digest(readFileSync(join(source, file))), sha256[file], basename(file))
  }
  const table = join(source, 'native-core/crates/wechat-core/src/data/mainland_china.bin')
  writeFileSync(table, 'changed')
  for (const commit of [baseRevision, revision]) assert.throws(() => prepareWechatInputs(source, commit), /SHA256/)
  assert.equal(readFileSync(table, 'utf8'), 'changed')
  rmSync(table)
  mkdirSync(table)
  assert.throws(() => prepareWechatInputs(source, revision), /regular file/)
})

test('the pinned queue contains only the runtime modules and refuses a changed transitive input', async t => {
  const source = temporary(t)
  const modules = Object.keys(sha256).filter(file => file.startsWith('server/src/'))
  assert.equal(modules.length, 18)
  const files = readdirSync(join(vendor, 'server'), { recursive: true, withFileTypes: true }).filter(file => file.isFile())
  assert.deepEqual(files.map(file => join(file.parentPath, file.name)).sort(), modules.map(file => join(vendor, file)).sort())
  cpSync(join(vendor, 'server'), join(source, 'server'), { recursive: true })
  writeFileSync(join(source, 'server/src/governor/policy.ts'), 'changed')
  const outfile = join(source, 'outbox.mjs')
  await assert.rejects(bundleWechatOutbox(source, outfile), /SHA256.*policy\.ts/)
  assert.equal(existsSync(outfile), false)
})

test('a cross-built Windows component requires an explicit digest and a PE32+ x64 executable', t => {
  const path = join(temporary(t), 'wx.exe')
  const bytes = Buffer.alloc(1024)
  bytes.write('MZ')
  bytes.writeUInt32LE(128, 0x3c)
  bytes.write('PE\0\0', 128)
  bytes.writeUInt16LE(0x8664, 132)
  bytes.writeUInt16LE(2, 150)
  bytes.writeUInt16LE(0x20b, 152)
  function input() {
    writeFileSync(path, bytes)
    return { SPARK_WECHAT_WINDOWS_EXE: path, SPARK_WECHAT_WINDOWS_SHA256: digest(bytes) }
  }
  assert.throws(() => crossWindowsWechat({}), /SPARK_WECHAT_WINDOWS_EXE/)
  assert.throws(() => crossWindowsWechat({ SPARK_WECHAT_WINDOWS_EXE: path }), /SHA256/)
  const env = input()
  assert.deepEqual(crossWindowsWechat(env), bytes)
  bytes.writeUInt16LE(0xaa64, 132)
  assert.throws(() => crossWindowsWechat(input()), /Windows x64/)
  assert.throws(() => crossWindowsWechat(env), /SHA256/)
  bytes.writeUInt32LE(0xffffffff, 0x3c)
  assert.throws(() => crossWindowsWechat(input()), /Windows x64/)
})

test('the installed shell seals the WeChat binary, queue and license; the workbench binds their source revision', async t => {
  const { root, shell, stage } = desktopRuntime(temporary(t))
  const dir = join(root, 'dist/wechat')
  mkdirSync(dir)
  const files = [process.platform === 'win32' ? 'wx.exe' : 'wx', 'outbox.mjs', 'LICENSE']
  for (const file of files) writeFileSync(join(dir, file), file)
  await stage()
  const { verifyRuntime } = createRequire(import.meta.url)(join(shell, 'integrity.cjs'))
  verifyRuntime(root)
  for (const file of files) {
    writeFileSync(join(dir, file), 'changed')
    assert.throws(() => verifyRuntime(root), /重新安装/)
    writeFileSync(join(dir, file), file)
  }

  const { packages } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const kernel = JSON.parse(readFileSync(join(root, 'kernel.json'), 'utf8'))
  const fingerprint = (wechat?: string) => digest(JSON.stringify(
    { launcher: 'spark-workbench/1', packages, kernel, wechat },
    (_, value) => value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value,
  ))
  const runtime = runtimeFingerprint(root)
  assert.equal(runtime, fingerprint(wechatRevision))
  assert.notEqual(runtime, fingerprint())
})

test('desktop builds overlap, settle before cleanup and merge only after both succeed', async t => {
  const { assembleRuntime } = await import(new URL('../scripts/workbench/distribution-runtime.mjs', import.meta.url).href)
  for (const failure of ['', 'wechat', 'workbench']) {
    const work = temporary(t)
    const runtime = join(work, 'runtime')
    const plugin = join(runtime, 'dist/wechat')
    const started: string[] = []
    const gate = Promise.withResolvers<void>()
    let settled = false
    const pending = assembleRuntime(work, async (dir: string) => {
      started.push('wechat')
      mkdirSync(join(dir, 'wechat'))
      writeFileSync(join(dir, 'wechat/wx'), 'native')
      if (failure === 'wechat') throw new Error(failure)
      await gate.promise
    }, async () => {
      started.push('workbench')
      mkdirSync(join(runtime, 'dist'), { recursive: true })
      if (failure === 'workbench') throw new Error(failure)
      await gate.promise
      return runtime
    }).finally(() => { settled = true })
    const result = failure ? assert.rejects(pending, { message: failure }) : pending
    await setImmediate()
    assert.deepEqual(started, ['wechat', 'workbench'])
    assert.equal(settled, false)
    assert.equal(existsSync(plugin), false)
    gate.resolve()
    if (failure) {
      await result
      assert.equal(existsSync(plugin), false)
    } else {
      assert.equal(await result, runtime)
      assert.equal(readFileSync(join(plugin, 'wx'), 'utf8'), 'native')
    }
  }
})

test('only the explicit developer build and complete desktop packaging prepare WeChat', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(scripts['build:wechat'], 'node scripts/workbench/wechat.mjs')
  assert.doesNotMatch(scripts.build + scripts.dev + scripts['build:relay'], /wechat|cargo/)
  assert.doesNotMatch(readFileSync('scripts/workbench/build.mjs', 'utf8'), /stageWechat|build:wechat/)
  assert.match(readFileSync('scripts/workbench/distribution-runtime.mjs', 'utf8'), /stageWechat\(dir, target\)/)
  const { jobs } = parse(readFileSync('.github/workflows/release.yml', 'utf8'))
  assert.equal(jobs.package.env.RUSTUP_TOOLCHAIN, '1.99.0')
  assert.match(JSON.stringify(jobs.package.steps), /rustup toolchain install.*cmake --version/)
  const cache = jobs.package.steps.find((step: { uses?: string }) => step.uses?.startsWith('actions/cache@'))
  assert.equal(cache.uses, 'actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9')
  assert.deepEqual(cache.with, {
    path: '${{ runner.temp }}/spark-wx-build',
    key: "spark-wx-v1-${{ matrix.runner }}-${{ matrix.target }}-${{ env.RUSTUP_TOOLCHAIN }}-${{ hashFiles('src/updates/runtime.ts', 'scripts/workbench/wechat.mjs', 'vendor/wx-bridge/**') }}",
  })
  const installer = jobs.package.steps.find((step: { id?: string }) => step.id === 'installer')
  assert.equal(installer.env.CARGO_BUILD_BUILD_DIR, cache.with.path)
  assert.doesNotMatch(JSON.stringify(jobs.workbench), /rustup|cargo|build:wechat/)
})
