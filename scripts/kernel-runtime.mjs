import { chmodSync, constants, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { easySearchPackage } from '../src/kernel-contract.ts'

function readManifest(path) {
  if (realpathSync(path) !== path || !lstatSync(path).isFile()) throw new Error('Unexpected linked manifest: ' + path)
  return JSON.parse(readFileSync(path, 'utf8'))
}

function supports(list, value) {
  return !list || (!list.includes('!' + value) && (list.includes(value) || list.every(item => item.startsWith('!'))))
}

// Resolve against npm's *locked* nesting, never the filesystem or any parent of the checkout.
function dependencyPath(packages, owner, name) {
  if (!/^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/.test(name)) throw new Error('Invalid npm package name: ' + name)
  for (;;) {
    const path = (owner ? owner + '/' : '') + 'node_modules/' + name
    if (packages[path]) return path
    if (!owner) return
    owner = owner.slice(0, Math.max(0, owner.lastIndexOf('/node_modules/')))
  }
}

function runtimePackages(root, platform, arch) {
  const { packages } = readManifest(join(root, 'package-lock.json'))
  const installed = readManifest(join(root, 'node_modules/.package-lock.json')).packages
  const app = readManifest(join(root, 'package.json'))
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    if (!isDeepStrictEqual(app[field], packages[''][field])) throw new Error('Stale package-lock.json: ' + field)
  }

  const libc = platform === 'linux' && (process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl')
  const queue = new Set([''])
  const selected = new Map()
  const scopedZod = new Set()
  for (const owner of queue) {
    const pkg = packages[owner]
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) {
      if (name.startsWith('@types/') || name === 'undici-types') continue
      const optional = pkg.optionalDependencies?.[name] || (!pkg.dependencies?.[name] && pkg.peerDependenciesMeta?.[name]?.optional)
      const path = dependencyPath(packages, owner, name)
      const entry = packages[path]
      if (!entry || entry.dev || !supports(entry.os, platform) || !supports(entry.cpu, arch) || !supports(entry.libc, libc)) {
        if (optional) continue
        throw new Error('Missing locked runtime dependency: ' + name + ' for ' + (owner || app.name))
      }
      // A missing optional peer is fine. A missing native binary for this target is not.
      if (optional && !installed[path] && !entry.os && !entry.cpu) continue
      if (name === 'zod' && owner.startsWith('node_modules/@deepseek-ai/')) scopedZod.add(path)
      if (queue.has(path)) continue
      const actual = installed[path]
      if (!actual || !entry.integrity || entry.integrity !== actual.integrity || entry.version !== actual.version) {
        throw new Error('Missing or stale npm installation; run npm ci for ' + platform + '-' + arch + ': ' + path)
      }
      const manifest = readManifest(join(root, path, 'package.json'))
      if (manifest.name !== (entry.name ?? name) || manifest.version !== entry.version) {
        throw new Error('Installed package disagrees with package-lock.json: ' + path)
      }
      selected.set(path, { name: manifest.name, destination: path })
      queue.add(path)
    }
  }

  // DSH pins a different Zod than Spark. Node searches @scope/node_modules before
  // the root in both ESM and CJS. Share only identical, dependency-free copies,
  // and never shadow a scope consumer requiring a different (e.g. root) version.
  const [first] = scopedZod
  if (scopedZod.size > 1 && [...scopedZod].every(path =>
    /^node_modules\/@deepseek-ai\/[^/]+\/node_modules\/zod$/.test(path)
    && packages[path].integrity === packages[first].integrity
    && !packages[path].dependencies && !packages[path].optionalDependencies && !packages[path].peerDependencies)) {
    for (const path of scopedZod) if (path !== first) selected.delete(path)
    selected.get(first).destination = 'node_modules/@deepseek-ai/node_modules/zod'
  }
  return selected
}

// These packages publish a separate compiled tree. "src" is live code for
// debug, node-fetch, protobufjs, koffi and others, so it is NOT a general rule.
const compiled = new Set([
  'zod', 'openai', '@anthropic-ai/sdk', '@xterm/addon-serialize', 'data-uri-to-buffer',
  'eventsource', 'eventsource-parser', 'minisearch', 'fontkit', 'sharp', 'node-pty',
])

