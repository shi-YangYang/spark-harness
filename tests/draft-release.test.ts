import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, linkSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parse } from 'yaml'
import { kernelIdentity } from '../src/kernel-contract.ts'
import { androidVersionCode } from '../src/shared/android-version.ts'
import { desktopVersion, installerName } from '../src/shared/desktop-release.ts'

const { releasePlan, assertUnusedRelease, verifyInstaller, verifyAssets, createDraft, assetFingerprint } = await import(
  new URL('../scripts/release-draft.mjs', import.meta.url).href
)
const { androidRelease, releaseVersion, releaseArguments } = await import(new URL('../scripts/release-version.mjs', import.meta.url).href)
const sha = 'a'.repeat(40)
const environment = {
  GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: sha, GITHUB_REPOSITORY: 'example/spark-harness',
  SPARK_RELEASE_VERSION: '0.1.3', SPARK_ANDROID_VERSION_CODE: '4',
}
const project = { version: '0.1.1' }
const plan = releasePlan(project, environment, () => sha)

const desktop: string[] = [...plan.installers, plan.bundle]
const names: string[] = [...desktop, plan.apk]
const digest = (name: string) => createHash('sha256').update('test installer ' + name).digest('hex')
const fingerprint = assetFingerprint(plan.version, desktop.map(digest))
const apkDigest = digest(plan.apk)
const verify = (directory: string) => verifyAssets(plan, directory, fingerprint, apkDigest)

