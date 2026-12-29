import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createPublicKey } from 'node:crypto'
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { gunzipSync, gzipSync } from 'node:zlib'
import { publisherEnvironment } from '../src/shared/environment.ts'
import {
  compareVersions, MAX_MANIFEST_BYTES, MAX_RELEASE_BYTES, parseReleasePublicKey, releaseId, releaseSize,
  verifyRelease, verifyReleaseManifest,
} from '../src/shared/release.ts'
import { runtimeFingerprint } from '../src/updates/runtime.ts'
import { kernelFixture } from './kernel-fixture.ts'
import { releaseFixture } from './release-fixture.ts'

function temporary(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spark-release-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('signed manifest identifies a release even when code is unchanged', () => {
  const { pack, publicKey, files } = releaseFixture()
  const bytes = pack({ notes: '第一行\n第二行' })
  const release = verifyRelease(bytes, publicKey)
  const changed = verifyRelease(pack({ version: '0.10.0' }), publicKey)
  assert.deepEqual(release.files, files)
  assert.equal(releaseSize(release.manifest), bytes.length)
  assert.equal(releaseId(release.manifest), release.id)
  assert.equal(changed.manifest.sha256, release.manifest.sha256)
  assert.notEqual(changed.id, release.id)
  assert.ok(compareVersions(changed.manifest.version, release.manifest.version) > 0)
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0)
  for (const version of ['1.0', '-1.2.3', '1.02.3', '1.2.3-beta', '1.2.3/../file', '1.2.30000000000']) {
    assert.throws(() => compareVersions(version, '1.2.3'), /版本号/)
    assert.throws(() => verifyRelease(pack({ version }), publicKey), /清单/)
  }
})

test('reject malformed keys, manifest ambiguity, bad signatures and changed payloads before decompression', () => {
  const { pack, publicKey } = releaseFixture()
  const bytes = pack()
  const { manifest } = verifyRelease(bytes, publicKey)
  const verify = (input: unknown) => verifyReleaseManifest(input, publicKey)
  assert.throws(() => parseReleasePublicKey(publicKey + '!'), /SPARK_UPDATE_PUBLIC_KEY/)
  assert.throws(() => verifyRelease(bytes, releaseFixture().publicKey), /签名/)
  assert.throws(() => verify({ ...manifest, notes: '篡改' }), /签名/)
  assert.throws(() => verify({ ...manifest, signature: 'A'.repeat(88) }), /签名/)
  for (const invalid of [{ app: 'other' }, { format: 2 }, { runtime: undefined }, { notes: '' },
    { signature: undefined }, { size: -1 }, { sha256: 'x' }, { script: 'postinstall' }]) {
    assert.throws(() => verify({ ...manifest, ...invalid }), /清单/)
  }
  const duplicate = Buffer.concat([Buffer.from('{"format":1,'), bytes.subarray(1)])
  assert.throws(() => verifyRelease(duplicate, publicKey), /清单编码/)
  assert.throws(() => verifyRelease(bytes.subarray(0, -1), publicKey), /长度/)
  bytes[bytes.length - 1] ^= 1
  assert.throws(() => verifyRelease(bytes, publicKey), /摘要/)
  assert.throws(() => verifyRelease(Buffer.alloc(MAX_RELEASE_BYTES + 1), publicKey), /过大/)
  assert.throws(() => verifyRelease(Buffer.alloc(MAX_MANIFEST_BYTES + 2), publicKey), /清单/)
})

