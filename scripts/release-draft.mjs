import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { androidRelease } from './release-version.mjs'
import { sha256 } from './workbench/installer-files.mjs'

const targets = ['darwin-arm64', 'win32-x64']
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim()

// Kept dependency-free so the only job with write access never installs packages.
// tests/draft-release.test.ts checks this naming/version contract against the app.
export const bundleName = version => 'Spark-Harness-' + version + '.spark'

export function apkName(version) {
  return 'Spark-Harness-' + version + '-android.apk'
}

// A digest sent directly through the signing job's output, not through the
// uploaded artifact. The list order is fixed: Mac, Windows, combined update.
export function assetFingerprint(version, hashes) {
  return createHash('sha256').update(JSON.stringify({ version, hashes })).digest('hex')
}

export function releasePlan(project, env, execute = run) {
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main') {
    throw new Error('仅允许在 GitHub Actions 手动选择 main 创建草稿')
  }
  const sha = env.GITHUB_SHA
  if (!/^[a-f0-9]{40}$/.test(sha ?? '') || execute('git', ['rev-parse', 'HEAD']) !== sha) {
    throw new Error('检出的提交与本次手动触发 SHA 不符')
  }
  const repository = env.GITHUB_REPOSITORY
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw new Error('无效的 GitHub 仓库')
  const { version, androidVersionCode } = androidRelease(project, env)
  const installers = targets.map(target => `Spark-Harness-${version}-${target}.${target === 'darwin-arm64' ? 'dmg' : 'exe'}`)
  return { repository, sha, version, androidVersionCode, tag: 'v' + version, installers, bundle: bundleName(version), apk: apkName(version) }
}

export function assertUnusedRelease(plan, execute = run) {
  const base = 'repos/' + plan.repository
  // Keep release notes and asset metadata out of execFileSync's buffer.
  // gh emits one count per page. Only an explicit zero on every page is safe.
  function hasMatch(path, field, value, ...flags) {
    const filter = `if type == "array" and all(.[]; (.${field} | type) == "string") `
      + `then map(select(.${field} == ${JSON.stringify(value)})) | length else error("invalid GitHub response") end`
    const counts = execute('gh', ['api', ...flags, path, '--jq', filter]).trim().split(/\r?\n/)
    if (counts.some(count => !/^(0|[1-9]\d*)$/.test(count))) throw new Error('无法核对 GitHub 版本占用情况')
    return counts.some(count => count !== '0')
  }
  if (hasMatch(base + '/releases?per_page=100', 'tag_name', plan.tag, '--paginate')
      || hasMatch(base + '/git/matching-refs/tags/' + plan.tag, 'ref', 'refs/tags/' + plan.tag)) {
    throw new Error('版本已存在（含草稿或标签），请选择其他发行版本：' + plan.tag)
  }
}

function assetFiles(directory, names) {
  const expected = names.toSorted()
  const entries = lstatSync(directory).isDirectory() ? readdirSync(directory).sort() : []
  if (entries.length !== expected.length || entries.some((file, i) => file !== expected[i])) {
    throw new Error('发行目录必须只包含所需制品')
  }
  for (const name of expected) {
    const stat = lstatSync(join(directory, name))
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size) throw new Error('发行文件必须是非空普通文件：' + name)
  }
  return expected.map(file => resolve(directory, file))
}

export async function verifyInstaller(plan, directory, target, env = process.env) {
  if (!targets.includes(target)) throw new Error('未知的安装包目标')
  const name = plan.installers[targets.indexOf(target)]
  const [file] = assetFiles(directory, [name])
  const digest = await sha256(file)
  if (digest !== env.SPARK_INSTALLER_SHA256) throw new Error('安装包 SHA-256 校验失败：' + name)
  // Pass only the final platform artifact digest to the update signer.
  const key = target === 'darwin-arm64' ? 'macos_sha256' : 'windows_sha256'
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `installer=${name}\n${key}=${digest}\n`)
  return file
}

export async function verifyAssets(plan, directory, fingerprint, apkDigest) {
  if (!/^[a-f0-9]{64}$/.test(fingerprint ?? '')) throw new Error('缺少签名作业的制品摘要')
  if (!/^[a-f0-9]{64}$/.test(apkDigest ?? '')) throw new Error('缺少 Android 签名作业的 APK 摘要')
  const desktop = [...plan.installers, plan.bundle]
  const files = assetFiles(directory, [...desktop, plan.apk])
  const hashes = []
  for (const name of desktop) hashes.push(await sha256(join(directory, name)))
  if (assetFingerprint(plan.version, hashes) !== fingerprint) throw new Error('制品与签名作业的摘要不一致')
  if (await sha256(join(directory, plan.apk)) !== apkDigest) throw new Error('APK 与 Android 签名作业的摘要不一致')
  return files
}

export async function createDraft(plan, directory, execute = run,
  fingerprint = process.env.SPARK_RELEASE_ASSETS_SHA256, apkDigest = process.env.SPARK_ANDROID_APK_SHA256) {
  const assets = await verifyAssets(plan, directory, fingerprint, apkDigest)
  assertUnusedRelease(plan, execute)
  const url = execute('gh', [
    'release', 'create', plan.tag, ...assets, '--repo', plan.repository,
    '--draft', '--target', plan.sha, '--title', `Spark Harness ${plan.tag}`,
    '--notes', `Complete Spark Harness desktop build and Android app from ${plan.sha}.\n\nmacOS arm64 DMG, Windows x64 EXE, signed Android APK and one signed .spark update.\nmacOS is ad-hoc signed, not notarized. The Windows app and installer are self-signed by Spark Harness; Windows may still warn about an unknown publisher.\nUpload the .spark file once in the relay console to publish all three desktop updates and both desktop installers. Upload the APK separately for Android.`,
  ])
  const release = JSON.parse(execute('gh', [
    'release', 'view', plan.tag, '--repo', plan.repository, '--json', 'isDraft,targetCommitish,tagName,assets',
  ]))
  const expected = assets.map(file => basename(file))
  if (!release.isDraft || release.targetCommitish !== plan.sha || release.tagName !== plan.tag
      || release.assets.length !== expected.length || release.assets.map(asset => asset.name).sort().some((name, i) => name !== expected[i])
      || release.assets.some(asset => asset.size !== lstatSync(join(directory, asset.name)).size)) {
    throw new Error('GitHub 草稿回读与预期不符；请检查草稿，不会自动发布或覆盖')
  }
  return url
}

if (import.meta.main) {
  const mode = process.argv[2]
  if (!['prepare', 'verify', 'create'].includes(mode)) throw new Error('用法：release-draft.mjs prepare | verify <target> | create')
  const plan = releasePlan(JSON.parse(readFileSync('package.json', 'utf8')), process.env)
  if (mode === 'prepare') {
    assertUnusedRelease(plan)
    console.log(`准备 ${plan.tag}，Android versionCode ${plan.androidVersionCode}，提交 ${plan.sha}，仅创建发行草稿。`)
  } else if (mode === 'verify') {
    console.log(await verifyInstaller(plan, 'dist/installers', process.argv[3]))
  } else console.log(await createDraft(plan, 'dist/installers'))
}
