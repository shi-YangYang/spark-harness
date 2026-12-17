import { flipFuses, FuseVersion, FuseV1Options } from '@electron/fuses'
import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import { mkdir, readdir, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { electronZip } from './distribution-inputs.mjs'
import { stageShell } from './distribution-runtime.mjs'
import { readSource } from './publish.mjs'

const name = 'Spark Harness'

async function iconFor(work, platform) {
  const source = readSource('web/public/spark.png')
  const resize = size => sharp(source).resize(size, size).ensureAlpha().png()
  if (platform === 'darwin') {
    const set = join(work, 'spark.iconset')
    const icon = join(work, 'spark.icns')
    await mkdir(set)
    for (const size of [16, 32, 128, 256, 512]) {
      const file = join(set, 'icon_' + size + 'x' + size)
      await resize(size).toFile(file + '.png')
      await resize(2 * size).toFile(file + '@2x.png')
    }
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', set, '-o', icon], { stdio: 'inherit' })
    return icon
  }

  // ICO directory followed by self-contained 32-bit PNG frames (0 = 256px).
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  const header = Buffer.alloc(6 + sizes.length * 16)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  const frames = []
  let offset = header.length
  for (const [index, size] of sizes.entries()) {
    const frame = await resize(size).toBuffer()
    const start = 6 + index * 16
    header[start] = header[start + 1] = size % 256
    header.writeUInt16LE(1, start + 4)
    header.writeUInt16LE(32, start + 6)
    header.writeUInt32LE(frame.length, start + 8)
    header.writeUInt32LE(offset, start + 12)
    frames.push(frame)
    offset += frame.length
  }
  const icon = join(work, 'spark.ico')
  await writeFile(icon, Buffer.concat([header, ...frames]))
  return icon
}

export async function packageDesktop(work, project, target, runtime) {
  const dir = join(work, 'shell')
  await stageShell(dir, project, runtime, target)
  const icon = await iconFor(work, target.platform)
  const electronVersion = project.devDependencies.electron
  const [bundle] = await packager({
    ...target, dir, name, icon, electronVersion, appVersion: project.version,
    appBundleId: 'com.sparkharness.desktop', appCategoryType: 'public.app-category.productivity',
    appCopyright: 'Copyright © 2026 小洋', darwinDarkModeSupport: true,
    win32metadata: { CompanyName: name, ProductName: name, FileDescription: name },
    electronZipDir: await electronZip(work, target, electronVersion),
    out: join(work, 'packaged'), tmpdir: work, asar: true, prune: false, extraResource: runtime,
    osxSign: false, osxNotarize: false, windowsSign: false,
  })
  const executable = join(bundle, name + (target.platform === 'darwin' ? '.app' : '.exe'))
  await flipFuses(executable, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  })
  return bundle
}

export async function makeDmg(work, bundle, output) {
  const volume = join(work, 'volume')
  await mkdir(volume)
  const app = join(volume, name + '.app')
  await rename(join(bundle, name + '.app'), app)
  for (const file of ['LICENSE', 'LICENSES.chromium.html']) {
    await rename(join(bundle, file), join(app, 'Contents', 'Resources', file))
  }

  // Seal Electron's changed framework and helper bundles first. Never deep
  // sign the app: the Node runtime and third-party native files are resources.
  const codesign = args => execFileSync('/usr/bin/codesign', args, { stdio: 'inherit' })
  const local = ['--force', '--sign', '-', '--timestamp=none']
  const frameworks = join(app, 'Contents', 'Frameworks')
  for (const file of await readdir(frameworks)) {
    if (/\.(?:app|framework)$/.test(file)) codesign([...local, '--deep', join(frameworks, file)])
  }
  codesign([...local, app])
  codesign(['--verify', '--deep', '--strict', app])
  await symlink('/Applications', join(volume, 'Applications'))
  execFileSync('/usr/bin/hdiutil', [
    'create', '-volname', name, '-srcfolder', volume, '-fs', 'HFS+', '-format', 'UDZO', output,
  ], { stdio: 'inherit' })
}
