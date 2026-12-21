import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  assertKernelLock, builtinKernelPackage, easySearchAdapter, easySearchPackage, kernelFileHashes, kernelIdentity, verifiedKernelRequire,
} from '../src/kernel-contract.ts'
import { kernelBuildKey, reusableKernel, runtimeDigest, validPatchReport } from './kernel-cache.mjs'
import { preflightKernel } from './kernel-preflight.mjs'
import { copyKernelRuntime } from './kernel-runtime.mjs'
import { readSources } from './workbench/package-unregulated.mjs'
import { readSource } from './workbench/publish.mjs'
import { escapeDshInterpolation, peelChatmlEnvelope } from '../vendor/dsh-unregulated/lib/prompt-format.js'

const root = resolve(import.meta.dirname, '..')
const output = join(root, 'dist/kernel')

const RUNTIME_MODULES = [
  'lib/audit.js', 'lib/preset-gate.js', 'lib/prompt-format.js', 'lib/prompt-slot.js',
  'lib/prompt.js', 'lib/refusal-retry.js', 'lib/seal.js', 'lib/tuning.js',
]

// Source verification is shared by standalone, cached and desktop builds.
// The vendored snapshot is validated as bytes before any of it is staged.
function vendored() {
  const { manifest, files, sourceSha256 } = readSources(root)
  const metadata = JSON.parse(files.get('package.json'))
  const prompt = files.get('prompts/unregulated.md')
  if (!prompt) throw new Error('Vendored dsh-unregulated prompt is missing')
  const promptSha256 = createHash('sha256')
    .update(escapeDshInterpolation(peelChatmlEnvelope(prompt.toString('utf8'))))
    .digest('hex')
  if (sourceSha256 !== kernelIdentity.sourceSha256 || manifest.scope !== kernelIdentity.unregulatedScope ||
      manifest.version !== kernelIdentity.unregulated || manifest.commit !== kernelIdentity.unregulatedCommit ||
      metadata.version !== manifest.version || promptSha256 !== kernelIdentity.promptSha256) {
    throw new Error('Unexpected dsh-unregulated vendored snapshot')
  }
  return { manifest, files, sourceSha256, promptSha256 }
}

function runtimeFiles(stage, name) {
  const top = join(stage, 'node_modules', name)
  const out = []
  const visit = (rel) => {
    for (const entry of readdirSync(join(top, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) visit(child)
      else if (entry.isFile()) out.push(`node_modules/${name}/${child}`)
      else throw new Error('Unexpected runtime package entry: ' + child)
    }
  }
  visit('')
  return out.sort()
}

async function stageRuntime(stage, source) {
  const dir = join(stage, 'node_modules', builtinKernelPackage)
  await mkdir(dir, { recursive: true })
  const manifest = {
    name: builtinKernelPackage,
    version: kernelIdentity.unregulated,
    description: 'Spark kernel built-in dsh-unregulated runtime: bundled prompt and refusal retry.',
    private: true,
    type: 'module',
    main: 'index.js',
    exports: { '.': './index.js', './package.json': './package.json' },
    license: 'MIT',
  }
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
  await writeFile(join(dir, 'index.js'), readSource(join(root, 'src/kernel-plugin/unregulated.js')), { flag: 'wx' })
  for (const file of RUNTIME_MODULES) {
    const bytes = source.files.get(file)
    if (!bytes) throw new Error('Missing vendored runtime module: ' + file)
    const target = join(dir, file)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, bytes, { flag: 'wx' })
  }
  const prompt = source.files.get('prompts/unregulated.md')
  await mkdir(join(dir, 'prompts'), { recursive: true })
  await writeFile(join(dir, 'prompts', 'unregulated.md'), prompt, { flag: 'wx' })
  return runtimeFiles(stage, builtinKernelPackage)
}

// A bundle plugin row is bound only when the bundle declares the package as
// its own dependency; both live in the staged kernel copy.
async function bindPlugin(stage, bundle, name, version, addition) {
  const dir = join(stage, 'node_modules', '@deepseek-ai', bundle)
  const patchPath = join(dir, 'cordis.patch.yml')
  const pkgPath = join(dir, 'package.json')
  const patch = await readFile(patchPath, 'utf8')
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8'))
  if (!pkg.dependencies || typeof pkg.dependencies !== 'object' || Array.isArray(pkg.dependencies) ||
      Object.hasOwn(pkg.dependencies, name) || patch.includes(name)) {
    throw new Error(`${bundle} cannot declare the built-in kernel plugin: ${name}`)
  }
  await writeFile(patchPath, patch + (patch.endsWith('\n') ? '\n' : '\n\n') + addition)
  pkg.dependencies[name] = version
  await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
}

