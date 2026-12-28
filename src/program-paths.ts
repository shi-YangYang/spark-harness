import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { kernelRoot, packagedRuntime } from './kernel.ts'
import { TeamError } from './shared/team.ts'

function contains(root: string, file: string) {
  const path = relative(root, file)
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}

// Like DSH's local filesystem, keep POSIX parent traversal physical until
// realpath. New files inherit the real location of the nearest existing parent.
function physical(path: string) {
  const suffix: string[] = []
  while (!lstatSync(path, { throwIfNoEntry: false })) {
    const parent = dirname(path)
    if (parent === path || basename(path) === '..') throw new Error('无法确认路径')
    suffix.unshift(basename(path))
    path = parent
  }
  return join(realpathSync.native(path), ...suffix)
}

/** The installed kernel is the entire runtime. A checkout remains a usable
 * project; only its built kernel and active compiled program are reserved. */
export function programBoundary(update?: string, launchDirectory?: string) {
  const kernel = resolve(kernelRoot)
  const paths = [kernel]
  if (packagedRuntime) paths.push(join(dirname(kernel), 'app.asar'))
  else if (import.meta.url.endsWith('.js')) {
    for (const dir of ['src', 'web', 'admin']) paths.push(join(dirname(kernel), dir))
  }
  if (update) paths.push(update)
  if (launchDirectory) paths.push(launchDirectory)
  const roots = [...new Set(paths.flatMap(path => [path, physical(path)]))]
  // A missing or linked optional runtime is unavailable, not authority over its link target.
  if (!packagedRuntime) roots.push(join(dirname(kernel), 'wechat'))
  return (path: string, cwd: string, recursive = false) => {
    try {
      const absolute = process.platform === 'win32' ? resolve(cwd, path) : isAbsolute(path) ? path : cwd + sep + path
      const actual = physical(absolute)
      return roots.some(root => contains(root, absolute) || contains(root, actual) ||
        (recursive && (contains(absolute, root) || contains(actual, root))))
    } catch {
      // A broken link, loop or inaccessible ancestor must not become permission.
      return true
    }
  }
}

export function requireWorkspace(path: string) {
  if (programBoundary()(path, process.cwd())) {
    throw new TeamError(400, 'invalid_workspace', '请选择 Spark Harness 程序目录之外的工作区。')
  }
}
