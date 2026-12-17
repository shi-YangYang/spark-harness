import {
  lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export function readSource(file) {
  if (!lstatSync(file).isFile() || realpathSync(file) !== resolve(file)) {
    throw new Error('Expected a regular file with no symlinks: ' + file)
  }
  return readFileSync(file)
}

// --patch paths resolve relative to their own file. Keep the SDK overlay
// beside its compiled plugin, without generating a per-launch writable copy.
export function stageSdkPolicy(stage) {
  const file = 'src/sdk/program-files.patch.yml'
  const source = readSource(file).toString('utf8')
  const compiled = source.replace('./program-files.ts', './program-files.js')
  if (compiled === source || !lstatSync(join(stage, 'src/sdk/program-files.js')).isFile()) {
    throw new Error('SDK 文件访问策略未编译')
  }
  writeFileSync(join(stage, file), compiled, { flag: 'wx' })
  // DSH treats every host row as a potential source of its nearest
  // package's dsh.client. The fixed file policy is not a second Web client.
  const boundary = 'src/sdk/package.json'
  writeFileSync(join(stage, boundary), readSource(boundary), { flag: 'wx' })
}

export function directory(path) {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (entry && !entry.isDirectory()) throw new Error('Expected a real directory: ' + path)
  return !!entry
}

// One writer for the standalone Web, resource and full workbench builds.
// Never merge a new tree into an existing release or replace dist itself.
export async function publish(outputs, prepare) {
  if (!directory('dist')) mkdirSync('dist')
  const work = join('dist', '.workbench-stage')
  if (directory(work)) throw new Error('构建目录已占用；若上次构建中断，请先检查并移走 ' + work)
  mkdirSync(work, { mode: 0o700 })
  const next = join(work, 'next')
  const undo = []
  let keep = false
  try {
    mkdirSync(next)
    await prepare(next)
    for (const name of outputs) {
      const output = join('dist', name)
      const parent = dirname(output)
      if (!directory(parent)) {
        mkdirSync(parent)
        undo.push(() => rmdirSync(parent))
      }
      if (directory(output)) {
        const previous = join(work, 'previous', name)
        mkdirSync(dirname(previous), { recursive: true })
        renameSync(output, previous)
        undo.push(() => renameSync(previous, output))
      }
      const staged = join(next, name)
      renameSync(staged, output)
      undo.push(() => renameSync(output, staged))
    }
  } catch (error) {
    const failures = []
    for (const restore of undo.reverse()) {
      try { restore() } catch (failure) { failures.push(failure) }
    }
    if (failures.length) {
      keep = true
      throw new AggregateError([error, ...failures], '还原未完成，保留构建与备份目录：' + work)
    }
    throw error
  } finally {
    if (!keep) rmSync(work, { recursive: true, force: true })
  }
}
