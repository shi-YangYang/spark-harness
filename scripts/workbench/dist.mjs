import { lstatSync, realpathSync } from 'node:fs'
import { copyFile, link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { desktopVersion, installerName } from '../../src/shared/desktop-release.ts'
import { sha256 } from './distribution-inputs.mjs'
import { stageRuntime } from './distribution-runtime.mjs'
import { makeDmg, packageDesktop } from './distribution-shell.mjs'
import { directory, readSource } from './publish.mjs'

const destination = 'dist/installers'

export function installerTarget(platform, host = process.platform, cpu = process.arch) {
  if (platform === 'darwin' && host === 'darwin' && cpu === 'arm64') return { platform, arch: 'arm64' }
  if (platform === 'win32' && (host === 'darwin' || host === 'win32')) return { platform, arch: 'x64' }
  throw new Error('DMG 请使用 Apple Silicon Mac 构建，Windows x64 安装包请使用 Mac 或 Windows 构建')
}

function checkDestination(file) {
  if (!directory('dist') || !directory(destination)) return
  for (const name of [file, file + '.sha256']) {
    if (lstatSync(join(destination, name), { throwIfNoEntry: false })) {
      throw new Error('发行文件已存在，请更改版本或先移走旧文件：' + join(destination, name))
    }
  }
}

// Put both files on the destination volume first. Exclusive links cannot
// overwrite an earlier release, even when two builds finish concurrently.
export async function publishInstaller(source) {
  const file = basename(source)
  checkDestination(file)
  await mkdir(destination, { recursive: true })
  const staging = await mkdtemp(join(destination, '.install-'))
  const artifact = join(destination, file)
  const checksum = artifact + '.sha256'
  try {
    const payload = join(staging, file)
    await copyFile(source, payload)
    const hash = await sha256(payload)
    await writeFile(payload + '.sha256', hash + '  ' + file + '\n')
    await link(payload + '.sha256', checksum)
    try { await link(payload, artifact) }
    catch (error) { await rm(checksum); throw error }
    console.log(resolve(artifact) + '\n' + resolve(checksum) + '\nSHA256 ' + hash)
  } finally { await rm(staging, { recursive: true, force: true }) }
}

async function distribute(platform = process.platform) {
  const target = installerTarget(platform)
  const project = JSON.parse(readSource('package.json'))
  if (!desktopVersion.safeParse(project.version).success) {
    throw new Error('桌面发行版本须为 X.Y.Z，每段不得超过 65535')
  }
  const file = installerName(project.version, platform + '-' + target.arch)
  checkDestination(file)
  const work = await mkdtemp(join(realpathSync(tmpdir()), 'spark-'))
  try {
    const output = join(work, file)
    const runtime = await stageRuntime(work, project, target)
    const bundle = await packageDesktop(work, project, target, runtime)
    if (platform === 'darwin') await makeDmg(work, bundle, output)
    else {
      const { makeExe } = await import('./distribution-windows.mjs')
      await makeExe(work, bundle, output, project.version)
    }
    await publishInstaller(output)
    console.log(platform === 'darwin' ? 'macOS 本地临时签名，未公证。' : 'Windows 安装包未签名。')
  } finally { await rm(work, { recursive: true, force: true, maxRetries: 3 }) }
}

if (import.meta.main) await distribute(process.argv[2])
