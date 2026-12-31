import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative, sep } from 'node:path'

/** Built-in runtime package staged beside DSH inside every kernel build. */
export const builtinKernelPackage = 'spark-harness-unregulated'
export const easySearchPackage = '@shi-yangyang/dsh-easy-search'
export const scholarCitationsFile = `node_modules/${easySearchPackage}/lib/scholar_citations.js`

// The source digest pins the vendored kernel runtime, its bundled prompt and
// host patch core. The launcher rejects any manifest from another build.
export const kernelIdentity = {
  dsh: '0.4.0-rc.2', unregulated: '1.6.1', unregulatedScope: 'kernel-runtime',
  easySearch: '0.1.2',
  // Original filtered package, then the one module adapted for DSH 0.4.
  easySearchSha256: '0c0e5e9a19d0ba653ed4760219e0ef6c9025d7f640db57c0aff31a1146117e56',
  scholarCitationsSha256: '670ae63fb9a691ee91986d981ffbdb6dbacf8619a83ec6288e3591c93012b9d2',
  unregulatedCommit: '7bf4f1ad05632698c4b2ad830342d72e6384c574',
  sourceSha256: 'ce249dc889b4ce32c8260c12baf46542836a10e39bccc7474ae2fa38f1357661',
  promptSha256: 'ea97d8d2bf1fbfe9b019267157b3f7d07567523b02a069945789fdac3042ddb9',
  patches: 82,
} as const

type LockedPackages = Record<string, { version?: string; dependencies?: Record<string, string> }>

export function assertKernelLock(packages: LockedPackages) {
  const root = packages?.['']?.dependencies
  if (root?.['@deepseek-ai/dsh'] !== kernelIdentity.dsh) throw new Error('依赖锁缺少指定版本的 DSH')
  if (root[easySearchPackage] !== kernelIdentity.easySearch ||
      packages['node_modules/' + easySearchPackage]?.version !== kernelIdentity.easySearch) {
    throw new Error('依赖锁缺少指定版本的 Easy-Search')
  }
  for (const [name, version] of Object.entries(root)) {
    if (/^@deepseek-ai\/dsh(?:-|$)/.test(name) &&
        (version !== kernelIdentity.dsh || packages['node_modules/' + name]?.version !== version)) {
      throw new Error('DSH 依赖版本不匹配：' + name)
    }
  }
  for (const [path, entry] of Object.entries(packages)) {
    if (/(?:^|\/)node_modules\/@deepseek-ai\/dsh(?:-[^/]+)?$/.test(path) && entry.version !== kernelIdentity.dsh) {
      throw new Error('DSH 依赖锁版本不匹配：' + path)
    }
  }
}

