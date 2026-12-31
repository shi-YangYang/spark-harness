import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { inspect, promisify } from 'node:util'
import { kernelLayout } from '../src/kernel.ts'
import { installedVersion, replaceWindows } from '../src/updates/installers.ts'
import { assertWindowsSignature, runWindowsInspection, windowsCertificatePin } from '../src/updates/windows-signature.ts'
import { releaseFixture } from './release-fixture.ts'

const scripts = new URL('../scripts/workbench/', import.meta.url)
const { makeExe } = await import(new URL('distribution-windows.mjs', scripts).href)
const { installerManifest } = await import(new URL('distribution-runtime.mjs', scripts).href)
const { windowsInputDigest } = await import(new URL('windows-input.mjs', scripts).href)
const { signWindowsFile, takeWindowsIdentity } = await import(new URL('sign-windows.mjs', scripts).href)
const version = '0.1.3'
const pin = 'A2'.repeat(32)

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spark win-sign ')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function systemRoot(t: TestContext) {
  const root = fixture(t)
  const previous = process.env.SystemRoot
  process.env.SystemRoot = root
  t.after(() => {
    if (previous === undefined) delete process.env.SystemRoot
    else process.env.SystemRoot = previous
  })
  return root
}

test('Windows release pin is inside the verified runtime, not sourced from a local override or candidate', async t => {
  const root = fixture(t)
  const project = { name: 'spark-harness', version, sparkWindowsCertSha256: pin }
  const settings = {
    SPARK_INSTALLER_RELAY_URL: 'https://relay.example', SPARK_INSTALLER_UPDATE_PUBLIC_KEY: releaseFixture().publicKey,
    SPARK_WINDOWS_CERT_SHA256: pin, SPARK_WINDOWS_CERTIFICATE_PASSWORD: 'fixture',
  }
  const local = installerManifest(project, settings)
  const packaged = installerManifest(project, settings, pin)
  assert.equal(local.sparkWindowsCertSha256, undefined)
  assert.deepEqual(packaged, { ...local, sparkWindowsCertSha256: pin })
  assert.doesNotMatch(JSON.stringify(packaged), /fixture|CERTIFICATE_PASSWORD/)
  const file = join(root, 'package.json')
  writeFileSync(file, JSON.stringify(packaged))
  const installed = kernelLayout(root).packagedWindowsCertSha256
  assert.equal(installed, pin)
  assert.equal(await installedVersion(root, installed), version)
  for (const candidate of [local, { ...local, sparkWindowsCertSha256: 'B'.repeat(64) }]) {
    writeFileSync(file, JSON.stringify(candidate))
    await assert.rejects(installedVersion(root, installed))
  }
  writeFileSync(file, JSON.stringify(project))
  assert.equal(kernelLayout(root).packagedWindowsCertSha256, undefined)
})

test('Windows signing transport binds paths, hidden files, identity and release version but not empty folders', async t => {
  const root = fixture(t)
  const runtime = join(root, 'app/resources/runtime')
  mkdirSync(join(runtime, 'bin'), { recursive: true })
  for (const file of ['spark.ico', 'app/Spark Harness.exe', 'app/resources/app.asar',
    'app/resources/runtime/kernel.json', 'app/resources/runtime/bin/node.exe']) {
    writeFileSync(join(root, file), file)
  }
  writeFileSync(join(runtime, 'package.json'), JSON.stringify({
    name: 'spark-harness', sparkRuntime: 'desktop-v1', version, sparkWindowsCertSha256: pin,
  }))
  const hidden = join(runtime, '.runtime')
  writeFileSync(hidden, 'original')
  const digest = () => windowsInputDigest(root, version, pin)
  const original = await digest()
  assert.match(original, /^[a-f0-9]{64}$/)
  mkdirSync(join(runtime, 'empty'))
  assert.equal(await digest(), original)
  await assert.rejects(windowsInputDigest(root, '0.1.4', pin), /版本/)
  await assert.rejects(windowsInputDigest(root, version, 'B'.repeat(64)), /证书/)
  writeFileSync(hidden, 'tampered')
  assert.notEqual(await digest(), original)
  writeFileSync(hidden, 'original')
  renameSync(hidden, join(runtime, 'visible'))
  assert.notEqual(await digest(), original)
  writeFileSync(join(root, 'unexpected'), '')
  await assert.rejects(digest(), /仅包含/)
  rmSync(join(root, 'unexpected'))
  symlinkSync(root, join(runtime, 'link'), 'junction')
  await assert.rejects(digest(), /链接/)
  rmSync(join(runtime, 'link'))
  rmSync(join(root, 'app/resources/app.asar'))
  await assert.rejects(digest(), /不完整/)
})

