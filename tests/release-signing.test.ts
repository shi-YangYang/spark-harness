import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { desktopTargets, installerName } from '../src/shared/desktop-release.ts'
import { manifestBytes } from '../src/shared/release.ts'
import { verifyBundleManifest } from '../src/shared/release-bundle.ts'
import { installerFixture, releaseFixture } from './release-fixture.ts'

const { releasePlan, verifyAssets } = await import(new URL('../scripts/release-draft.mjs', import.meta.url).href)

test('the hosted signer binds all three payloads to one key, one version and the exact draft bytes', async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'spark-release-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const version = '1.2.3'
  const project = { name: 'spark-harness', version: '0.1.1' }
  const sha = 'a'.repeat(40)
  const plan = releasePlan(project, {
    GITHUB_REPOSITORY: 'example/project', GITHUB_SHA: sha, GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_NAME: 'workflow_dispatch', SPARK_RELEASE_VERSION: version, SPARK_ANDROID_VERSION_CODE: '10',
  }, () => sha)
  writeFileSync(join(cwd, 'package.json'), JSON.stringify(project))
  const installs = join(cwd, 'dist/installers')
  mkdirSync(installs, { recursive: true })
  mkdirSync(join(cwd, 'dist/update-input'))
  const path = join(cwd, 'dist/update-input/workbench.bin')
  const notes = 'Spark Harness ' + version
  const fixture = releaseFixture()
  const packed = fixture.pack({ version, notes })
  const end = packed.indexOf(10)
  const metadata = JSON.parse(packed.subarray(0, end).toString())
  delete metadata.signature
  const unsigned = Buffer.concat([manifestBytes(metadata), packed.subarray(end)])
  writeFileSync(path, unsigned)
  function installer(target: typeof desktopTargets[number], bytes: Buffer) {
    const name = installerName(version, target)
    writeFileSync(join(installs, name), bytes)
    return createHash('sha256').update(bytes).digest('hex')
  }
  const [mac, win] = desktopTargets
  const macDigest = installer(mac, installerFixture(mac))
  const winDigest = installer(win, installerFixture(win))

  const pair = generateKeyPairSync('ed25519')
  const key = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const output = join(cwd, 'output')
  const summary = join(cwd, 'summary')
  const run = (script: string, secret: string, expected = publicKey, digests: Record<string, string> = {}) => {
    const env = {
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, SPARK_RELEASE_VERSION: version,
      SPARK_UPDATE_PRIVATE_KEY: secret, SPARK_INSTALLER_UPDATE_PUBLIC_KEY: expected, ...digests,
    }
    const result = spawnSync(process.execPath, [resolve('scripts/workbench', script + '.mjs')],
      { env, cwd, encoding: 'utf8', timeout: 10000 })
    assert.doesNotMatch(result.stdout + result.stderr, /BEGIN PRIVATE KEY|private-fixture/)
    return result
  }
  assert.match(run('release-key', 'private-fixture').stderr, /PKCS#8/)
  writeFileSync(output, '')
  writeFileSync(summary, '')
  const mismatch = run('release-key', key, fixture.publicKey)
  assert.notEqual(mismatch.status, 0)
  assert.match(mismatch.stderr, /SPARK_INSTALLER_UPDATE_PUBLIC_KEY.*不一致/)
  assert.ok(!mismatch.stderr.includes(fixture.publicKey))
  assert.equal(mismatch.stdout, '')
  assert.equal(readFileSync(output, 'utf8'), '')
  assert.equal(readFileSync(summary, 'utf8'), '')
  const pin = 'A1'.repeat(32)
  for (const missing of ['', pin.toLowerCase(), pin.slice(1)]) {
    const result = run('release-key', key, publicKey, { SPARK_WINDOWS_CERT_SHA256: missing })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /SPARK_WINDOWS_CERT_SHA256/)
    assert.equal(readFileSync(output, 'utf8'), '')
  }
  // The installer update key can be derived; the Windows identity cannot.
  for (const configured of ['', publicKey]) {
    const prepared = run('release-key', key, configured, { SPARK_WINDOWS_CERT_SHA256: pin })
    assert.equal(prepared.status, 0, prepared.stderr)
    assert.equal(readFileSync(output, 'utf8'), 'public_key=' + publicKey + '\nwindows_cert_sha256=' + pin + '\n')
    assert.equal(prepared.stdout, '')
    assert.equal(readFileSync(summary, 'utf8'), '')
    writeFileSync(output, '')
  }
  const sign = (macos = macDigest, windows = winDigest) => run('sign-bundle', key, publicKey, {
    SPARK_MACOS_SHA256: macos, SPARK_WINDOWS_SHA256: windows,
  })
  assert.match(run('sign-bundle', '').stderr, /PKCS#8/)
  assert.match(run('sign-bundle', key, fixture.publicKey).stderr, /公钥不一致/)
  assert.match(run('sign-bundle', key).stderr, /缺少构建作业的安装包摘要.*darwin-arm64/)
  assert.match(sign(macDigest, '').stderr, /缺少构建作业的安装包摘要.*win32-x64/)
  assert.match(sign(winDigest, macDigest).stderr, /构建作业的摘要不一致.*darwin-arm64/)
  const changed = installerFixture(win)
  changed[changed.length - 1] ^= 1
  installer(win, changed)
  assert.match(sign().stderr, /构建作业的摘要不一致.*win32-x64/)
  installer(win, installerFixture(win))
  assert.deepEqual(readdirSync(installs).sort(), plan.installers)
  assert.equal(readFileSync(output, 'utf8'), '')
  writeFileSync(path, Buffer.concat([manifestBytes({ ...metadata, version: '1.2.4' }), packed.subarray(end)]))
  assert.match(sign().stderr, /版本不符/)
  writeFileSync(path, unsigned.subarray(0, -1))
  assert.match(sign().stderr, /摘要不符/)
  writeFileSync(path, unsigned)
  installer(win, installerFixture(mac))
  assert.match(sign(macDigest, macDigest).stderr, /格式与目标平台不符/)
  assert.equal(readFileSync(output, 'utf8'), '')
  installer(win, installerFixture(win))
  const signed = sign()
  assert.equal(signed.status, 0, signed.stderr)
  assert.deepEqual(readdirSync(installs).sort(), [...plan.installers, plan.bundle])
  const bytes = readFileSync(join(installs, plan.bundle))
  const bundleDigest = createHash('sha256').update(bytes).digest('hex')
  assert.equal(readFileSync(output, 'utf8'), 'bundle_sha256=' + bundleDigest + '\n')
  const draft = join(cwd, 'draft')
  mkdirSync(draft)
  writeFileSync(join(draft, plan.bundle), bytes)
  const apk = Buffer.from('separately signed Android fixture')
  const apkDigest = createHash('sha256').update(apk).digest('hex')
  writeFileSync(join(draft, plan.apk), apk)
  assert.deepEqual(await verifyAssets(plan, draft, bundleDigest, apkDigest), [join(draft, plan.apk), join(draft, plan.bundle)])
  const line = bytes.indexOf(10)
  const manifest = verifyBundleManifest(JSON.parse(bytes.subarray(0, line).toString()), publicKey)
  assert.equal(manifest.format, 3)
  assert.equal(manifest.workbench.notes, notes)
  assert.equal(manifest.workbench.version, version)
  assert.equal(manifest.macos.version, version)
  assert.equal(manifest.windows.version, version)
  assert.equal(manifest.macos.sha256, macDigest)
  assert.equal(manifest.windows.sha256, winDigest)
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')), project)
  assert.deepEqual(bytes.subarray(line + 1), Buffer.concat([packed.subarray(end + 1), installerFixture(mac), installerFixture(win)]))
  assert.match(sign().stderr, /不能覆盖/)
  assert.deepEqual(readFileSync(join(installs, plan.bundle)), bytes)
})