function artifacts(t: TestContext, files: string[] = names) {
  const directory = mkdtempSync(join(tmpdir(), 'spark-draft-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  for (const name of files) writeFileSync(join(directory, name), 'test installer ' + name)
  return directory
}

test('draft workflow is manual main only and grants write access only after protected signing', () => {
  const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8'))
  const { inputs } = workflow.on.workflow_dispatch
  assert.deepEqual(workflow.on, { workflow_dispatch: { inputs } })
  assert.deepEqual(Object.keys(inputs), ['version', 'android_version_code'])
  assert.equal(inputs.version.required, true)
  assert.equal(inputs.version.type, 'string')
  assert.equal(inputs.version.default, undefined)
  assert.equal(inputs.android_version_code.required, true)
  assert.equal(inputs.android_version_code.default, undefined)
  assert.equal(inputs.android_version_code.type, 'string')
  assert.deepEqual(workflow.env, {
    SPARK_RELEASE_VERSION: '${{ inputs.version }}', SPARK_ANDROID_VERSION_CODE: '${{ inputs.android_version_code }}',
  })
  assert.deepEqual(workflow.permissions, { contents: 'read' })
  assert.deepEqual(workflow.concurrency, { group: 'spark-harness-draft-release', 'cancel-in-progress': false })
  const { prepare, package: build, workbench, sign, android, android_sign: signAndroid, draft } = workflow.jobs
  const windows = workflow.jobs.windows_sign
  const gate = "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'"
  assert.equal(prepare.if, gate)
  assert.equal(draft.if, gate)
  assert.equal(build.needs, 'prepare')
  assert.equal(workbench.needs, 'prepare')
  assert.deepEqual(sign.needs, ['prepare', 'package', 'windows_sign', 'workbench'])
  assert.equal(windows.needs, 'package')
  assert.equal(windows.if, gate)
  assert.equal(windows.environment, 'spark-release')
  assert.equal(windows.permissions, undefined)
  assert.equal(windows['runs-on'], 'windows-2025')
  assert.equal(build.environment, undefined)
  assert.equal(sign.if, gate)
  assert.equal(android.if, gate)
  assert.equal(android.needs, 'prepare')
  assert.equal(android.environment, undefined)
  assert.equal(android.permissions, undefined)
  assert.equal(signAndroid.needs, 'android')
  assert.equal(signAndroid.environment, 'spark-release')
  assert.equal(signAndroid.permissions, undefined)
  assert.equal(signAndroid.if, gate)
  assert.deepEqual(draft.needs, ['sign', 'android_sign'])
  assert.equal(prepare.environment, 'spark-release')
  assert.equal(sign.environment, 'spark-release')
  assert.equal(workbench.permissions, undefined)
  assert.equal(sign.permissions, undefined)
  assert.equal(prepare.permissions, undefined)
  assert.equal(build.permissions, undefined)
  assert.deepEqual(draft.permissions, { contents: 'write' })
  assert.equal(workflow.name, 'Draft Release')
  assert.equal(build.strategy['fail-fast'], false)
  assert.equal(build.strategy['max-parallel'], undefined)
  assert.deepEqual(build.strategy.matrix.include, [
    { runner: 'macos-15', platform: 'darwin', target: 'darwin-arm64' },
    { runner: 'windows-2025', platform: 'win32', target: 'win32-x64' },
  ])
  for (const job of [prepare, build, windows, workbench, sign, android, signAndroid, draft]) {
    for (const step of job.steps) assert.doesNotMatch(step.run ?? '', /inputs\./)
    const checkout = job.steps.find((step: { uses?: string }) => step.uses?.startsWith('actions/checkout@'))
    assert.equal(checkout.with.ref, '${{ github.sha }}')
    assert.equal(checkout.with['persist-credentials'], false)
  }
  const installer = build.steps.find((step: { run?: string }) => step.run === 'npm run dist -- ${{ matrix.platform }}')
  assert.equal(installer.id, 'installer')
  const installs = build.steps.filter((step: { run?: string }) => step.run?.includes('npm ci'))
  assert.equal(installs.length, 1)
  assert.equal(installs[0].run, 'npm ci --ignore-scripts --include=dev --include=optional --prefer-offline --no-audit --no-fund')
  assert.equal(build.steps.indexOf(installs[0]) + 1, build.steps.indexOf(installer))
  const check = build.steps.at(-2)
  assert.equal(check.if, "matrix.platform == 'darwin'")
  assert.equal(build.steps.at(-1).if, check.if)
  assert.equal(check.id, 'verify')
  assert.equal(check.run, 'node scripts/release-draft.mjs verify ${{ matrix.target }}')
  assert.equal(check.env.SPARK_INSTALLER_SHA256, '${{ steps.installer.outputs.installer_sha256 }}')
  assert.deepEqual(build.outputs, {
    macos_sha256: '${{ steps.verify.outputs.macos_sha256 }}',
    windows_input_sha256: '${{ steps.installer.outputs.windows_input_sha256 }}',
  })
  assert.equal(build.steps.at(-1).with.path, 'dist/installers/${{ steps.verify.outputs.installer }}')
  const publicKey = '${{ needs.prepare.outputs.public_key }}'
  assert.deepEqual(installer?.env, {
    SPARK_RELEASE_NPM_CI: 'true', CARGO_BUILD_BUILD_DIR: '${{ runner.temp }}/spark-wx-build',
    SPARK_INSTALLER_RELAY_URL: '${{ vars.SPARK_INSTALLER_RELAY_URL }}', SPARK_INSTALLER_UPDATE_PUBLIC_KEY: publicKey,
    SPARK_WINDOWS_CERT_SHA256: '${{ needs.prepare.outputs.windows_cert_sha256 }}',
  })
  const secret = '${{ secrets.SPARK_UPDATE_PRIVATE_KEY }}'
  assert.deepEqual(prepare.steps.at(-1).env, {
    SPARK_UPDATE_PRIVATE_KEY: secret, SPARK_INSTALLER_UPDATE_PUBLIC_KEY: '${{ vars.SPARK_INSTALLER_UPDATE_PUBLIC_KEY }}',
    SPARK_WINDOWS_CERT_SHA256: '${{ vars.SPARK_WINDOWS_CERT_SHA256 }}',
  })
  assert.equal(prepare.steps.at(-1).run, 'node scripts/workbench/release-key.mjs')
  assert.equal(prepare.outputs.public_key, '${{ steps.key.outputs.public_key }}')
  assert.equal(prepare.outputs.windows_cert_sha256, '${{ steps.key.outputs.windows_cert_sha256 }}')
  assert.doesNotMatch(JSON.stringify(build), /secrets\.|makensis|install nsis/)
  assert.doesNotMatch(JSON.stringify(windows), /npm |SPARK_UPDATE_|SPARK_ANDROID_|actions\/cache/)
  const transfer = build.steps.at(-3)
  assert.equal(transfer.if, "matrix.platform == 'win32'")
  assert.equal(transfer.with['include-hidden-files'], true)
  assert.equal(transfer.with['retention-days'], 1)
  assert.deepEqual(windows.steps.at(-4).with, { name: 'spark-windows-input', path: 'dist/windows-input' })
  assert.equal(transfer.with.name, windows.steps.at(-4).with.name)
  assert.equal(transfer.with.path, windows.steps.at(-4).with.path)
  const signed = windows.steps.at(-3)
  assert.equal(signed.id, 'installer')
  assert.equal(signed.run, 'node scripts/workbench/sign-windows.mjs')
  assert.deepEqual(signed.env, {
    SPARK_WINDOWS_INPUT_SHA256: '${{ needs.package.outputs.windows_input_sha256 }}',
    SPARK_WINDOWS_CERT_SHA256: '${{ vars.SPARK_WINDOWS_CERT_SHA256 }}',
    SPARK_WINDOWS_CERTIFICATE_BASE64: '${{ secrets.SPARK_WINDOWS_CERTIFICATE_BASE64 }}',
    SPARK_WINDOWS_CERTIFICATE_PASSWORD: '${{ secrets.SPARK_WINDOWS_CERTIFICATE_PASSWORD }}',
  })
  assert.equal(windows.steps.at(-2).run, 'node scripts/release-draft.mjs verify win32-x64')
  assert.equal(windows.steps.at(-2).env.SPARK_INSTALLER_SHA256, '${{ steps.installer.outputs.installer_sha256 }}')
  assert.equal(windows.outputs.windows_sha256, '${{ steps.verify.outputs.windows_sha256 }}')
  assert.equal(windows.steps.at(-1).with.name, 'spark-installer-win32-x64')
  assert.equal(windows.steps.at(-1).with.path, 'dist/installers/${{ steps.verify.outputs.installer }}')
  assert.deepEqual(sign.steps.at(-2).env, {
    SPARK_UPDATE_PRIVATE_KEY: secret, SPARK_INSTALLER_UPDATE_PUBLIC_KEY: publicKey,
    SPARK_MACOS_SHA256: '${{ needs.package.outputs.macos_sha256 }}',
    SPARK_WINDOWS_SHA256: '${{ needs.windows_sign.outputs.windows_sha256 }}',
  })
  assert.equal(sign.steps.at(-2).run, 'node scripts/workbench/sign-bundle.mjs')
  assert.equal(sign.outputs.assets_sha256, '${{ steps.bundle.outputs.assets_sha256 }}')
  assert.equal(sign.steps.at(-1).with.path, 'dist/installers/Spark-Harness-${{ env.SPARK_RELEASE_VERSION }}.spark')
  assert.equal(JSON.stringify(workflow).split('secrets.').length - 1, 5)
  assert.doesNotMatch(JSON.stringify(workflow), /(?:secrets\.SPARK_ANDROID_SIGNING_BUNDLE|vars\.SPARK_ANDROID_CERT_SHA256)\b/)
  assert.doesNotMatch(JSON.stringify(android), /secrets\.|SPARK_ANDROID_|SPARK_UPDATE_|spark-installer-/)
  assert.doesNotMatch(JSON.stringify(signAndroid), /gradle|npm |SPARK_UPDATE_|spark-installer-/)
  const unsigned = android.steps.find((step: { id?: string }) => step.id === 'build')
  assert.equal(unsigned.env.SPARK_INSTALLER_RELAY_URL, '${{ vars.SPARK_INSTALLER_RELAY_URL }}')
  assert.equal(unsigned.env.GRADLE_USER_HOME, '${{ runner.temp }}/release-gradle')
  assert.match(unsigned.run, /gradlew -p android --no-daemon :app:assembleRelease/)
  assert.match(unsigned.run, /sha256sum "\$apk"/)
  assert.equal(android.outputs.unsigned_sha256, '${{ steps.build.outputs.unsigned_sha256 }}')
  assert.equal(android.steps.at(-1).with.path, 'android/app/build/outputs/apk/release/app-release-unsigned.apk')
  assert.equal(android.steps.at(-1).with.name, 'spark-android-unsigned')
  assert.deepEqual(signAndroid.steps.at(-3).with, { name: 'spark-android-unsigned', path: 'dist/android-input' })
  assert.deepEqual(signAndroid.steps.at(-2).env, {
    SPARK_ANDROID_SIGNING_BUNDLE: '${{ secrets.SPARK_ANDROID_SIGNING_BUNDLE_V2 }}',
    SPARK_ANDROID_CERT_SHA256: '${{ vars.SPARK_ANDROID_CERT_SHA256_V2 }}',
    SPARK_ANDROID_UNSIGNED_SHA256: '${{ needs.android.outputs.unsigned_sha256 }}',
  })
  assert.equal(signAndroid.steps.at(-2).run, 'node scripts/workbench/sign-android.mjs')
  assert.equal(signAndroid.outputs.apk_sha256, '${{ steps.sign.outputs.apk_sha256 }}')
  assert.equal(signAndroid.steps.at(-1).with.name, 'spark-android-signed')
  assert.equal(signAndroid.steps.at(-1).with.path, 'dist/installers/Spark-Harness-${{ env.SPARK_RELEASE_VERSION }}-android.apk')
  assert.doesNotMatch(JSON.stringify(sign), /android/i)
  assert.deepEqual(draft.steps.at(-2).with, { name: 'spark-android-signed', path: 'dist/installers' })
  assert.equal(draft.steps.at(-1).env.SPARK_ANDROID_APK_SHA256, '${{ needs.android_sign.outputs.apk_sha256 }}')
  assert.doesNotMatch(JSON.stringify(workflow), /self-hosted/)
  assert.ok(workbench.steps.some((step: { run?: string }) => step.run === 'node scripts/workbench/workbench-payload.mjs'))
  assert.equal(draft.steps.at(-1).env.SPARK_RELEASE_ASSETS_SHA256, '${{ needs.sign.outputs.assets_sha256 }}')
  assert.doesNotMatch(JSON.stringify(workflow), /\.sha256/)
  assert.ok(!draft.steps.some((step: { run?: string }) => step.run?.includes('npm ')))
  assert.equal(draft.steps.at(-1).run, 'node scripts/release-draft.mjs create')
})

test('Windows checkout preserves the pinned snapshot and the kernel entry; a changed license still fails', async t => {
  const { readSources, source } = await import(new URL('../scripts/workbench/package-unregulated.mjs', import.meta.url).href)
  const root = realpathSync(artifacts(t, []))
  const entry = 'src/kernel-plugin/unregulated.js'
  const { PATH, SystemRoot } = process.env
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=true', '-c', 'core.safecrlf=false', ...args], {
    cwd: root, env: { PATH, SystemRoot, HOME: root, USERPROFILE: root, GIT_CONFIG_NOSYSTEM: '1' },
  })
  git('init', '--quiet')
  for (const path of ['.gitattributes', source, entry]) cpSync(path, join(root, path), { recursive: true })
  git('add', '--', '.gitattributes', source, entry)
  for (const path of [source, entry]) rmSync(join(root, path), { recursive: true })
  git('checkout-index', '--all', '--force')
  assert.equal(readSources(root).sourceSha256, kernelIdentity.sourceSha256)
  assert.deepEqual(readFileSync(join(root, entry)), readFileSync(entry))
  writeFileSync(join(root, source, 'LICENSE'), 'changed')
  assert.throws(() => readSources(root), /Vendored source changed: LICENSE/)
})