test('a release signs the payload before the only NSIS pass and verifies the final bytes before publication', async t => {
  for (const reject of ['app', 'installer', undefined]) {
    const work = fixture(t)
    const bundle = join(work, 'electron')
    const output = join(work, 'release.exe')
    mkdirSync(bundle)
    writeFileSync(join(bundle, 'Spark Harness.exe'), 'fused')
    const order: string[] = []
    const sign = async (file: string) => {
      const target = file === output ? 'installer' : 'app'
      order.push(target)
      if (reject === target) throw new Error('invalid signature')
      writeFileSync(file, readFileSync(file, 'utf8') + ':signed')
    }
    const compile = (tool: string, flags: string[], { env }: { env: NodeJS.ProcessEnv }) => {
      assert.equal(tool, 'makensis')
      assert.ok(flags.some(arg => arg.endsWith('DVERSION=' + version)))
      assert.ok(!Object.keys(env).some(key => key.startsWith('SPARK_')))
      const payload = readFileSync(join(work, 'payload/Spark Harness.exe'), 'utf8')
      assert.equal(payload, 'fused:signed')
      order.push('nsis')
      writeFileSync(join(work, 'SparkHarness-Windows.exe'), 'setup:' + payload)
    }
    const build = makeExe(work, bundle, output, version, sign, compile)
    if (reject) await assert.rejects(build, /invalid signature/)
    else {
      await build
      assert.equal(readFileSync(output, 'utf8'), 'setup:fused:signed:signed')
    }
    assert.deepEqual(order, reject === 'app' ? ['app'] : ['app', 'nsis', 'installer'])
  }
})

test('Windows credentials are mandatory, consumed before subprocesses and delivered only on signer stdin', t => {
  const pfx = Buffer.from('synthetic windows identity').toString('base64')
  const password = 'synthetic password'
  const vars = {
    SPARK_WINDOWS_CERTIFICATE_BASE64: pfx, SPARK_WINDOWS_CERTIFICATE_PASSWORD: password, SPARK_WINDOWS_CERT_SHA256: pin,
  }
  for (const invalid of [undefined, '', pin.slice(1), pin.toLowerCase(), pin + '\n']) {
    assert.throws(() => windowsCertificatePin(invalid))
  }
  for (const bad of [
    { SPARK_WINDOWS_CERTIFICATE_BASE64: 'not-a-pfx!' }, { SPARK_WINDOWS_CERTIFICATE_PASSWORD: '' },
    { SPARK_WINDOWS_CERT_SHA256: '' }, { SPARK_WINDOWS_CERTIFICATE_BASE64: '' },
  ]) assert.throws(() => takeWindowsIdentity({ ...vars, ...bad }))
  const identity = takeWindowsIdentity(vars)
  assert.deepEqual(vars, { SPARK_WINDOWS_CERT_SHA256: pin })
  if (!process.env.SystemRoot) systemRoot(t)
  let input: Buffer | undefined
  const execute = (exe: string, args: string[], options: { env: NodeJS.ProcessEnv; input: Buffer }) => {
    assert.match(exe, /powershell\.exe$/)
    const metadata = JSON.stringify([args, options.env])
    assert.ok(!metadata.includes(pfx) && !metadata.includes(password))
    assert.equal(options.env.SPARK_WINDOWS_CERT_SHA256, pin)
    assert.match(args.at(-1)!, /Set-AuthenticodeSignature .* -HashAlgorithm SHA256/)
    assert.doesNotMatch(args.at(-1)!, /Import-PfxCertificate|Cert:\\|PersistKeySet/)
    input = options.input
    assert.deepEqual(JSON.parse(input.toString()), { pfx, password })
    return { status: 1, stderr: password }
  }
  assert.throws(() => signWindowsFile('file.exe', version, true, identity, execute), (error: Error) => {
    assert.match(error.message, /Windows 签名失败/)
    return !error.message.includes(password)
  })
  assert.ok(input && input.every(byte => byte === 0))
})