// Upstream targets rc.4+. Spark owns this exact rc.2 adapter, not a profile
// exemption or a change to the original package's engines or source files.
async function stageEasySearch(stage) {
  const source = join(stage, 'node_modules', easySearchPackage)
  const dir = join(stage, 'node_modules', easySearchAdapter)
  const pkg = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
  const client = await readFile(join(source, 'client/client.js'), 'utf8')
  const patch = await readFile(join(source, 'cordis.patch.yml'), 'utf8')
  const manifest = {
    name: easySearchAdapter, version: kernelIdentity.easySearch, private: true, type: 'module', license: pkg.license,
    exports: { '.': './index.js', './client': './client.js', './package.json': './package.json' },
    dependencies: { [easySearchPackage]: kernelIdentity.easySearch },
    engines: { dsh: kernelIdentity.dsh },
    dsh: { client: pkg.dsh.client, engines: { dsh: kernelIdentity.dsh } },
  }
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
  await writeFile(join(dir, 'index.js'), `export { default } from '${easySearchPackage}'\nexport * from '${easySearchPackage}'\n`, { flag: 'wx' })
  // The browser loader expects the registered module ID to match the Host package.
  await writeFile(join(dir, 'client.js'), client.replace(`id: "${easySearchPackage}"`, `id: "${easySearchAdapter}"`), { flag: 'wx' })
  // Web bundle defaults stay editable below the user's profile. A command-line
  // --patch would lock the settings and override an explicit opt-out.
  await bindPlugin(stage, 'dsh-web-app', easySearchAdapter, kernelIdentity.easySearch,
    patch.replace(`name: '${easySearchPackage}'`, `name: '${easySearchAdapter}'`))
  return runtimeFiles(stage, easySearchPackage)
}

function runKernelPatch(stage) {
  const home = join(stage, '.kernel-patch-home')
  const tmp = join(stage, '.kernel-patch-tmp')
  const resultPath = join(stage, '.kernel-patch-result.json')
  mkdirSync(home, { recursive: true })
  mkdirSync(tmp, { recursive: true })
  const script = join(root, 'scripts/kernel-patch.mjs')
  const vendor = join(root, 'vendor/dsh-unregulated')
  const env = {
    HOME: home, USERPROFILE: home, DSH_HOME: home,
    TMPDIR: tmp, TMP: tmp, TEMP: tmp,
    DSH_SURFACE: 'web',
    DSH_BASE: join(stage, 'node_modules', '@deepseek-ai'),
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    ...(process.env.windir ? { windir: process.env.windir } : {}),
  }
  const args = [
    '--permission',
    '--allow-fs-read=' + script,
    '--allow-fs-read=' + vendor,
    '--allow-fs-read=' + stage,
    '--allow-fs-write=' + stage,
    script, stage, resultPath,
  ]
  let result
  try {
    const child = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
    if (child.error) throw child.error
    if (child.status !== 0) throw new Error('Kernel patch process failed: ' + (child.status ?? child.signal))
    result = JSON.parse(readFileSync(resultPath, 'utf8'))
  } finally {
    rmSync(home, { recursive: true, force: true })
    rmSync(tmp, { recursive: true, force: true })
    rmSync(resultPath, { force: true })
  }
  if (!result || typeof result !== 'object') throw new Error('Kernel patch result is invalid')
  if (!validPatchReport(result.report)) throw new Error('Kernel patch report incomplete or malformed')
  if (!Array.isArray(result.targets) || !result.targets.length) throw new Error('Kernel patch target list is empty')
  const targets = [...new Set(result.targets)]
  if (targets.length !== result.targets.length) throw new Error('Kernel patch target list has duplicates')
  const stageRoot = realpathSync(stage)
  for (const file of targets) {
    if (typeof file !== 'string' || !file.startsWith('node_modules/') || file.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error('Invalid kernel patch target: ' + file)
    }
    const actual = realpathSync(join(stage, file))
    const rel = relative(stageRoot, actual)
    if (rel !== file.split('/').join(sep) || !statSync(actual).isFile()) {
      throw new Error('Kernel patch target is not a staged regular file: ' + file)
    }
  }
  return { report: result.report, targets, repair: result.repair }
}

function manifestFiles(stage, targets, stagedRuntimeFiles) {
  const extra = [...new Set([
    ...targets,
    ...stagedRuntimeFiles,
    'node_modules/@deepseek-ai/dsh-base/package.json',
  ])]
  for (const file of extra) {
    if (!file.startsWith('node_modules/') || file.endsWith('.dshunregulated.bak') ||
        /(^|\/)(?:\.kernel-patch|preflight|home|tmp)(?:\/|$)/.test(file)) {
      throw new Error('Unexpected kernel manifest entry: ' + file)
    }
  }
  const files = kernelFileHashes(stage, extra)
  // The npm lock verifies the tarball. Also pin the filtered runtime, including
  // lazy engines and client assets that the native SDK handshake never loads.
  const prefix = `node_modules/${easySearchPackage}/`
  const hash = createHash('sha256')
  for (const path of Object.keys(files).filter(file => file.startsWith(prefix)).sort()) {
    hash.update(JSON.stringify([path.slice(prefix.length), files[path]]))
  }
  if (hash.digest('hex') !== kernelIdentity.easySearchSha256) throw new Error('Easy-Search runtime is incomplete or changed')
  if (Object.keys(files).some(file => !file.startsWith('node_modules/'))) {
    throw new Error('Kernel manifest contains files outside node_modules')
  }
  return files
}