test('only the opted-in native package job can reuse its own clean dependency tree', async t => {
  const { releaseDependencyRoot } = await import(new URL('../scripts/workbench/distribution-runtime.mjs', import.meta.url).href)
  const target = { platform: process.platform, arch: process.arch }
  const env = {
    SPARK_RELEASE_NPM_CI: 'true', GITHUB_ACTIONS: 'true', GITHUB_JOB: 'package', GITHUB_WORKSPACE: process.cwd(),
  }
  assert.equal(releaseDependencyRoot(target, env), realpathSync('.'))
  for (const other of [
    { SPARK_RELEASE_NPM_CI: undefined }, { GITHUB_ACTIONS: 'false' }, { GITHUB_JOB: 'workbench' },
    { GITHUB_WORKSPACE: undefined }, { GITHUB_WORKSPACE: '.' }, { GITHUB_WORKSPACE: artifacts(t, []) },
  ]) assert.equal(releaseDependencyRoot(target, { ...env, ...other }), undefined)
  assert.equal(releaseDependencyRoot({ ...target, platform: 'other' }, env), undefined)
  assert.equal(releaseDependencyRoot({ ...target, arch: 'other' }, env), undefined)
})

test('release packaging uses the existing full project entry rather than an alternate kernel', () => {
  const project = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(project.scripts.dist, 'node scripts/workbench/dist.mjs')
  assert.equal(project.scripts['dist:android'], 'node scripts/workbench/dist-android.mjs')
  assert.equal(project.scripts['dist:official'], undefined)
  const distribute = readFileSync('scripts/workbench/dist.mjs', 'utf8')
  const runtime = readFileSync('scripts/workbench/distribution-runtime.mjs', 'utf8')
  assert.match(distribute, /stageRuntime\(work, project, target, windowsPin\)/)
  assert.match(runtime, /import \{ prepareKernel \} from '\.\.\/build-kernel\.mjs'/)
  assert.match(runtime, /await prepareKernel\(\{ root, stage: runtime, \.\.\.target \}\)/)
  assert.doesNotMatch(distribute + runtime, /--official|prepareOfficialKernel|sparkKernel/)
})