function runtimeFile(pkg, file, target) {
  const { name } = pkg
  const deepseek = name.startsWith('@deepseek-ai/')
  if (/\.(?:key|pem|p12|pfx|tsbuildinfo|sqlite|log)$/i.test(file)) return false
  // Keep the complete selected app/receipt, including nested helpers and
  // resources. Windows CUA uses .NET runtime names even when launched by WSL.
  if (deepseek && file.startsWith('native/bin/')) {
    const runtime = name === '@deepseek-ai/dsh-cua-windows' ? target.replace(/^(win32|linux)-/, 'win-') : target
    return file.startsWith('native/bin/' + runtime + '/')
  }
  const prebuild = /^(?:frame-forwarding\/)?prebuilds\/([^/]+)\//.exec(file)
  if (prebuild && prebuild[1] !== target) return false
  if (/(^|[./_-])(?:licen[cs]es?|copyright|copying|ofl)([./_-]|$)|(^|\/)notice(\.(txt|md))?$/i.test(file)) return true
  if (/\.d\.[cm]?ts$|\.(?:[cm]?[jt]sx?|css)\.map$|\.(?:spec|test|test-d)\.[cm]?[jt]sx?$|\.pdb$/.test(file)) return false
  if (/(^|\/)(?:__tests__|tests?|__fixtures__|fixtures|benchmarks?|examples?|specs?|coverage)\//.test(file)) return false
  if (/^(?:tsconfig.*\.json|binding\.gyp|CHANGELOG.*|CONTRIBUTING.*|Makefile)$/.test(file)) return false
  if ((deepseek || compiled.has(name)) && file.startsWith('src/')) return false
  if ((name === 'ajv' || name === '@js-temporal/polyfill') && file.startsWith('lib/')) return false
  if (name === 'koffi') return file === 'package.json' || /(?:^|\/)(?:index|indirect|static)\.c?js$/.test(file)
  if (name === 'node-addon-api') return file === 'package.json' || file === 'index.js'
  if (name === 'sharp' && file.startsWith('install/')) return false
  if (name === easySearchPackage && (file.startsWith('assets/') || file === 'screenshots.json')) return false
  if (['@swc/helpers', 'protobufjs', 'undici', '@deepseek-ai/dsh-subprocess-local'].includes(name) && file.startsWith('scripts/')) return false
  if (name === 'node-pty' && /^(?:third_party|scripts)\//.test(file)) return false
  if (deepseek && file.startsWith('native/')) return false
  // DSH's plugin manager reads locale-selected docs and README files at runtime.
  if (!deepseek && /^(?:docs?\/|README(?:\.|$))/i.test(file)) return false
  if (name === '@deepseek-ai/dsh' && file.startsWith('docs/')) return false
  return true
}

function copyPackage(pkg, source, destination, target) {
  function visit(prefix) {
    const directory = join(source, prefix)
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      // Each nested package is selected independently by the lockfile traversal.
      if (entry.name === 'node_modules' || (entry.name.startsWith('.') && entry.name !== '.manifest.json')) continue
      const file = prefix + entry.name
      if (entry.isDirectory()) {
        visit(file + '/')
      } else if (runtimeFile(pkg, file, target)) {
        if (!entry.isFile()) throw new Error('Unsupported runtime file: ' + join(source, file))
        const out = join(destination, file)
        mkdirSync(dirname(out), { recursive: true })
        copyFileSync(join(source, file), out, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
      }
    }
  }
  visit('')
}

/** Copy a clean npm ci installation for the target. Manifest verification and SDK preflight follow. */
export function copyKernelRuntime({ root, stage, platform = process.platform, arch = process.arch }) {
  root = realpathSync(root)
  const packages = runtimePackages(root, platform, arch)
  mkdirSync(join(stage, 'node_modules'))
  for (const [path, pkg] of packages) {
    copyPackage(pkg, join(root, path), join(stage, pkg.destination), platform + '-' + arch)
    if (pkg.name === 'node-pty' && platform === 'darwin') {
      // npm ci --ignore-scripts skips the executable-bit fix in dsh-subprocess-local.
      chmodSync(join(stage, pkg.destination, 'prebuilds', 'darwin-' + arch, 'spawn-helper'), 0o755)
    }
  }
}
