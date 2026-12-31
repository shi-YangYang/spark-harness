import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertKernelLock, readKernelManifest } from '../../src/kernel-contract.ts'
import { isDnsHostname } from '../../src/shared/environment.ts'
import { parseReleasePublicKey } from '../../src/shared/release.ts'
import { buildAdmin } from '../build-admin.mjs'
import { prepareKernel } from '../build-kernel.mjs'
import { buildExtension } from './build-extension.mjs'
import { runtimeIntegrity } from './desktop/integrity.cjs'
import { installNode } from './distribution-inputs.mjs'
import { installerSettings } from './installer-files.mjs'
import { readSource, stageSdkPolicy } from './publish.mjs'
import { stageWechat } from './wechat.mjs'

const desktopModules = [
  'access', 'desktop', 'geometry', 'integrity', 'main', 'menu', 'packaged', 'preload', 'renderer', 'upgrade', 'workbench',
]

export async function stageShell(dir, { name, version, license }, runtime, { platform = process.platform } = {}) {
  const integrity = runtimeIntegrity(runtime, platform)
  readKernelManifest(runtime)
  assertKernelLock(JSON.parse(readSource(join(runtime, 'package-lock.json'))).packages)
  await mkdir(dir)
  await writeFile(join(dir, 'integrity.json'), JSON.stringify(integrity))
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name, version, license, main: 'main.cjs' }))
  for (const name of desktopModules) {
    const file = name + '.cjs'
    await writeFile(join(dir, file), readSource('scripts/workbench/desktop/' + file))
  }
}

// Only the native release job supplies a fresh, script-free npm ci checkout.
// prepareKernel still selects and verifies the locked production tree in isolation.
export function releaseDependencyRoot({ platform, arch }, env = process.env) {
  const { GITHUB_WORKSPACE: workspace } = env
  if (env.SPARK_RELEASE_NPM_CI !== 'true' || env.GITHUB_ACTIONS !== 'true' || env.GITHUB_JOB !== 'package' ||
      !workspace || !isAbsolute(workspace) || platform !== process.platform || arch !== process.arch) return
  const checkout = resolve(import.meta.dirname, '../..')
  if (!relative(checkout, realpathSync(workspace)) && !relative(checkout, realpathSync('.'))) return checkout
}

async function dependencies(work, project, lock, target) {
  const checkout = releaseDependencyRoot(target)
  if (checkout) {
    console.log('Spark kernel: reusing the release job’s clean npm ci')
    return checkout
  }
  const { platform, arch } = target
  const root = join(work, 'dependencies')
  await mkdir(root)
  await writeFile(join(root, 'package.json'), JSON.stringify(project))
  await writeFile(join(root, 'package-lock.json'), lock)
  // npm ci runs outside the checkout, with neither personal npm configuration
  // nor lifecycle scripts. Use npm's JS entry on both hosts, not a cmd shell.
  const { npm_execpath, npm_config_cache, npm_config_offline, PATH, SystemRoot } = process.env
  if (!npm_execpath) throw new Error('请通过 npm run dist、dist:mac 或 dist:win 构建')
  execFileSync(process.execPath, [
    npm_execpath, 'ci', '--omit=dev', '--include=optional', '--ignore-scripts', '--no-fund', '--no-audit',
    '--os=' + platform, '--cpu=' + arch,
    '--userconfig=' + join(work, 'user.npmrc'), '--globalconfig=' + join(work, 'global.npmrc'),
  ], {
    cwd: root, stdio: 'inherit',
    env: {
      HOME: work, USERPROFILE: work, TMP: work, TEMP: work, TMPDIR: work, PATH, SystemRoot,
      npm_config_cache, npm_config_offline,
    },
  })
  return root
}

export function installerConfig(env, execute) {
  return installerSettings('SPARK_INSTALLER_UPDATE_PUBLIC_KEY', env, execute)
}