test('release plan requires manual main and the exact checked-out SHA, never a tag or moving branch', () => {
  assert.equal(plan.sha, sha)
  assert.equal(plan.tag, 'v0.1.3')
  assert.equal(plan.androidVersionCode, 4)
  assert.equal(plan.bundle, 'Spark-Harness-0.1.3.spark')
  for (const event of ['push', 'pull_request', 'workflow_run', 'release']) {
    assert.throws(() => releasePlan(project, { ...environment, GITHUB_EVENT_NAME: event }, () => sha), /手动选择 main/)
  }
  for (const ref of ['refs/heads/dev', 'refs/tags/main', 'refs/tags/v0.1.1']) {
    assert.throws(() => releasePlan(project, { ...environment, GITHUB_REF: ref }, () => sha), /手动选择 main/)
  }
  assert.throws(() => releasePlan(project, environment, () => 'b'.repeat(40)), /提交/)
  assert.throws(() => releasePlan(project, { ...environment, GITHUB_SHA: 'main' }, () => 'main'), /提交/)
})

test('local Android and Actions require an explicit code, while desktop builds only need the version', () => {
  const desktop = (...args: string[]) => releaseVersion(project, {}, releaseArguments(args))
  const local = (...args: string[]) => androidRelease(project, { SPARK_ANDROID_VERSION_CODE: '999' }, releaseArguments(args))
  const actions = (code?: string) => releasePlan(project, { ...environment, SPARK_ANDROID_VERSION_CODE: code }, () => sha)
  assert.deepEqual(desktop(), { version: project.version })
  assert.deepEqual(desktop('--version', plan.version), { version: plan.version })
  assert.throws(() => actions(), /android_version_code/)
  assert.throws(() => local('--version', plan.version), /--android-version-code/)
  assert.deepEqual(local('--android-version-code', '2'), { version: project.version, androidVersionCode: 2 })
  for (const code of ['1', '1200', '2100000000']) {
    assert.equal(actions(code).androidVersionCode, Number(code))
    assert.deepEqual(local('--version', plan.version, '--android-version-code', code), {
      version: plan.version, androidVersionCode: Number(code),
    })
  }
  for (const code of ['', '0', '-1', '+1', '01', ' ', '1 ', ' 1', '1\n', '1.0', '1e3', '0x20', '2100000001', '99999999999']) {
    assert.throws(() => actions(code), /versionCode/)
    assert.throws(() => local('--android-version-code=' + code), /versionCode/)
  }
  for (const version of [undefined, '', '1.2', ' 1.2.3', '1.2.3\n', 'v1.2.3']) {
    assert.throws(() => releasePlan(project, { ...environment, SPARK_RELEASE_VERSION: version }, () => sha), /发行版本/)
  }
  assert.throws(() => local('--version', '1.02.3'), /发行版本/)
  assert.throws(() => local('--android-version-code', '-1'), /--android-version-code/)
  assert.throws(() => local('--unknown'))
  assert.equal(project.version, '0.1.1')
})

