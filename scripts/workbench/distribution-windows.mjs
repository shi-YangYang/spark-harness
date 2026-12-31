import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readSource } from './publish.mjs'

// Compile an exact uninstall list. A mutable receipt on the user's machine
// must never decide which paths may be deleted.
export function installerInventory(root) {
  const files = []
  const directories = []
  function visit(source, prefix) {
    const entries = readdirSync(source, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : 1)) {
      if (/[\\/:*?"<>|\x00-\x1f]/.test(entry.name) || /[. ]$/.test(entry.name)
        || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(entry.name)) {
        throw new Error('无效的 Windows 文件名：' + entry.name)
      }
      const path = prefix + '\\' + entry.name.replaceAll('$', '$$$$')
      if (entry.isDirectory()) {
        directories.push(path)
        visit(join(source, entry.name), path)
      } else if (entry.isFile()) files.push(path)
      else throw new Error('Windows 发行包不允许链接：' + path)
    }
  }
  visit(root, '')
  return {
    checks: ['', ...directories].map(path => 'StrCpy $0 "$Tree' + path + '"\nCall ${prefix}CheckDirectory').join('\n'),
    cleanup: [
      ...files.map(path => 'Delete "$Tree' + path + '"'),
      ...directories.reverse().map(path => 'RMDir "$Tree' + path + '"'),
    ].join('\n'),
  }
}

// Electron resources and fuses are final before this point. A release signs
// the actual payload before compression, then the unchanged NSIS output.
export async function makeExe(work, bundle, output, version, signAndVerify, compile = execFileSync) {
  const payload = join(work, 'payload')
  await rename(bundle, payload)
  const { checks, cleanup } = installerInventory(payload)
  if (signAndVerify) await signAndVerify(join(payload, 'Spark Harness.exe'))
  const layout = createHash('sha256').update(cleanup).digest('hex')
  await writeFile(join(work, 'checks.nsh'), '\uFEFF' + checks)
  await writeFile(join(work, 'cleanup.nsh'), '\uFEFF' + cleanup)
  await writeFile(join(work, 'setup.nsi'), '\uFEFF!define LAYOUT "' + layout + '"\n' + readSource('scripts/workbench/setup.nsi'))
  const option = process.platform === 'win32' ? '/' : '-'
  const { PATH, SystemRoot, TEMP, TMP, TMPDIR, USERPROFILE, HOME, LANG, LC_CTYPE, LC_ALL } = process.env
  compile('makensis', [option + 'NOCONFIG', option + 'V2', option + 'DVERSION=' + version, 'setup.nsi'], {
    cwd: work, stdio: 'inherit',
    env: { PATH, SystemRoot, TEMP, TMP, TMPDIR, USERPROFILE, HOME, LANG, LC_CTYPE, LC_ALL },
  })
  await rename(join(work, 'SparkHarness-Windows.exe'), output)
  if (signAndVerify) await signAndVerify(output)
}
