import { spawnSync } from 'node:child_process'
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { ANDROID_PACKAGE } from '../../src/shared/android-version.ts'
import { apkName } from '../release-draft.mjs'
import { androidRelease, releaseArguments } from '../release-version.mjs'
import { checkDestination, installerSettings, publishInstaller } from './installer-files.mjs'
import { directory, readSource } from './publish.mjs'
import { apkDigest, signApk } from './sign-android.mjs'

function keychainPassword() {
  const result = spawnSync('/usr/bin/security', [
    'find-generic-password', '-s', 'Spark Harness Android Release', '-a', ANDROID_PACKAGE, '-w',
  ], { stdio: ['ignore', 'pipe', 'ignore'], env: { HOME: process.env.HOME }, timeout: 60000 })
  if (result.status !== 0) throw new Error('无法从 Mac 钥匙串读取 Android 发行密码')
  const bytes = result.stdout
  return bytes.at(-1) === 10 ? bytes.subarray(0, -1) : bytes
}

function buildUnsigned(release, relay) {
  // Pass only build inputs. Do not start the Keychain lookup until the
  // build has exited and the expected unsigned manifest has been checked.
  const { JAVA_HOME, ANDROID_HOME, PATH, HOME, TMPDIR, GRADLE_USER_HOME, ANDROID_USER_HOME } = process.env
  const result = spawnSync('./android/gradlew', ['-p', 'android', '--no-daemon', ':app:assembleRelease'], {
    stdio: 'inherit',
    env: {
      JAVA_HOME, ANDROID_HOME, PATH, HOME, TMPDIR, GRADLE_USER_HOME, ANDROID_USER_HOME,
      SPARK_INSTALLER_RELAY_URL: relay, SPARK_RELEASE_VERSION: release.version,
      SPARK_ANDROID_VERSION_CODE: String(release.androidVersionCode),
    },
  })
  if (result.status !== 0) throw new Error('Android 正式包构建失败')
  const output = 'android/app/build/outputs/apk/release'
  const apks = readdirSync(output).filter(name => name.endsWith('.apk'))
  if (apks.length !== 1 || apks[0] !== 'app-release-unsigned.apk') throw new Error('构建结果必须是唯一的未签名 APK')
  return join(output, apks[0])
}

export async function distributeAndroid(args, readPassword = keychainPassword) {
  const release = androidRelease(JSON.parse(readSource('package.json')), process.env, releaseArguments(args))
  const name = apkName(release.version)
  checkDestination(name)
  if (process.env.GITHUB_ACTIONS === 'true' || (process.platform !== 'darwin' && readPassword === keychainPassword)) {
    throw new Error('本地 Android 正式签发需要配置发行身份的 Mac')
  }
  const keystore = '.spark-signing/android-release.p12'
  const stat = directory('.spark-signing') && lstatSync(keystore, { throwIfNoEntry: false })
  if (!stat || !stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077)) {
    throw new Error('需要仅限本人读取的 Android V2 发行证书文件（chmod 600）')
  }
  const settings = installerSettings('SPARK_ANDROID_CERT_SHA256_V2')
  const expected = settings.SPARK_ANDROID_CERT_SHA256_V2
  if (!settings.SPARK_INSTALLER_RELAY_URL || !/^[A-F0-9]{64}$/.test(expected ?? '')) {
    throw new Error('请同时配置 SPARK_INSTALLER_RELAY_URL 和 SPARK_ANDROID_CERT_SHA256_V2')
  }
  const output = buildUnsigned(release, settings.SPARK_INSTALLER_RELAY_URL)
  const digest = await apkDigest(output)
  if (!directory('dist')) mkdirSync('dist')
  const stage = mkdtempSync('dist/.android-')
  try {
    const source = join(stage, 'app-release-unsigned.apk')
    const path = join(stage, name)
    copyFileSync(output, source)
    const hash = await signApk(source, path, release, { keystore, expected, readPassword }, digest)
    await publishInstaller(path, hash)
  } finally { rmSync(stage, { recursive: true, force: true }) }
}

if (import.meta.main) await distributeAndroid(process.argv.slice(2))