test('Windows inspection closes stdin immediately and limits only the NSIS receipt check to 15 seconds', async t => {
  if (!process.env.SystemRoot) systemRoot(t)
  const execute = promisify(execFile)
  const reader = `
    process.stdin.on('data', () => process.exit(2))
    process.stdin.on('end', () => console.log('EOF'))
  `
  for (const [stage, budget] of [
    ['releaseApp', 120_000], ['releaseInstaller', 120_000], ['releaseEmbedded', 120_000], ['releaseTamper', 120_000],
    ['currentApp', 60_000], ['updateInstaller', 60_000], ['local', 60_000], ['installedApp', 15_000],
  ] as const) {
    let timeout
    const result = await runWindowsInspection(stage, 'fixture', {}, (_exe, _args, options) => {
      timeout = options.timeout
      return execute(process.execPath, ['-e', reader], { ...options, timeout: 3000 })
    })
    assert.equal(timeout, budget, stage)
    assert.equal(result, 'EOF')
  }
})

test('Windows inspection distinguishes a killed verifier from a nonzero exit without echoing the command or output', async t => {
  if (!process.env.SystemRoot) systemRoot(t)
  const execute = promisify(execFile)
  for (const [stage, action, expected] of [
    ['releaseApp', 'setInterval(() => {}, 1000)', /发行主程序验签超时（120 秒）/],
    ['releaseEmbedded', 'process.exit(7)', /解包主程序验签失败（PowerShell 退出码 7）/],
  ] as const) {
    const attempt = runWindowsInspection(stage, 'fixture-script', {}, (_exe, _args, options) =>
      execute(process.execPath, ['-e', `console.log('fixture-cert'); console.error('fixture-path'); ${action}`],
        { ...options, timeout: stage === 'releaseApp' ? 100 : 3000 }))
    await assert.rejects(attempt, (error: Error) => {
      assert.match(error.message, expected)
      assert.doesNotMatch(inspect(error), /fixture-|Command failed|stdout:|stderr:/)
      return true
    })
  }
})

test('Windows update stops before installation on a bad signed digest or a failed local inspection',
  { skip: process.platform === 'win32' && 'The isolated PowerShell stand-in uses /bin/sh' }, async t => {
    const root = systemRoot(t)
    const bin = join(root, 'System32/WindowsPowerShell/v1.0')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'powershell.exe'), `#!/bin/sh
      case "$4" in
        *WinVerifyTrust*) printf '80096010' ;;
        *Get-AuthenticodeSignature*) exit 9 ;;
        *) exit 11 ;;
      esac
    `, { mode: 0o700 })
    const blocked = async () => { throw new Error('should not install or launch') }
    const update = (identity?: string) => replaceWindows(root, 'setup.exe', '0.1.2', version, blocked, blocked, identity)
    await assert.rejects(update(pin), /Authenticode 文件签名验证失败/)
    await assert.rejects(update(), /本地安装包验签失败（PowerShell 退出码 9）/)
  })

test('only verified or untrusted-root results for the exact self-signed code certificate are accepted',
  { skip: process.platform === 'win32' && 'The isolated OpenSSL fixture uses POSIX /dev/null' }, t => {
    const root = fixture(t)
    const certificate = (purpose: string) => {
      const config = join(root, 'openssl.cnf')
      writeFileSync(config, '[req]\ndistinguished_name=dn\n[dn]\n[leaf]\nbasicConstraints=critical,CA:false\n' +
        'keyUsage=critical,digitalSignature\nextendedKeyUsage=' + purpose + '\n')
      const pem = execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:3072', '-sha256', '-nodes',
        '-keyout', '/dev/null', '-config', config, '-extensions', 'leaf', '-days', '1', '-subj', '/CN=Spark Harness'],
      { cwd: root, env: { HOME: root }, stdio: ['ignore', 'pipe', 'pipe'] })
      return new X509Certificate(pem)
    }
    const signing = certificate('codeSigning')
    const expected = signing.fingerprint256.replaceAll(':', '')
    const der = signing.raw.toString('base64')
    for (const code of ['00000000', '800B0109']) {
      assertWindowsSignature(code + ':' + der, expected)
      assert.throws(() => assertWindowsSignature(code + ':' + der, pin), /指纹/)
    }
    for (const code of ['80096010', '800B0004', '800B0100', 'NotTrusted', 'UnknownError', '']) {
      assert.throws(() => assertWindowsSignature(code + ':' + der, expected))
    }
    const unrelated = certificate('serverAuth')
    assert.throws(() => assertWindowsSignature('800B0109:' + unrelated.raw.toString('base64'),
      unrelated.fingerprint256.replaceAll(':', '')), /用途/)
    t.mock.method(Date, 'now', () => signing.validToDate.getTime())
    assert.throws(() => assertWindowsSignature('800B0109:' + der, expected), /有效期/)
  })