export function installerManifest(project, env = process.env, windowsPin) {
  const value = env.SPARK_INSTALLER_RELAY_URL
  const url = URL.parse(value ?? '')
  // URL.parse normalizes shorthand and octal IPv4. Never ship a different IP.
  const host = /^https:\/\/(\[[a-f\d:.]+\]|[^\\/:?#@\s]+)(?::\d+)?\/?$/i.exec(value)?.[1]
  if (!url || !host || url.port === '0' ||
      (isIPv4(url.hostname) && host !== url.hostname) ||
      (!host.startsWith('[') && !isDnsHostname(url.hostname.replace(/\.$/, '')))) {
    throw new Error('SPARK_INSTALLER_RELAY_URL 必须是完整的 HTTPS 地址，不能含凭据、路径、查询参数或片段')
  }
  const sparkRelayUrl = url.origin
  const sparkUpdatePublicKey = env.SPARK_INSTALLER_UPDATE_PUBLIC_KEY
  try { parseReleasePublicKey(sparkUpdatePublicKey) }
  catch { throw new Error('SPARK_INSTALLER_UPDATE_PUBLIC_KEY 必须是发行用 Ed25519 公钥') }
  const { name, version, type, license, exports, dsh, dependencies } = project
  return {
    name, version, type, license, exports, dsh, dependencies, sparkRuntime: 'desktop-v1', sparkRelayUrl, sparkUpdatePublicKey,
    ...(windowsPin && { sparkWindowsCertSha256: windowsPin }),
  }
}

// Do not run prepareWorkbench: it publishes over a potentially live dist/.
async function stageWorkbench(work, project, target, manifest) {
  // Change only the staged app's own metadata, never the checkout or dependency versions.
  const staged = JSON.parse(readSource('package-lock.json'))
  staged.version = staged.packages[''].version = project.version
  const lock = JSON.stringify(staged, null, 2) + '\n'
  const root = await dependencies(work, project, lock, target)
  const runtime = join(work, 'runtime')
  await mkdir(runtime)
  const { nativePreflight } = await prepareKernel({ root, stage: runtime, ...target })
  if (!nativePreflight && target.platform === process.platform && target.arch === process.arch) {
    throw new Error('本机打包缺少 SDK 握手')
  }
  await rm(join(runtime, 'patch-report.json'))
  if ((await readdir(runtime)).sort().join() !== 'kernel.json,node_modules') throw new Error('内核包含额外构建文件')
  await writeFile(join(runtime, 'package.json'), JSON.stringify(manifest))
  await writeFile(join(runtime, 'package-lock.json'), lock)
  await writeFile(join(runtime, 'LICENSE'), readSource('LICENSE'))
  await writeFile(join(runtime, 'LICENSE.dsh-unregulated'), readSource('vendor/dsh-unregulated/LICENSE'))
  await installNode(work, runtime, target)

  console.log('Spark workbench: compiling the desktop runtime and SDK')
  const dist = join(runtime, 'dist')
  const tsc = fileURLToPath(import.meta.resolve('typescript/bin/tsc'))
  execFileSync(process.execPath, [
    tsc, '-p', 'tsconfig.build.json', '--outDir', dist, '--declaration', 'false',
  ], { stdio: 'inherit' })
  for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isDirectory() && !(entry.isFile() && entry.name.endsWith('.js'))) {
      throw new Error('桌面编译包含非运行文件：' + entry.name)
    }
  }
  stageSdkPolicy(dist)
  await buildExtension(dist)
  await buildAdmin(dist)
  return runtime
}

export async function assembleRuntime(work, buildWechat, buildWorkbench) {
  // Start Cargo before the synchronous kernel work. Never clean up a live build
  // on the other branch's failure or expose its files to the kernel checks.
  const [wechat, workbench] = await Promise.allSettled([buildWechat(work), buildWorkbench()])
  if (wechat.status === 'rejected') throw wechat.reason
  if (workbench.status === 'rejected') throw workbench.reason
  await rename(join(work, 'wechat'), join(workbench.value, 'dist', 'wechat'))
  return workbench.value
}

export async function stageRuntime(work, project, target, windowsPin) {
  const manifest = installerManifest(project, installerConfig(), windowsPin)
  return assembleRuntime(work, dir => stageWechat(dir, target), () => stageWorkbench(work, project, target, manifest))
}