test('the first release uses 0.1.0 and the manually specified code 1 in both entry points', () => {
  const first = releasePlan(project, {
    ...environment, SPARK_RELEASE_VERSION: '0.1.0', SPARK_ANDROID_VERSION_CODE: '1',
  }, () => sha)
  assert.equal(first.tag, 'v0.1.0')
  assert.equal(first.apk, 'Spark-Harness-0.1.0-android.apk')
  assert.equal(first.androidVersionCode, 1)
  const args = releaseArguments(['--version', first.version, '--android-version-code', '1'])
  assert.deepEqual(androidRelease(project, {}, args), { version: first.version, androidVersionCode: first.androidVersionCode })
})

test('the combined draft requires an Android-compatible version without changing desktop formats', () => {
  for (const version of ['0.0.0', '0.1.1', '2099.999.999', '2100.0.0', '0.1000.0', '0.0.1000', '65535.65535.65535', '01.2.3', '1.2', '1.2.3-beta', '65536.0.0', '1.2.3\n']) {
    const parseVersion = () => releasePlan(project, { ...environment, SPARK_RELEASE_VERSION: version }, () => sha)
    if (!desktopVersion.safeParse(version).success) assert.throws(parseVersion, /发行版本/)
    else if (androidVersionCode(version) === undefined) assert.throws(parseVersion, /Android 发行版本/)
    else {
      const value = parseVersion()
      assert.equal(value.apk, 'Spark-Harness-' + version + '-android.apk')
      assert.deepEqual(value.installers, [installerName(version, 'darwin-arm64'), installerName(version, 'win32-x64')])
    }
  }
})

