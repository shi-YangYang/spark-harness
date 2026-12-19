import { spawnSync } from 'node:child_process'
import { createHash, createPrivateKey, X509Certificate } from 'node:crypto'
import {
  appendFileSync, createReadStream, lstatSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { ANDROID_PACKAGE } from '../../src/shared/android-version.ts'
import { apkName } from '../release-draft.mjs'
import { releaseVersion } from '../release-version.mjs'

const input = 'dist/android-input'
const unsigned = join(input, 'app-release-unsigned.apk')
const destination = 'dist/installers'

// Consume only the protected step's environment. No configuration discovery,
// third-party modules or build hooks run on the signing runner.
function takeIdentity() {
  const bundle = process.env.SPARK_ANDROID_SIGNING_BUNDLE
  delete process.env.SPARK_ANDROID_SIGNING_BUNDLE
  const expected = process.env.SPARK_ANDROID_CERT_SHA256
  if (!bundle || !/^[A-F0-9]{64}$/.test(expected ?? '')) {
    throw new Error('请在 spark-release 设置 Secret SPARK_ANDROID_SIGNING_BUNDLE_V2 和变量 SPARK_ANDROID_CERT_SHA256_V2')
  }
  try {
    const bytes = Buffer.from(bundle, 'base64')
    if (bytes.toString('base64') !== bundle) throw new Error()
    const parts = /^(-----BEGIN PRIVATE KEY-----\n[A-Za-z0-9+/=\n]+-----END PRIVATE KEY-----\n)(-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n)$/.exec(bytes.toString('utf8'))
    bytes.fill(0)
    if (!parts) throw new Error()
    const key = createPrivateKey(parts[1])
    const cert = new X509Certificate(parts[2])
    const now = Date.now()
    if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength !== 3072
        || !cert.checkPrivateKey(key) || cert.subject !== cert.issuer || !cert.verify(cert.publicKey)
        || !(cert.validFromDate.getTime() <= now && now < cert.validToDate.getTime())
        || cert.fingerprint256.replaceAll(':', '') !== expected) throw new Error()
    return { key, certificate: parts[2], expected }
  } catch {
    throw new Error('Android 签名材料、有效期或证书指纹不匹配')
  }
}

