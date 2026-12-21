import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, X509Certificate } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const signer = resolve('scripts/workbench/sign-android.mjs')
const digest = (bytes: string) => createHash('sha256').update(bytes).digest('hex')

test('Android signing fails closed without both protected settings and never echoes the secret', () => {
  const missingCode = spawnSync(process.execPath, [signer], { encoding: 'utf8', env: {} })
  assert.equal(missingCode.status, 1)
  assert.match(missingCode.stderr, /android_version_code/)
  for (const fingerprint of ['', 'A'.repeat(64)]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [signer], {
      encoding: 'utf8', env: {
        SPARK_ANDROID_VERSION_CODE: '1', SPARK_ANDROID_SIGNING_BUNDLE: 'invalid-fixture', SPARK_ANDROID_CERT_SHA256: fingerprint,
      },
    })
    assert.equal(status, 1)
    assert.equal(stdout, '')
    assert.doesNotMatch(stderr, /invalid-fixture/)
    assert.match(stderr, fingerprint ? /证书指纹不匹配/ : /spark-release .*SPARK_ANDROID_SIGNING_BUNDLE_V2.*SPARK_ANDROID_CERT_SHA256_V2/)
  }
})

// The CLI's key parser is real. Use a one-use local test certificate and
// deterministic SDK stand-ins so npm test never needs a release key or SDK.
function identity(cwd: string) {
  const key = generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({ format: 'pem', type: 'pkcs8' })
  const path = join(cwd, 'fixture.pem')
  writeFileSync(path, key, { flag: 'wx', mode: 0o600 })
  try {
    const cert = execFileSync('/usr/bin/openssl', ['req', '-x509', '-new', '-key', path, '-days', '1', '-subj', '/CN=Fixture'],
      { cwd, env: { HOME: cwd }, encoding: 'utf8' })
    return {
      SPARK_ANDROID_SIGNING_BUNDLE: Buffer.from(key + cert).toString('base64'),
      SPARK_ANDROID_CERT_SHA256: new X509Certificate(cert).fingerprint256.replaceAll(':', ''),
    }
  } finally { rmSync(path) }
}

function sdkFixtures(directory: string, fingerprint: string) {
  mkdirSync(directory, { recursive: true })
  const common = `#!${process.execPath}
const { existsSync, readFileSync, statSync, writeFileSync } = require('node:fs')
if (Object.keys(process.env).some(name => /^(SPARK_|GITHUB_|GH_)/.test(name))) process.exit(2)
const input = 'dist/android-input/app-release-unsigned.apk'
const mode = readFileSync(existsSync(input) ? input : 'android/app/build/outputs/apk/release/app-release-unsigned.apk', 'utf8')
const args = process.argv.slice(2)
const original = args.at(-1).endsWith('app-release-unsigned.apk')
`
  const tool = (name: string, source: string) =>
    writeFileSync(join(directory, name), common + source, { mode: 0o700 })
  tool('zipalign', `if (mode === 'unaligned' || args.slice(0, -1).join(' ') !== '-c -P 16 4') process.exit(1)`)
  tool('aapt2', `
if (args[1] === 'xmltree') {
  if (mode === 'testOnly') console.log(' A: android:testOnly(0x01010272)=true')
} else {
  const id = mode === 'package' ? 'wrong' : 'com.sparkharness.android'
  const custom = mode === 'manual' || mode === 'signed-code'
  const code = mode === 'code' || (mode === 'signed-code' && !original) ? '1001' : custom ? '1' : '1002'
  const version = mode === 'version' || custom ? '0.1.0' : '0.1.1'
  console.log("package: name='" + id + "' versionCode='" + code + "' versionName='" + version + "' platformBuildVersionName='16'")
  console.log("minSdkVersion:'26'")
  console.log("targetSdkVersion:'36'")
  console.log("launchable-activity: name='com.sparkharness.android.MainActivity'")
  if (mode === 'debug' || (mode === 'signed-debug' && !original)) console.log('application-debuggable')
}
`)
  tool('apksigner', `
if (args[0] === 'sign') {
  if (args.includes('--ks')) {
    const value = flag => args[args.indexOf(flag) + 1]
    if (value('--ks') !== '.spark-signing/android-release.p12' || value('--ks-key-alias') !== 'spark-android' ||
        value('--ks-type') !== 'PKCS12' || value('--ks-pass') !== 'stdin' ||
        !readFileSync(0).equals(Buffer.alloc(32, 113)) || args.join(' ').includes('q'.repeat(32))) process.exit(4)
  } else for (const arg of ['--key', '--cert']) {
    if ((statSync(args[args.indexOf(arg) + 1]).mode & 0o777) !== 0o600) process.exit(3)
  }
  if (mode === 'error') { console.error('private-tool-output'); process.exit(1) }
  writeFileSync(args[args.indexOf('--out') + 1], 'signed')
} else if (original && mode !== 'signed') {
  console.error('DOES NOT VERIFY')
  console.error('ERROR: Missing META-INF/MANIFEST.MF')
  process.exit(1)
} else {
  console.log('Verified using v2 scheme (APK Signature Scheme v2): true')
  console.log('Verified using v3 scheme (APK Signature Scheme v3): true')
  console.log('Number of signers: 1')
  const sha = mode === 'wrong-cert' ? '0'.repeat(64) : '${fingerprint.toLowerCase()}'
  console.log('Signer #1 certificate SHA-256 digest: ' + sha)
}
`)
}

