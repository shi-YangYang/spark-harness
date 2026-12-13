import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative, sep } from 'node:path'

/** Entrypoints used by the personal Web/SDK launch and the native profiles they load. */
export const kernelEntries = [
  '@deepseek-ai/dsh/lib/bin.js',
  '@deepseek-ai/dsh-llm-pi-ai', '@deepseek-ai/dsh-llm-pi-ai/provider',
  '@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-app-boot',
  '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-web-app/startup', '@deepseek-ai/dsh-web-app/cordis.patch.yml',
  ...['standard', 'chat', 'ptc', 'minimal', 'cordis'].map(id => '@deepseek-ai/dsh-web-app/presets/' + id + '.patch.yml'),
  '@deepseek-ai/dsh-headless/cordis.patch.yml', '@deepseek-ai/dsh-sdk-preset/cordis.patch.yml',
  '@deepseek-ai/dsh-sdk-minimal/cordis.patch.yml', '@deepseek-ai/dsh-sdk-app',
]
const packages = [...new Set(kernelEntries.map(entry => entry.split('/').slice(0, 2).join('/')))]
const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

function inside(root: string, file: string) {
  const actual = realpathSync(file)
  const name = relative(join(realpathSync(root), 'node_modules'), actual)
  if (name === '..' || name.startsWith('..' + sep) || isAbsolute(name)) throw new Error('内核入口解析到了产物之外')
  return actual
}

/** Node normally searches parent node_modules; every exposed resolve must reject that fallback. */
export function scopedKernelRequire(root: string) {
  const native = createRequire(join(root, 'package.json'))
  const resolve: NodeJS.RequireResolve = Object.assign(
    (id: string, options?: { paths?: string[] }) => inside(root, native.resolve(id, options)),
    { paths: native.resolve.paths },
  )
  return { resolve }
}

/** Shared by manifest creation, cached builds and runtime validation. */
export function kernelFileHashes(root: string, patchedFiles: string[] = []) {
  const resolve = scopedKernelRequire(root).resolve
  const required = [...kernelEntries.map(entry => resolve(entry)),
    ...packages.map(name => inside(root, join(root, 'node_modules', name, 'package.json')))]
  return Object.fromEntries([...new Set([...patchedFiles, ...required])].map(file => {
    const actual = inside(root, file)
    return [relative(realpathSync(root), actual).split(sep).join('/'), digest(actual)]
  }))
}

export function verifiedKernelRequire(root: string) {
  const path = join(root, 'kernel.json')
  if (!existsSync(path)) throw new Error('Spark 内核尚未构建，请先运行 npm run build')
  try {
    const info = JSON.parse(readFileSync(path, 'utf8')) as { dsh: string; unregulated: string; files: Record<string, string> }
    if (info.dsh !== '0.3.0-rc.1' || info.unregulated !== '1.2.0') throw new Error('内核版本不匹配')
    const required = kernelFileHashes(root)
    for (const [file, hash] of Object.entries(required)) {
      if (info.files[file] !== hash) throw new Error('内核必需入口缺失或已改变：' + file)
    }
    for (const [file, hash] of Object.entries(info.files)) {
      if (digest(inside(root, join(root, file))) !== hash) throw new Error('内核文件已改变：' + file)
    }
    return scopedKernelRequire(root)
  } catch (cause) {
    throw new Error('Spark 内核不完整或已改变，请重新运行 npm run build', { cause })
  }
}

export function kernelIntact(root: string) {
  try { verifiedKernelRequire(root); return true } catch { return false }
}
