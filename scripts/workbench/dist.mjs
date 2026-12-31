import { realpathSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installerName } from '../../src/shared/desktop-release.ts'
import { windowsCertificatePin } from '../../src/updates/windows-signature.ts'
import { releaseArguments, releaseVersion } from '../release-version.mjs'
import { checkDestination, publishInstaller } from './installer-files.mjs'
import { stageRuntime } from './distribution-runtime.mjs'
import { makeDmg, packageDesktop } from './distribution-shell.mjs'
import { readSource } from './publish.mjs'

export { publishInstaller }

export function installerTarget(platform, host = process.platform, cpu = process.arch) {
  if (platform === 'darwin' && host === 'darwin' && cpu === 'arm64') return { platform, arch: 'arm64' }
  if (platform === 'win32' && (host === 'darwin' || host === 'win32')) return { platform, arch: 'x64' }
  throw new Error('DMG 请使用 Apple Silicon Mac 构建，Windows x64 安装包请使用 Mac 或 Windows 构建')
}

async function distribute(platform, args) {
  const target = installerTarget(platform)
  // Public pin only. No local PFX discovery and no unsigned CD fallback.
  const windowsPin = platform === 'win32' && process.env.GITHUB_ACTIONS === 'true'
    ? windowsCertificatePin(process.env.SPARK_WINDOWS_CERT_SHA256) : undefined
  const project = JSON.parse(readSource('package.json'))
  project.version = releaseVersion(project, process.env, releaseArguments(args)).version
  const file = installerName(project.version, platform + '-' + target.arch)
  checkDestination(file)
  const work = await mkdtemp(join(realpathSync(tmpdir()), 'spark-'))
  try {
    const output = join(work, file)
    const runtime = await stageRuntime(work, project, target, windowsPin)
    const bundle = await packageDesktop(work, project, target, runtime)
    if (platform === 'darwin') await makeDmg(work, bundle, output)
    else if (windowsPin) {
      const { stageWindowsInput } = await import('./windows-input.mjs')
      await stageWindowsInput(work, bundle, project.version, windowsPin)
      return
    } else {
      const { makeExe } = await import('./distribution-windows.mjs')
      await makeExe(work, bundle, output, project.version)
    }
    await publishInstaller(output)
    console.log(platform === 'darwin' ? 'macOS 本地临时签名，未公证。' : '本地 Windows 开发包未签名，正式签名仅在 Draft Release 中执行。')
  } finally { await rm(work, { recursive: true, force: true, maxRetries: 3 }) }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const platform = args.length && !args[0].startsWith('-') ? args.shift() : process.platform
  await distribute(platform, args)
}