test('the APK gate checks both manifests, original digest, alignment, signer and output isolation',
  { skip: process.platform === 'win32' }, t => {
    const cwd = mkdtempSync(join(tmpdir(), 'spark-android-sign-'))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    const settings = identity(cwd)
    const input = join(cwd, 'dist/android-input')
    const output = join(cwd, 'dist/installers')
    const staging = join(cwd, 'private')
    const report = join(cwd, 'output')
    mkdirSync(input, { recursive: true })
    mkdirSync(staging)
    writeFileSync(join(cwd, 'package.json'), '{"version":"0.1.1"}')
    sdkFixtures(join(cwd, 'build-tools/36.0.0'), settings.SPARK_ANDROID_CERT_SHA256)
    const run = (mode: string, overrides: Record<string, string> = {}) => {
      writeFileSync(join(input, 'app-release-unsigned.apk'), mode)
      const result = spawnSync(process.execPath, [signer], {
        cwd, encoding: 'utf8', timeout: 10000,
        env: {
          ...settings, ANDROID_HOME: cwd, JAVA_HOME: cwd, RUNNER_TEMP: staging, GITHUB_OUTPUT: report,
          GH_TOKEN: 'test-only', SPARK_ANDROID_VERSION_CODE: '1002', SPARK_ANDROID_UNSIGNED_SHA256: digest(mode), ...overrides,
        },
      })
      assert.deepEqual(readdirSync(staging), [])
      const logs = result.stdout + result.stderr
      assert.ok(!logs.includes(settings.SPARK_ANDROID_SIGNING_BUNDLE))
      assert.doesNotMatch(logs, /BEGIN PRIVATE KEY|private-tool-output|test-only/)
      return result
    }
    const reject = (mode: string, pattern: RegExp, overrides?: Record<string, string>) => {
      const result = run(mode, overrides)
      assert.equal(result.status, 1)
      assert.match(result.stderr, pattern)
      assert.equal(existsSync(report), false)
      assert.deepEqual(readdirSync(join(cwd, 'dist')), ['android-input'])
    }
    reject('mismatch', /证书指纹不匹配/, { SPARK_ANDROID_CERT_SHA256: '0'.repeat(64) })
    reject('swapped', /摘要一致/, { SPARK_ANDROID_UNSIGNED_SHA256: '0'.repeat(64) })
    writeFileSync(join(input, 'extra.apk'), 'extra')
    reject('multiple', /唯一 APK/)
    rmSync(join(input, 'extra.apk'))
    for (const mode of ['package', 'version', 'code', 'debug', 'testOnly', 'signed-debug']) reject(mode, /正式清单不符/)
    reject('unaligned', /zipalign/)
    reject('signed', /未签名 APK/)
    reject('error', /apksigner/)
    reject('wrong-cert', /成品签名或证书指纹不匹配/)
    const custom = { SPARK_RELEASE_VERSION: '0.1.0', SPARK_ANDROID_VERSION_CODE: '1' }
    reject('manual', /versionCode/, { ...custom, SPARK_ANDROID_VERSION_CODE: '' })
    reject('manual', /正式清单不符/, { ...custom, SPARK_ANDROID_VERSION_CODE: '1001' })
    reject('signed-code', /正式清单不符/, custom)
    reject('manual', /versionCode/, { ...custom, SPARK_ANDROID_VERSION_CODE: '01' })
    const signed = run('valid')
    assert.equal(signed.status, 0, signed.stderr)
    const name = 'Spark-Harness-0.1.1-android.apk'
    assert.deepEqual(readdirSync(output).sort(), [name, name + '.sha256'])
    assert.equal(readFileSync(join(output, name + '.sha256'), 'utf8'), digest('signed') + '  ' + name + '\n')
    assert.equal(readFileSync(report, 'utf8'), 'apk_sha256=' + digest('signed') + '\n')
    assert.match(run('valid').stderr, /不能覆盖/)
    assert.equal(readFileSync(join(output, name), 'utf8'), 'signed')
    rmSync(output, { recursive: true })
    const override = run('manual', custom)
    assert.equal(override.status, 0, override.stderr)
    assert.equal(readFileSync(join(output, 'Spark-Harness-0.1.0-android.apk'), 'utf8'), 'signed')
  })

