import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createPublicKey } from 'node:crypto'
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { assertKernelLock, readKernelManifest } from '../src/kernel-contract.ts'
import { desktopReleaseId, installerName, verifyDesktopManifest } from '../src/shared/desktop-release.ts'
import { publisherEnvironment } from '../src/shared/environment.ts'
import { compareVersions, parseReleasePublicKey } from '../src/shared/release.ts'
import { verifyBundleManifest } from '../src/shared/release-bundle.ts'
import { kernelFixture } from './kernel-fixture.ts'
import { installerFixture, releaseFixture } from './release-fixture.ts'

function temporary(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spark-release-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

const header = (bytes: Buffer) => JSON.parse(bytes.subarray(0, bytes.indexOf(10)).toString())

test('signed application version identifies a release even when installer bytes are unchanged', () => {
  const { bundle, publicKey } = releaseFixture()
  const release = (version: string) => verifyBundleManifest(header(bundle({ version, notes: '第一行\n第二行' })), publicKey)
  const initial = release('0.2.0')
  const changed = release('0.10.0')
  for (const platform of ['macos', 'windows'] as const) {
    assert.equal(changed[platform].sha256, initial[platform].sha256)
    assert.notEqual(desktopReleaseId(initial[platform]), desktopReleaseId(changed[platform]))
    assert.ok(compareVersions(changed[platform].version, initial[platform].version) > 0)
  }
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0)
  for (const version of ['1.0', '-1.2.3', '1.02.3', '1.2.3-beta', '1.2.3/../file', '1.2.30000000000']) {
    assert.throws(() => compareVersions(version, '1.2.3'), /版本号/)
    assert.throws(() => release(version), /清单/)
  }
})

test('reject malformed keys, ambiguous metadata, false signatures and non-installer manifests', () => {
  const { publicKey, bundle, legacyBundle, pack, desktop } = releaseFixture()
  const target = 'darwin-arm64'
  const manifest = header(desktop(target))
  const verify = (input: unknown) => verifyDesktopManifest(input, publicKey, target)
  assert.throws(() => parseReleasePublicKey(publicKey + '!'), /SPARK_UPDATE_PUBLIC_KEY/)
  assert.throws(() => verifyDesktopManifest(manifest, releaseFixture().publicKey, target), /签名/)
  assert.throws(() => verify({ ...manifest, notes: '篡改' }), /签名/)
  assert.throws(() => verify({ ...manifest, signature: 'A'.repeat(88) }), /签名/)
  for (const invalid of [{ app: 'other' }, { format: 1 }, { runtime: '0'.repeat(64) }, { notes: '' },
    { signature: undefined }, { size: -1 }, { sha256: 'x' }, { script: 'postinstall' }, { path: '../source.js' }]) {
    assert.throws(() => verify({ ...manifest, ...invalid }), /清单/)
  }
  for (const bytes of [pack(), legacyBundle(), bundle()]) assert.throws(() => verify(header(bytes)), /清单/)
})

test('desktop signing binds both complete installers, never an extra workbench or a mismatched version', () => {
  const { bundle, desktop, joinBundle, pack, legacyBundle, publicKey } = releaseFixture()
  const verify = (bytes: Buffer) => verifyBundleManifest(header(bytes), publicKey)
  const release = verify(bundle())
  assert.deepEqual(Object.keys(release), ['format', 'app', 'kind', 'macos', 'windows', 'signature'])
  assert.throws(() => verifyBundleManifest({ ...release, workbench: header(pack()) }, publicKey), /清单/)
  assert.throws(() => verify(legacyBundle()), /清单/)
  const windows = desktop('win32-x64')
  assert.throws(() => verify(joinBundle(desktop('darwin-arm64', { version: '0.2.1' }), windows)), /不一致/)
  assert.throws(() => verify(joinBundle(desktop('darwin-arm64'), releaseFixture().desktop('win32-x64'))), /签名/)
})