test('even signed files must be bounded, unique, canonical workbench assets', () => {
  const { pack, files, publicKey } = releaseFixture()
  const check = (source: Map<string, Buffer>) => verifyRelease(pack({}, source), publicKey)
  for (const path of ['../file.js', '/dist/src/a.js', 'dist/src/../bad.js', 'dist/src/a\\bad.js',
    'dist/src/MAIN.js', 'dist/src/nul.js', 'dist/src/node_modules/a.js', 'dist/src/main.js/child.js',
    'dist/kernel/index.js', 'dist/web/extra.js', 'package.json', '.env']) {
    assert.throws(() => check(new Map(files).set(path, Buffer.from('test'))), /路径/)
  }
  const missing = new Map(files)
  missing.delete('dist/web/client.js')
  assert.throws(() => check(missing), /缺少/)
  assert.throws(() => check(new Map(files).set('dist/src/main.js', Buffer.from([255]))), /编码/)
  const bytes = pack()
  const body = gunzipSync(bytes.subarray(bytes.indexOf(10) + 1)).toString()
  const read = (payload: Buffer) => verifyRelease(pack({}, files, payload), publicKey)
  assert.throws(() => read(gzipSync(body + '\ndist/src/main.js\tYQ==')), /重复/)
  assert.throws(() => read(gzipSync(body + '\ndist/src/bad.js\tYQ==!')), /编码/)
  assert.throws(() => read(gzipSync('\n'.repeat(513))), /文件过多/)
  assert.throws(() => read(gzipSync(Buffer.alloc(16 * 1024 * 1024 + 1))), /解压/)
  assert.throws(() => read(Buffer.from('not compressed')), /载荷/)
})

test('compatibility tracks locked dependencies and kernel outputs, not the root version', t => {
  const root = temporary(t)
  mkdirSync(join(root, 'dist/kernel'), { recursive: true })
  function fingerprint(version: string, dependency = '1.0.0', hash = 'a') {
    const { packages: locked, kernel } = kernelFixture(undefined, hash.repeat(64))
    const packages = {
      ...locked, '': { version, dependencies: { ...locked[''].dependencies, example: '^1' } },
      'node_modules/example': { version: dependency },
    }
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version }))
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ version, packages }))
    writeFileSync(join(root, 'dist/kernel/kernel.json'), JSON.stringify(kernel))
    return runtimeFingerprint(root)
  }
  const base = fingerprint('0.1.0')
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '0.1.0', sparkRuntime: 'desktop-v1' }))
  writeFileSync(join(root, 'kernel.json'), readFileSync(join(root, 'dist/kernel/kernel.json')))
  assert.equal(runtimeFingerprint(root), base)
  assert.equal(base, fingerprint('0.2.0'))
  assert.notEqual(base, fingerprint('0.1.0', '1.0.1'))
  assert.notEqual(base, fingerprint('0.1.0', '1.0.0', 'b'))
  const { kernel, packages } = kernelFixture()
  for (const stale of [{ dsh: '0.3.0-rc.1' }, { patches: 1 }, { unregulatedScope: 'diagnostics-only' },
    { promptSha256: '0'.repeat(64) }, { sourceSha256: '0'.repeat(64) }]) {
    writeFileSync(join(root, 'dist/kernel/kernel.json'), JSON.stringify({ ...kernel, ...stale }))
    assert.throws(() => runtimeFingerprint(root), /内核版本/)
  }
  writeFileSync(join(root, 'dist/kernel/kernel.json'), JSON.stringify(kernel))
  const mixed = { ...packages, 'node_modules/tool/node_modules/@deepseek-ai/dsh-tools': { version: '0.3.0-rc.1' } }
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ packages: mixed }))
  assert.throws(() => runtimeFingerprint(root), /DSH 依赖锁/)
})

test('publisher CLI: private, exclusive external keys and configuration failures before the production build', t => {
  const home = temporary(t)
  const cwd = join(home, 'project')
  const config = join(home, 'publisher.env')
  mkdirSync(cwd)
  writeFileSync(join(cwd, 'package.json'), '{"version":"0.1.0"}')
  writeFileSync(config, 'SPARK_ADMIN_PASSWORD=ignored')
  const env = { SPARK_ENV_FILE: config, HOME: home, USERPROFILE: home }
  const run = (...args: string[]) => spawnSync(process.execPath, [resolve('scripts/workbench/update.mjs'), ...args],
    { env, cwd, encoding: 'utf8' })
  const pack = (version = '0.2.0') => run('pack', '--version', version, '--notes', '修复')
  assert.match(pack('0.0.1').stderr, /低于/)
  assert.match(pack('invalid').stderr, /版本号/)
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
  assert.equal(existsSync(join(cwd, 'dist')), false)
})
