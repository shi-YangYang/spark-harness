import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import {
  desktopManifestBytes, desktopReleaseId, desktopTargets, installerName, MAX_INSTALLER_BYTES, verifyDesktopManifest,
} from '../src/shared/desktop-release.ts'
import { verifyRelease } from '../src/shared/release.ts'
import { installerFixture, releaseFixture } from './release-fixture.ts'

const mac = 'darwin-arm64'
const win = 'win32-x64'

test('format 2: signed desktop type, target and strict versions are independent of format 1', () => {
  const { desktop, publicKey } = releaseFixture()
  const pack = desktop(mac)
  const line = pack.subarray(0, pack.indexOf(10))
  const manifest = JSON.parse(line.toString())
  const verify = (input: unknown) => verifyDesktopManifest(input, publicKey, mac)
  assert.deepEqual(verify(manifest), manifest)
  assert.deepEqual(desktopManifestBytes(manifest), line)
  assert.equal(desktopReleaseId(manifest), createHash('sha256').update(line).digest('hex'))
  assert.throws(() => verifyRelease(pack, publicKey), /清单/)
  assert.throws(() => verifyDesktopManifest(manifest, publicKey, win), /平台/)
  assert.throws(() => verifyDesktopManifest({ ...manifest, target: win }, publicKey, win), /签名/)
  for (const item of [{ version: '0.2.1' }, { notes: '修改' }, { size: 1024 }, { sha256: 'a'.repeat(64) }]) {
    assert.throws(() => verify({ ...manifest, ...item }), /签名/)
  }
  for (const item of [{ version: '00.2.0' }, { version: '1.65536.0' }, { kind: 'other' }, { format: 1 },
    { app: 'other' }, { path: '../file.exe' }, { url: 'file:///invalid' }, { size: MAX_INSTALLER_BYTES + 1 }]) {
    assert.throws(() => verify({ ...manifest, ...item }), /清单/)
  }
})

test('desktop publisher: only selected installers and matching sidecars, exclusive verified envelopes', t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'spark-desktop-publisher-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const cwd = join(home, 'project')
  const config = join(home, 'publisher.env')
  const version = '0.1.1'
  mkdirSync(join(cwd, 'dist/installers'), { recursive: true })
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'spark-harness', version }))
  writeFileSync(config, '')
  const env = { SPARK_ENV_FILE: config, HOME: home, USERPROFILE: home }
  const run = (...args: string[]) => spawnSync(process.execPath, [resolve('scripts/workbench/update.mjs'), ...args],
    { env, cwd, encoding: 'utf8', timeout: 10000 })
  const pack = (target: string, ...extra: string[]) => run('desktop', '--target', target, '--notes', '升级', ...extra)
  const generated = run('keys')
  assert.equal(generated.status, 0)
  const publicKey = generated.stdout.split('SPARK_UPDATE_PUBLIC_KEY=')[1].trim()
  writeFileSync(config, 'SPARK_UPDATE_PUBLIC_KEY=' + publicKey)
  assert.notEqual(pack('../update').status, 0)
  assert.notEqual(pack(mac, '--version', '2.0.0').status, 0)
  const custom = '0.1.3'
  const name = installerName(custom, mac)
  const payload = installerFixture(mac)
  const source = join(cwd, 'dist/installers', name)
  writeFileSync(source, payload)
  writeFileSync(source + '.sha256', createHash('sha256').update(payload).digest('hex') + '  ' + name + '\n')
  assert.equal(pack(mac, '--version', custom).status, 0)
  const bytes = readFileSync(join(cwd, 'dist/releases/spark-harness-' + custom + '-' + mac + '.spark'))
  assert.equal(verifyDesktopManifest(JSON.parse(bytes.subarray(0, bytes.indexOf(10)).toString()), publicKey, mac).version, custom)
  for (const target of desktopTargets) {
    const name = installerName(version, target)
    const source = join(cwd, 'dist/installers', name)
    const result = join(cwd, 'dist/releases/spark-harness-' + version + '-' + target + '.spark')
    const checksum = (body: Buffer) => createHash('sha256').update(body).digest('hex') + '  ' + name + '\n'
    const valid = installerFixture(target)
    const wrong = installerFixture(target === mac ? win : mac)
    writeFileSync(source, wrong)
    writeFileSync(source + '.sha256', checksum(wrong))
    assert.match(pack(target).stderr, /格式/)
    writeFileSync(source, valid)
    assert.match(pack(target).stderr, /SHA-256/)
    writeFileSync(source + '.sha256', checksum(valid).replace(name, 'other'))
    assert.match(pack(target).stderr, /校验文件/)
    assert.equal(existsSync(result), false)
    writeFileSync(source + '.sha256', checksum(valid))
    const published = pack(target)
    assert.equal(published.status, 0, published.stderr)
    const bytes = readFileSync(result)
    const offset = bytes.indexOf(10)
    const manifest = verifyDesktopManifest(JSON.parse(bytes.subarray(0, offset).toString()), publicKey, target)
    assert.equal(manifest.version, version)
    assert.deepEqual(bytes.subarray(offset + 1), valid)
    assert.match(pack(target).stderr, /已存在/)
    assert.deepEqual(readFileSync(result), bytes)
    if (process.platform !== 'win32') {
      rmSync(result)
      rmSync(source)
      symlinkSync(config, source)
      assert.match(pack(target).stderr, /普通文件/)
      assert.equal(existsSync(result), false)
    }
  }
})