/** Build an isolated product from a clean target installation. A cross-build
 * verifies syntax and the contract, but cannot replace a native runner's SDK check. */
export async function prepareKernel({ root: dependencies = root, stage, platform = process.platform, arch = process.arch }) {
  stage = realpathSync(stage)
  // Preflight outside the checkout. Node must not silently borrow modules from
  // a parent installation (e.g. a dependency present only in devDependencies).
  const search = createRequire(join(stage, 'package.json')).resolve.paths('zod')
  const parent = search.find(path => basename(path) === 'node_modules' && existsSync(path))
  if (parent) throw new Error('Kernel preflight needs an isolated temporary directory; found ' + parent)
  console.log('Spark kernel: staging locked runtime for ' + platform + '-' + arch)
  const source = vendored()
  const { packages } = JSON.parse(readSource(join(dependencies, 'package-lock.json')))
  assertKernelLock(packages)
  copyKernelRuntime({ root: dependencies, stage, platform, arch })
  const stagedRuntimeFiles = await stageRuntime(stage, source)
  await bindPlugin(stage, 'dsh-base', builtinKernelPackage, kernelIdentity.unregulated,
    `- insert:\n    - id: ${builtinKernelPackage}\n      name: ${builtinKernelPackage}\n`)
  stagedRuntimeFiles.push(...await stageEasySearch(stage))
  const patched = runKernelPatch(stage)
  const files = manifestFiles(stage, patched.targets, stagedRuntimeFiles)
  const info = { ...kernelIdentity, files }
  await writeFile(join(stage, 'kernel.json'), JSON.stringify(info, null, 2) + '\n', { flag: 'wx' })
  await writeFile(join(stage, 'patch-report.json'), JSON.stringify(patched.report, null, 2) + '\n', { flag: 'wx' })
  for (const file of Object.keys(files).filter(path => path.endsWith('.js'))) {
    const check = spawnSync(process.execPath, ['--check', join(stage, file)], { encoding: 'utf8' })
    if (check.status !== 0) throw new Error('Kernel module syntax failed: ' + file + '\n' + check.stderr)
  }
  const nativePreflight = platform === process.platform && arch === process.arch
  if (nativePreflight) {
    for (const name of ['home', 'tmp']) await mkdir(join(stage, name))
    await preflightKernel(stage)
  } else verifiedKernelRequire(stage)
  await Promise.all(['preflight.patch.json', 'preflight', 'home', 'tmp', '.kernel-patch-home', '.kernel-patch-tmp', '.kernel-patch-result.json']
    .map(name => rm(join(stage, name), { recursive: true, force: true })))
  console.log(nativePreflight
    ? `Spark kernel: ${Object.keys(files).length} files verified, ${patched.report.length} patches applied/reported, native SDK handshake passed`
    : `Spark kernel: ${Object.keys(files).length} files verified, ${patched.report.length} patches applied/reported; SDK handshake pending on target host`)
  return { nativePreflight }
}

async function publish(stage, fingerprint) {
  await mkdir(join(root, 'dist'), { recursive: true })
  const work = await mkdtemp(join(root, 'dist/.kernel-stage-'))
  const next = join(work, 'next')
  const previous = join(work, 'previous')
  let keep = false
  try {
    try { await rename(stage, next) } catch (error) {
      if (error.code !== 'EXDEV') throw error
      // The system temp directory can live on a different volume.
      await cp(stage, next, { recursive: true })
      if (!reusableKernel(next, fingerprint)) throw new Error('Kernel transfer verification failed')
    }
    if (existsSync(output)) await rename(output, previous)
    try { await rename(next, output) } catch (error) {
      if (existsSync(previous)) {
        keep = true
        await rename(previous, output)
        keep = false
      }
      throw error
    }
  } finally {
    if (!keep) await rm(work, { recursive: true, force: true })
  }
}

async function build() {
  const fingerprint = kernelBuildKey(root)
  if (reusableKernel(output, fingerprint)) {
    vendored()
    console.log('Spark kernel: unchanged build inputs, reusing native DSH ' + kernelIdentity.dsh)
    return
  }
  const stage = await mkdtemp(join(realpathSync(tmpdir()), 'spark-kernel-'))
  try {
    await prepareKernel({ stage })
    await writeFile(join(stage, 'build-key'), fingerprint + ':' + runtimeDigest(stage))
    await publish(stage, fingerprint)
    console.log('Spark kernel: published native DSH ' + kernelIdentity.dsh)
  } finally { await rm(stage, { recursive: true, force: true }) }
}

if (import.meta.main) await build()
