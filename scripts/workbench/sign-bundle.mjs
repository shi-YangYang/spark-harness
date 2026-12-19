import { createHash, sign } from 'node:crypto'
import { appendFileSync, createWriteStream, lstatSync, readdirSync } from 'node:fs'
import { link, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { assetFingerprint, bundleName } from '../release-draft.mjs'
import { releaseVersion } from '../release-version.mjs'
import { readSource } from './publish.mjs'
import { takeSigningKey } from './release-key.mjs'

const directory = 'dist/installers'

// This job consumes data only. No untrusted uploaded file is ever imported or run.
async function signBundle() {
  const signer = takeSigningKey()
  if (signer.actual !== process.env.SPARK_INSTALLER_UPDATE_PUBLIC_KEY) {
    throw new Error('签名密钥与安装包内置公钥不一致，请重新运行整个工作流')
  }
  const { manifestBytes, MAX_MANIFEST_BYTES, MAX_RELEASE_BYTES } = await import('../../src/shared/release.ts')
  const { desktopTargets, installerName } = await import('../../src/shared/desktop-release.ts')
  const { bundleManifestBytes, MAX_BUNDLE_MANIFEST_BYTES, verifyBundleManifest } =
    await import('../../src/shared/release-bundle.ts')
  const { signedInstaller } = await import('./desktop-update.mjs')
  const { signWorkbench } = await import('./workbench-payload.mjs')

  const { version } = releaseVersion(JSON.parse(readSource('package.json')))
  const notes = 'Spark Harness ' + version
  const names = desktopTargets.map(target => installerName(version, target))
  const expected = names.flatMap(name => [name, name + '.sha256']).sort()
  const inputs = readdirSync(directory).sort()
  if (inputs.length !== expected.length || inputs.some((name, i) => name !== expected[i])) {
    throw new Error('签名时必须只有两平台安装包和校验文件，不能覆盖已有更新包')
  }

  const path = 'dist/update-input/workbench.bin'
  if (lstatSync(path).size > MAX_RELEASE_BYTES) throw new Error('工作台输入过大')
  const bytes = readSource(path)
  const end = bytes.indexOf(10)
  if (end < 1 || end > MAX_MANIFEST_BYTES) throw new Error('缺失工作台清单')
  const line = bytes.subarray(0, end)
  const metadata = JSON.parse(line.toString('utf8'))
  if (metadata.version !== version || metadata.notes !== notes || metadata.signature !== undefined ||
      !line.equals(manifestBytes(metadata))) throw new Error('工作台清单与本次版本不符')
  const payload = bytes.subarray(end + 1)
  const { manifest: workbench } = signWorkbench({ metadata, payload }, signer)

  const installers = []
  try {
    for (const target of desktopTargets) {
      installers.push(await signedInstaller({ target, version, notes }, () => signer))
    }
    const [macos, windows] = installers.map(entry => entry.manifest)
    const fields = { format: 3, app: 'spark-harness', kind: 'bundle', workbench, macos, windows }
    const signature = sign(null, bundleManifestBytes(fields), signer.key).toString('base64')
    const header = bundleManifestBytes(verifyBundleManifest({ ...fields, signature }, signer.actual))
    if (header.length > MAX_BUNDLE_MANIFEST_BYTES) throw new Error('合并清单过大')
    async function *contents() {
      yield header
      yield Buffer.from('\n')
      yield payload
      for (const installer of installers) yield* installer.contents()
    }
    const digest = await writeBundle(bundleName(version), contents())
    const fingerprint = assetFingerprint(version, [macos.sha256, windows.sha256, digest])
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'assets_sha256=' + fingerprint + '\n')
    console.log('已签名并校验：' + bundleName(version) + '，制品摘要 ' + fingerprint)
  } finally {
    await Promise.all(installers.map(installer => installer.close()))
  }
}

// Stage beside the destination, and publish only after both desktop streams
// have been rechecked and the file is closed. A collision never overwrites.
async function writeBundle(name, contents) {
  const stage = await mkdtemp(join(directory, '.bundle-'))
  const staged = join(stage, name)
  const final = join(directory, name)
  try {
    const hash = createHash('sha256')
    async function *checked() {
      for await (const bytes of contents) {
        hash.update(bytes)
        yield bytes
      }
    }
    await pipeline(checked(), createWriteStream(staged, { flags: 'wx', flush: true }))
    const digest = hash.digest('hex')
    await writeFile(staged + '.sha256', digest + '  ' + name + '\n', { flag: 'wx' })
    await link(staged + '.sha256', final + '.sha256')
    try { await link(staged, final) }
    catch (error) { await rm(final + '.sha256'); throw error }
    return digest
  } finally { await rm(stage, { recursive: true, force: true }) }
}

await signBundle()
