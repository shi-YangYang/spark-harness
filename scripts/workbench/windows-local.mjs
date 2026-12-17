import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { constants, lstatSync, readFileSync } from 'node:fs'
import { cp, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import { URL } from 'node:url'
import { localShell } from './local-shell.mjs'

const name = 'Spark Harness'
const binary = name + '.exe'
const cli = join('resources', 'default_app.asar')

// Use the same resource API as Electron Packager, but retain the CLI runtime:
// the parent process owns the services and passes the desktop entry on argv.
async function desktopBinary(executable, logo) {
  const { windowsIcon } = await import('./desktop-icon.mjs')
  const { Data, NtExecutable, NtExecutableResource, Resource } = await import('resedit')
  const icon = Data.IconFile.from(await windowsIcon(logo))
  const exe = NtExecutable.from(readFileSync(executable))
  const resources = NtExecutableResource.from(exe)
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries)
  const versions = Resource.VersionInfo.fromEntries(resources.entries)
  if (groups.length !== 1 || versions.length !== 1) throw new Error('无法识别 Electron 的 Windows 应用资源')
  const group = groups[0]
  Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries, group.id, group.lang, icon.icons.map(frame => frame.data),
  )
  const version = versions[0]
  for (const language of version.getAllLanguagesForStringValues()) {
    version.setStringValues(language, {
      CompanyName: name, ProductName: name, FileDescription: name, InternalName: binary, OriginalFilename: binary,
    })
  }
  version.outputToResourceEntries(resources.entries)
  resources.outputResource(exe)
  return Buffer.from(exe.generate())
}

export async function localWindowsElectron(root, executable, signal) {
  signal.throwIfAborted()
  const original = dirname(executable)
  const file = lstatSync(executable)
  if (basename(executable) !== 'electron.exe' || !file.isFile()) throw new Error('需要 Electron 开发运行时')
  const logo = readFileSync(join(root, 'dist/web/spark.png'))
  // Fingerprint the runtime without reading the entire EXE on every startup.
  const key = createHash('sha256')
    .update(readFileSync(join(original, 'version')))
    .update(':' + file.size + ':' + file.mtimeMs).update(logo)
    .update(readFileSync(import.meta.filename))
    .update(readFileSync(new URL('./desktop-icon.mjs', import.meta.url))).digest('hex')
  const target = await localShell(root, key, async stage => {
    await cp(original, stage, {
      recursive: true, mode: constants.COPYFILE_FICLONE,
      filter(path) {
        const item = relative(original, path)
        return path !== executable && (!item.startsWith('resources' + sep) || item === cli)
      },
    })
    if (!lstatSync(join(stage, cli)).isFile()) throw new Error('缺少 Electron 默认入口')
    signal.throwIfAborted()
    await writeFile(join(stage, binary), await desktopBinary(executable, logo), { flag: 'wx', signal })
  })
  return join(target, binary)
}