test('gh reduces large release histories and tag prefixes to exact match counts on every page', () => {
  const check = (releases: string, refs = '0') => assertUnusedRelease(plan, (command: string, args: string[]) => {
    assert.equal(command, 'gh')
    assert.equal(args[0], 'api')
    assert.ok(!args.includes('--slurp'))
    const history = args.includes('repos/' + plan.repository + '/releases?per_page=100')
    assert.equal(args.includes('--paginate'), history)
    const filter = args[args.indexOf('--jq') + 1]
    const match = history ? `.tag_name == "${plan.tag}"` : `.ref == "refs/tags/${plan.tag}"`
    assert.ok(filter.includes(`map(select(${match})) | length`))
    assert.doesNotMatch(filter, /\.draft/)
    return history ? releases : refs
  })
  assert.doesNotThrow(() => check('0\r\n0\r\n'))
  assert.throws(() => check('0\n1\n0'), /版本已存在/)
  assert.throws(() => check('0\n0', '1'), /版本已存在/)
  for (const malformed of ['', '0\n\n0', 'null', '-1', '0\nno data']) {
    assert.throws(() => check(malformed), /无法核对/)
    assert.throws(() => check('0', malformed), /无法核对/)
  }
  assert.throws(() => assertUnusedRelease(plan, () => { throw new Error('HTTP 403') }), /403/)
})

test('each matrix leg forwards only its verified installer name and platform digest', async t => {
  for (const [index, target] of ['darwin-arm64', 'win32-x64'].entries()) {
    const name = plan.installers[index]
    const directory = artifacts(t, [name])
    const output = join(artifacts(t, []), 'output')
    const env = { GITHUB_OUTPUT: output, SPARK_INSTALLER_SHA256: digest(name) }
    await assert.rejects(verifyInstaller(plan, directory, target, {}), /SHA-256/)
    await assert.rejects(verifyInstaller(plan, directory, target, { ...env, SPARK_INSTALLER_SHA256: digest(plan.apk) }), /SHA-256/)
    await assert.rejects(verifyInstaller(plan, artifacts(t, plan.installers), target, env), /必须只包含/)
    assert.equal(await verifyInstaller(plan, directory, target, env), join(directory, name))
    const key = index === 0 ? 'macos_sha256' : 'windows_sha256'
    assert.equal(readFileSync(output, 'utf8'), `installer=${name}\n${key}=${digest(name)}\n`)
  }
  await assert.rejects(verifyInstaller(plan, artifacts(t), 'linux-x64'), /未知/)
})

test('the draft allows exactly four nonempty assets and no extra files', async t => {
  const directory = artifacts(t)
  assert.deepEqual(await verify(directory), names.toSorted().map(name => join(directory, name)))
  for (const missing of names) await assert.rejects(verify(artifacts(t, names.filter(name => name !== missing))), /必须只包含/)
  for (const name of ['app-debug.apk', 'app-release-unsigned.apk', 'Spark-Harness-0.1.0-android.apk']) {
    await assert.rejects(verify(artifacts(t, [...desktop, name])), /必须只包含/)
  }
  await assert.rejects(verify(artifacts(t, [...names, plan.bundle + '.sha256'])), /必须只包含/)
  writeFileSync(join(directory, 'unexpected.txt'), 'extra')
  await assert.rejects(verify(directory), /必须只包含/)
  rmSync(join(directory, 'unexpected.txt'))
  writeFileSync(join(directory, plan.installers[0]), '')
  await assert.rejects(verify(directory), /非空普通文件/)
})