test('local Android configuration reads only the public relay and protected environment fingerprint', async () => {
  const { installerSettings } = await import(new URL('../scripts/workbench/installer-files.mjs', import.meta.url).href)
  const calls: string[][] = []
  const settings = installerSettings('SPARK_ANDROID_CERT_SHA256_V2', {}, (command: string, args: string[]) => {
    calls.push([command, ...args])
    return JSON.stringify({ value: args[2].includes('CERT') ? 'F'.repeat(64) : 'https://relay.example' })
  })
  assert.deepEqual(settings, { SPARK_INSTALLER_RELAY_URL: 'https://relay.example', SPARK_ANDROID_CERT_SHA256_V2: 'F'.repeat(64) })
  assert.deepEqual(calls, [
    ['gh', 'variable', 'get', 'SPARK_INSTALLER_RELAY_URL', '--json', 'value'],
    ['gh', 'variable', 'get', 'SPARK_ANDROID_CERT_SHA256_V2', '--json', 'value', '--env', 'spark-release'],
  ])
})

test('local Android signs after Gradle, uses only stdin and never replaces a previous installer',
  { skip: process.platform === 'win32' }, t => {
    const cwd = mkdtempSync(join(tmpdir(), 'spark-android-local-'))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    const certificate = 'F'.repeat(64)
    sdkFixtures(join(cwd, 'build-tools/36.0.0'), certificate)
    writeFileSync(join(cwd, 'package.json'), '{"version":"0.1.1"}')
    mkdirSync(join(cwd, 'android'))
    mkdirSync(join(cwd, '.spark-signing'), { mode: 0o700 })
    writeFileSync(join(cwd, '.spark-signing/android-release.p12'), 'fixture', { mode: 0o600 })
    const output = join(cwd, 'dist/installers')
    mkdirSync(output, { recursive: true })
    writeFileSync(join(output, 'previous.exe'), 'keep')
    writeFileSync(join(cwd, 'android/gradlew'), `#!${process.execPath}
const { mkdirSync, writeFileSync } = require('node:fs')
if (process.argv.slice(2).join(' ') !== '-p android --no-daemon :app:assembleRelease' ||
    process.env.SPARK_RELEASE_VERSION !== '0.1.0' || process.env.SPARK_ANDROID_VERSION_CODE !== '1' ||
    process.env.SPARK_INSTALLER_RELAY_URL !== 'https://relay.example' ||
    Object.keys(process.env).some(name => /SIGNING|KEY|TOKEN|CERT|PASS/.test(name))) process.exit(2)
const output = 'android/app/build/outputs/apk/release'
mkdirSync(output, { recursive: true })
writeFileSync(output + '/app-release-unsigned.apk', 'manual')
`, { mode: 0o700 })
    const script = new URL('../scripts/workbench/dist-android.mjs', import.meta.url)
    const missing = spawnSync(process.execPath, [resolve('scripts/workbench/dist-android.mjs'), '--version', '0.1.0'], {
      cwd, encoding: 'utf8', env: { SPARK_ANDROID_VERSION_CODE: '999' },
    })
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /--android-version-code/)
    assert.equal(existsSync(join(cwd, 'android/app/build')), false)
    const run = (fingerprint = certificate) => spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { distributeAndroid } from ${JSON.stringify(script.href)}
      const bytes = Buffer.alloc(32, 113)
      await distributeAndroid(['--version', '0.1.0', '--android-version-code', '1'], () => bytes)
      if (!bytes.equals(Buffer.alloc(32))) process.exit(5)
    `], {
      cwd, encoding: 'utf8', timeout: 10000,
      env: {
        JAVA_HOME: cwd, ANDROID_HOME: cwd, SPARK_INSTALLER_RELAY_URL: 'https://relay.example',
        SPARK_ANDROID_CERT_SHA256_V2: fingerprint, SPARK_UPDATE_PRIVATE_KEY: 'private-fixture',
        SPARK_ANDROID_SIGNING_BUNDLE: 'private-fixture', GH_TOKEN: 'private-fixture',
      },
    })
    const wrong = run('0'.repeat(64))
    assert.match(wrong.stderr, /成品签名或证书指纹不匹配/)
    assert.deepEqual(readdirSync(output), ['previous.exe'])
    const success = run()
    assert.equal(success.status, 0, success.stderr)
    assert.doesNotMatch(wrong.stdout + wrong.stderr + success.stdout + success.stderr, /private-fixture|q{32}/)
    const name = 'Spark-Harness-0.1.0-android.apk'
    assert.deepEqual(readdirSync(output).sort(), [name, name + '.sha256', 'previous.exe'])
    assert.equal(readFileSync(join(output, name + '.sha256'), 'utf8'), digest('signed') + '  ' + name + '\n')
    assert.match(run().stderr, /发行文件已存在/)
    assert.equal(readFileSync(join(output, name), 'utf8'), 'signed')
    assert.equal(readFileSync(join(output, 'previous.exe'), 'utf8'), 'keep')
    assert.equal(readFileSync(join(cwd, 'package.json'), 'utf8'), '{"version":"0.1.1"}')
  })
