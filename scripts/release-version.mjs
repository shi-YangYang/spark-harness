import { parseArgs } from 'node:util'
import { androidVersionCode, parseAndroidVersionCode } from '../src/shared/android-version.ts'

// Keep this module dependency-free: the protected Android signer and the
// draft writer do not install packages. CLI flags only override this invocation.
export function releaseArguments(args) {
  return parseArgs({
    args, options: { version: { type: 'string' }, 'android-version-code': { type: 'string' } },
  }).values
}

export function releaseVersion(project, env = process.env, values = {}) {
  const selected = values.version ?? env.SPARK_RELEASE_VERSION
  const version = selected === undefined && env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ? project.version : selected
  const automatic = typeof version === 'string' ? androidVersionCode(version) : undefined
  if (automatic === undefined) throw new Error('Android 发行版本须为 X.Y.Z，三段上限分别为 2099、999、999')
  const input = values['android-version-code'] ?? env.SPARK_ANDROID_VERSION_CODE
  const code = input === undefined || input === '' ? automatic : parseAndroidVersionCode(input)
  if (code === undefined) throw new Error('Android versionCode 须为 1 至 2100000000 的十进制整数，不允许前导零')
  return { version, androidVersionCode: code }
}