test('assets cannot redirect uploads to linked files', { skip: process.platform === 'win32' }, async t => {
  const directory = artifacts(t)
  const path = join(directory, plan.installers[0])
  const original = join(artifacts(t), plan.installers[0])
  for (const link of [symlinkSync, linkSync]) {
    rmSync(path)
    link(original, path)
    await assert.rejects(verify(directory), /非空普通文件/)
  }
})

test('creation sends only verified assets, fixed SHA and draft flag, then observes the same draft', async t => {
  const directory = artifacts(t)
  const calls: string[][] = []
  const expected = names.toSorted().map(name => ({ name, size: lstatSync(join(directory, name)).size }))
  const execute = (command: string, args: string[]) => {
    assert.equal(command, 'gh')
    calls.push(args)
    if (args[0] === 'api') return '0'
    if (args[1] === 'create') return 'https://github.com/example/spark-harness/releases/tag/untagged-test'
    assert.equal(args[1], 'view')
    return JSON.stringify({ isDraft: true, targetCommitish: sha, tagName: plan.tag, assets: expected })
  }
  assert.match(await createDraft(plan, directory, execute, fingerprint, apkDigest), /untagged-test/)
  const create = calls.find(args => args[1] === 'create')!
  assert.equal(calls.filter(args => args[1] === 'create').length, 1)
  assert.match(create[create.indexOf('--notes') + 1], /signed Android APK/)
  assert.match(create[create.indexOf('--notes') + 1], /Windows app and installer are self-signed/)
  assert.doesNotMatch(create[create.indexOf('--notes') + 1], /Windows is unsigned/)
  assert.ok(create.includes('--draft'))
  assert.equal(create[create.indexOf('--target') + 1], sha)
  assert.equal(create[create.indexOf('--title') + 1], `Spark Harness ${plan.tag}`)
  assert.match(create[create.indexOf('--notes') + 1], /Complete Spark Harness desktop build/)
  assert.match(create[create.indexOf('--notes') + 1], /one signed \.spark/)
  assert.doesNotMatch(create.join(' '), /Native DSH|\.sha256|checksums/)
  assert.deepEqual(create.slice(3, create.indexOf('--repo')).map(file => basename(file)).sort(), names.toSorted())
  assert.ok(!create.includes('--clobber'))
  assert.ok(!calls.some(args => ['edit', 'upload', 'delete'].includes(args[1])))
})

test('the writer requires both signing job digests and rejects changes to any asset before invoking gh', async t => {
  const directory = artifacts(t)
  const execute = () => assert.fail('must fail before invoking gh')
  await assert.rejects(createDraft(plan, directory, execute, ''), /缺少签名作业/)
  await assert.rejects(createDraft(plan, directory, execute, fingerprint, ''), /缺少 Android/)
  for (const name of names) {
    const fresh = artifacts(t)
    writeFileSync(join(fresh, name), 'changed')
    await assert.rejects(createDraft(plan, fresh, execute, fingerprint, apkDigest),
      name === plan.apk ? /Android 签名作业的摘要不一致/ : /制品与签名作业的摘要不一致/)
  }
})

test('bad artifacts, duplicate versions or failed readback never trigger an overwrite or publication', async t => {
  let called = false
  await assert.rejects(createDraft(plan, artifacts(t, [plan.installers[0]]), () => { called = true }, fingerprint, apkDigest), /必须只包含/)
  assert.equal(called, false)
  const directory = artifacts(t)
  for (const response of ['0\n1', '']) {
    await assert.rejects(createDraft(plan, directory, (_command: string, args: string[]) => {
      assert.equal(args[0], 'api')
      return response
    }, fingerprint, apkDigest), response ? /版本已存在/ : /无法核对/)
  }
  const calls: string[][] = []
  await assert.rejects(createDraft(plan, directory, (_command: string, args: string[]) => {
    calls.push(args)
    if (args[0] === 'api') return '0'
    if (args[1] === 'create') return 'draft-url'
    return JSON.stringify({ isDraft: false })
  }, fingerprint, apkDigest), /回读与预期/)
  assert.ok(calls.every(args => args[0] === 'api' || ['create', 'view'].includes(args[1])))
})