test('the application still rejects stale kernel identities and mixed locked DSH versions', t => {
  const root = temporary(t)
  const { kernel, packages } = kernelFixture()
  writeFileSync(join(root, 'kernel.json'), JSON.stringify(kernel))
  assert.deepEqual(readKernelManifest(root), kernel)
  assert.doesNotThrow(() => assertKernelLock(packages))
  for (const stale of [{ dsh: '0.3.0-rc.1' }, { patches: 1 }, { unregulatedScope: 'diagnostics-only' },
    { promptSha256: '0'.repeat(64) }, { sourceSha256: '0'.repeat(64) }]) {
    writeFileSync(join(root, 'kernel.json'), JSON.stringify({ ...kernel, ...stale }))
    assert.throws(() => readKernelManifest(root), /内核版本/)
  }
  const mixed = { ...packages, 'node_modules/tool/node_modules/@deepseek-ai/dsh-tools': { version: '0.3.0-rc.1' } }
  assert.throws(() => assertKernelLock(mixed), /DSH 依赖锁/)
})

test('publisher CLI: private, exclusive external keys and configuration failures before signing an installer', t => {
  const home = temporary(t)
  const cwd = join(home, 'project')
  const config = join(home, 'publisher.env')
  mkdirSync(cwd)
  writeFileSync(join(cwd, 'package.json'), '{"name":"spark-harness","version":"0.1.0"}')
  writeFileSync(config, 'SPARK_ADMIN_PASSWORD=ignored')
  const env = { SPARK_ENV_FILE: config, HOME: home, USERPROFILE: home }
  const run = (...args: string[]) => spawnSync(process.execPath, [resolve('scripts/workbench/update.mjs'), ...args],
    { env, cwd, encoding: 'utf8' })
  const retired = run('pack', '--version', '0.2.0', '--notes', '修复')
  assert.notEqual(retired.status, 0)
  assert.match(retired.stderr, /update:desktop/)
  assert.equal(existsSync(join(cwd, 'dist')), false)
  const target = 'darwin-arm64'
  const installers = join(cwd, 'dist/installers')
  mkdirSync(installers, { recursive: true })
  writeFileSync(join(installers, installerName('0.2.0', target)), installerFixture(target))
  const pack = (version = '0.2.0') => run('desktop', '--target', target, '--version', version, '--notes', '修复')
  assert.match(pack('invalid').stderr, /发行版本/)
  assert.match(pack().stderr, /SPARK_UPDATE_PRIVATE_KEY_FILE/)
  const generated = run('keys')
  assert.equal(generated.status, 0, generated.stderr)
  const key = join(home, '.spark-harness-signing/ed25519.pem')
  if (process.platform !== 'win32') assert.equal(statSync(key).mode & 0o777, 0o600)
  const publicKey = () => createPublicKey(readFileSync(key)).export({ type: 'spki', format: 'der' }).toString('base64')
  const value = publicKey()
  assert.ok(generated.stdout.includes('SPARK_UPDATE_PUBLIC_KEY=' + value))
  assert.doesNotMatch(generated.stdout + generated.stderr, /PRIVATE KEY/)
  assert.match(run('keys').stderr, /不会覆盖/)
  assert.equal(publicKey(), value)
  const other = join(home, 'offline', 'publisher.pem')
  writeFileSync(config, 'SPARK_UPDATE_PRIVATE_KEY_FILE=' + other + '\nSPARK_ADMIN_PASSWORD=ignored')
  assert.deepEqual(publisherEnvironment(env), { SPARK_UPDATE_PRIVATE_KEY_FILE: other })
  assert.equal(run('keys').status, 0)
  writeFileSync(config, 'SPARK_UPDATE_PRIVATE_KEY_FILE=' + other + '\nSPARK_UPDATE_PUBLIC_KEY=' + value)
  assert.match(pack().stderr, /不匹配/)
  if (process.platform !== 'win32') {
    chmodSync(other, 0o644)
    assert.match(pack().stderr, /chmod 600/)
  }
  writeFileSync(config, 'SPARK_UPDATE_PRIVATE_KEY_FILE=' + join(cwd, 'key'))
  assert.match(run('keys').stderr, /项目目录之外/)
  assert.equal(existsSync(join(cwd, 'dist/releases')), false)
})
