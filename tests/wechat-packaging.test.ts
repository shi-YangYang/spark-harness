import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parse } from 'yaml'
import { runtimeFingerprint, wechatRevision } from '../src/updates/runtime.ts'
import { desktopRuntime } from './desktop-runtime.ts'

const { crossWindowsWechat, prepareWechatInputs } = await import(new URL('../scripts/workbench/wechat.mjs', import.meta.url).href)
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

function temporary(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spark-wechat-package-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('only the three pinned build inputs are added to the clean source tree', t => {
  const source = temporary(t)
  const license = readFileSync('vendor/wx-bridge/LICENSE', 'utf8').replaceAll('\r\n', '\n')
  writeFileSync(join(source, 'LICENSE'), 'other')
  assert.throws(() => prepareWechatInputs(source), /许可证/)
  writeFileSync(join(source, 'LICENSE'), license)
  assert.equal(prepareWechatInputs(source).toString(), license)

  const { sha256, revision } = JSON.parse(readFileSync('vendor/wx-bridge/SOURCE.json', 'utf8'))
  assert.equal(revision, wechatRevision)
  const files = readdirSync(source, { recursive: true, withFileTypes: true }).filter(file => file.isFile())
  assert.deepEqual(files.map(file => file.name).sort(), ['LICENSE', 'classified_accounts.bin', 'gh_exclusions.bin', 'mainland_china.bin'])
  for (const file of Object.keys(sha256)) {
    assert.equal(digest(readFileSync(join(source, file))), sha256[file], basename(file))
  }
  assert.throws(() => prepareWechatInputs(source), /EEXIST/)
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

test('only the explicit developer build and complete desktop packaging prepare WeChat', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(scripts['build:wechat'], 'node scripts/workbench/wechat.mjs')
  assert.doesNotMatch(scripts.build + scripts.dev + scripts['build:relay'], /wechat|cargo/)
  assert.doesNotMatch(readFileSync('scripts/workbench/build.mjs', 'utf8'), /stageWechat|build:wechat/)
  assert.match(readFileSync('scripts/workbench/distribution-runtime.mjs', 'utf8'), /await stageWechat\(dist, target\)/)
  const { jobs } = parse(readFileSync('.github/workflows/release.yml', 'utf8'))
  assert.equal(jobs.package.env.RUSTUP_TOOLCHAIN, '1.99.0')
  assert.match(JSON.stringify(jobs.package.steps), /rustup toolchain install.*cmake --version/)
  assert.doesNotMatch(JSON.stringify(jobs.workbench), /rustup|cargo|build:wechat/)
})