/** Entrypoints used by the personal Web/SDK launch and the native profiles they load. */
export const kernelEntries = [
  '@deepseek-ai/dsh/lib/bin.js', '@deepseek-ai/dsh-sdk-client', '@deepseek-ai/dsh-sdk-protocol',
  '@deepseek-ai/dsh-agent-preset', '@deepseek-ai/dsh-agent-preset-registry',
  '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-user-approval', '@deepseek-ai/dsh-permission-presets',
  '@deepseek-ai/dsh-working-directory', '@deepseek-ai/dsh-workspace', '@deepseek-ai/dsh-sandbox',
  '@deepseek-ai/dsh-sandbox-policy', '@deepseek-ai/dsh-sandbox-local', '@deepseek-ai/dsh-fs-sandbox',
  '@deepseek-ai/dsh-llm-pi-ai', '@deepseek-ai/dsh-llm-pi-ai/provider',
  '@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-app-boot',
  '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-web-app/startup', '@deepseek-ai/dsh-web-app/cordis.patch.yml',
  '@deepseek-ai/dsh-web', '@deepseek-ai/dsh-web-fetch-http', '@deepseek-ai/dsh-settings',
  '@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-commands',
  easySearchPackage, ...['client', 'icon', 'locale/en.json', 'locale/zh.json'].map(id => easySearchPackage + '/' + id),
  ...['standard', 'chat', 'ptc', 'minimal', 'cordis'].map(id => '@deepseek-ai/dsh-web-app/presets/' + id + '.patch.yml'),
  '@deepseek-ai/dsh-headless/cordis.patch.yml', '@deepseek-ai/dsh-sdk-preset/cordis.patch.yml',
  '@deepseek-ai/dsh-sdk-minimal/cordis.patch.yml', '@deepseek-ai/dsh-sdk-app',
  '@deepseek-ai/dsh-base/cordis.patch.yml', builtinKernelPackage,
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

/** Shared by manifest creation, cached builds and runtime validation.
 * Extra files (patch targets, runtime modules, prompts, modified manifests)
 * are accepted only when they resolve to regular files under node_modules. */
export function kernelFileHashes(root: string, extraFiles: readonly string[] = []) {
  const resolve = scopedKernelRequire(root).resolve
  const required = kernelEntries.map(entry => resolve(entry))
  for (const name of packages) {
    const file = inside(root, join(root, 'node_modules', name, 'package.json'))
    const pkg = JSON.parse(readFileSync(file, 'utf8'))
    const builtin = name === builtinKernelPackage
    const search = name === easySearchPackage
    const version = builtin ? kernelIdentity.unregulated : search ? kernelIdentity.easySearch : kernelIdentity.dsh
    if (pkg.name !== name || pkg.version !== version) {
      throw new Error((builtin ? '内核内置运行时版本不匹配：' : '内核依赖版本不匹配：') + name)
    }
    required.push(file)
  }
  const base = realpathSync(root)
  const extras = extraFiles.map(file => {
    if (typeof file !== 'string' || !file) throw new Error('内核附加文件路径无效')
    return inside(root, isAbsolute(file) ? file : join(root, file))
  })
  const hashes = new Map<string, string>()
  for (const file of [...required, ...extras]) {
    const actual = inside(root, file)
    if (!statSync(actual).isFile()) throw new Error('内核文件不是常规文件：' + file)
    const path = relative(base, actual).split(sep).join('/')
    if (!path.startsWith('node_modules/')) throw new Error('内核文件不在 node_modules 内：' + path)
    hashes.set(path, digest(actual))
  }
  return Object.fromEntries(hashes)
}

/** The launcher must not fingerprint a stale patched product as the current native kernel. */
export function readKernelManifest(root: string) {
  const info = JSON.parse(readFileSync(join(root, 'kernel.json'), 'utf8'))
  if (Object.entries(kernelIdentity).some(([key, value]) => info[key] !== value)) {
    throw new Error('内核版本或来源不匹配')
  }
  const files = info.files as Record<string, string>
  if (!files || !Object.keys(files).length ||
      Object.entries(files).some(([path, hash]) => !path.startsWith('node_modules/') || !/^[a-f0-9]{64}$/.test(hash))) {
    throw new Error('内核文件清单不完整')
  }
  return { ...kernelIdentity, files }
}

export function verifiedKernelRequire(root: string) {
  const path = join(root, 'kernel.json')
  if (!existsSync(path)) throw new Error('Spark 内核尚未构建，请先运行 npm run build')
  try {
    const info = readKernelManifest(root)
    if (info.files[scholarCitationsFile] !== kernelIdentity.scholarCitationsSha256) {
      throw new Error('Easy-Search 引用模块缺失或未适配')
    }
    const required = kernelFileHashes(root)
    for (const [file, hash] of Object.entries(required)) {
      if (info.files[file] !== hash) throw new Error('内核必需入口缺失或已改变：' + file)
    }
    for (const [file, hash] of Object.entries(info.files)) {
      if (!Object.hasOwn(required, file) && digest(inside(root, join(root, file))) !== hash) throw new Error('内核文件已改变：' + file)
    }
    return scopedKernelRequire(root)
  } catch (cause) {
    throw new Error('Spark 内核不完整或已改变，请重新运行 npm run build', { cause })
  }
}

export function kernelIntact(root: string) {
  try { verifiedKernelRequire(root); return true } catch { return false }
}