function sdk(tool, args, { expectUnsigned = false, password } = {}) {
  const { ANDROID_HOME, JAVA_HOME } = process.env
  if (!isAbsolute(ANDROID_HOME ?? '') || !isAbsolute(JAVA_HOME ?? '')) throw new Error('需要 Android SDK 及 JDK 17')
  const command = join(ANDROID_HOME, 'build-tools/36.0.0', tool)
  const result = spawnSync(command, args, {
    env: { JAVA_HOME, PATH: join(JAVA_HOME, 'bin') + ':/usr/bin:/bin', LC_ALL: 'C' },
    encoding: 'utf8', timeout: 120000, input: password, stdio: [password ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  })
  // Accept only the unsigned output of our AGP build. A failed tool or an
  // invalid signature is not evidence of an unsigned input.
  if (expectUnsigned) {
    if (result.status !== 1 || result.stdout || result.stderr.trim() !== 'DOES NOT VERIFY\nERROR: Missing META-INF/MANIFEST.MF') {
      throw new Error('Android 输入不是预期的未签名 APK')
    }
  } else if (result.status !== 0) throw new Error('Android ' + tool + ' 执行失败')
  return result.stdout
}

function checkApk(path, { version, androidVersionCode }) {
  sdk('zipalign', ['-c', '-P', '16', '4', path])
  const info = sdk('aapt2', ['dump', 'badging', path])
  const header = "package: name='" + ANDROID_PACKAGE + "' versionCode='" + androidVersionCode
    + "' versionName='" + version + "'"
  const manifest = sdk('aapt2', ['dump', 'xmltree', '--file', 'AndroidManifest.xml', path])
  if (!info.startsWith(header + ' ') || !/^minSdkVersion:'26'$/m.test(info) || !/^targetSdkVersion:'36'$/m.test(info)
      || !info.includes("\nlaunchable-activity: name='" + ANDROID_PACKAGE + ".MainActivity'")
      || /^application-debuggable/m.test(info) || / A: split=|:(?:debuggable|testOnly|versionCodeMajor)\(/.test(manifest)) {
    throw new Error('Android 应用标识、版本、SDK 或正式清单不符')
  }
}

function sign(source, path, identity) {
  const options = ['--v1-signing-enabled', 'false', '--v2-signing-enabled', 'true', '--v3-signing-enabled', 'true',
    '--v4-signing-enabled', 'false', '--out', path, source]
  if (identity.keystore) {
    const password = identity.readPassword()
    try {
      if (!password.length || password.includes(10) || password.includes(13)) throw new Error('Android 钥匙串密码无效')
      sdk('apksigner', ['sign', '--ks', identity.keystore, '--ks-type', 'PKCS12', '--ks-key-alias', 'spark-android',
        '--ks-pass', 'stdin', ...options], { password })
    } finally { password.fill(0) }
    return
  }
  const temporary = process.env.RUNNER_TEMP
  if (!isAbsolute(temporary ?? '')) throw new Error('缺少签名临时目录')
  const directory = mkdtempSync(join(temporary, 'spark-android-'))
  try {
    const key = join(directory, 'app.pk8')
    const cert = join(directory, 'app.pem')
    const der = identity.key.export({ type: 'pkcs8', format: 'der' })
    try { writeFileSync(key, der, { flag: 'wx', mode: 0o600 }) } finally { der.fill(0) }
    writeFileSync(cert, identity.certificate, { flag: 'wx', mode: 0o600 })
    sdk('apksigner', ['sign', '--key', key, '--cert', cert, ...options])
  } finally { rmSync(directory, { recursive: true, force: true }) }
}

const verify = ['verify', '--verbose', '--print-certs']

function checkSignature(path, expected) {
  const report = sdk('apksigner', [...verify, path])
  const fingerprints = [...report.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})$/gim)]
  if (!/^Number of signers: 1$/m.test(report) || !/^Verified using v2 scheme .*: true$/m.test(report)
      || !/^Verified using v3 scheme .*: true$/m.test(report) || fingerprints.length !== 1
      || fingerprints[0][1].toUpperCase() !== expected) throw new Error('Android 成品签名或证书指纹不匹配')
}

export async function apkDigest(path) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size === 0 || stat.size > 512 * 1024 * 1024) {
    throw new Error('APK 必须是非空普通文件且不超过 512 MiB')
  }
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export async function signApk(source, path, release, identity, expectedDigest) {
  if (await apkDigest(source) !== expectedDigest) {
    throw new Error('Android 输入必须是本次构建的唯一 APK，且摘要一致')
  }
  checkApk(source, release)
  sdk('apksigner', [...verify, source], { expectUnsigned: true })
  sign(source, path, identity)
  checkApk(path, release)
  checkSignature(path, identity.expected)
  return apkDigest(path)
}

async function signAndroid() {
  const identity = takeIdentity()
  const release = releaseVersion(JSON.parse(readFileSync('package.json', 'utf8')))
  const name = apkName(release.version)
  if (!lstatSync(input).isDirectory() || readdirSync(input).length !== 1) throw new Error('Android 输入必须是唯一 APK')
  const existing = lstatSync(destination, { throwIfNoEntry: false })
  if (existing && (!existing.isDirectory() || readdirSync(destination).length)) throw new Error('不能覆盖已有制品')
  const stage = mkdtempSync('dist/.android-')
  try {
    const path = join(stage, name)
    const hash = await signApk(unsigned, path, release, identity, process.env.SPARK_ANDROID_UNSIGNED_SHA256)
    if (readdirSync(stage).length !== 1) throw new Error('签名输出必须仅包含一个 APK')
    writeFileSync(path + '.sha256', hash + '  ' + name + '\n', { flag: 'wx' })
    renameSync(stage, destination)
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'apk_sha256=' + hash + '\n')
    console.log('已签名并校验：' + name + '，SHA-256 ' + hash)
  } finally { rmSync(stage, { recursive: true, force: true }) }
}

if (import.meta.main) await signAndroid()
