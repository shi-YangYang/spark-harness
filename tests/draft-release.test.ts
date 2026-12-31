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

const { releasePlan, assertUnusedRelease, verifyInstaller, verifyAssets, createDraft } = await import(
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

const names: string[] = [plan.bundle, plan.apk]
const digest = (name: string) => createHash('sha256').update('test installer ' + name).digest('hex')
const bundleDigest = digest(plan.bundle)
const apkDigest = digest(plan.apk)
const verify = (directory: string) => verifyAssets(plan, directory, bundleDigest, apkDigest)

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
  const { prepare, package: build, sign, android, android_sign: signAndroid, draft } = workflow.jobs
  const windows = workflow.jobs.windows_sign
  const gate = "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'"
  assert.equal(prepare.if, gate)
  assert.equal(draft.if, gate)
  assert.equal(build.needs, 'prepare')
  assert.equal(workflow.jobs.workbench, undefined)
  assert.deepEqual(sign.needs, ['prepare', 'package', 'windows_sign'])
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
  for (const job of [prepare, build, windows, sign, android, signAndroid, draft]) {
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
  const windowsInput = windows.steps.at(-4)
  assert.equal(windows['timeout-minutes'], 60)
  assert.equal(windowsInput['timeout-minutes'], 30)
  assert.equal(windowsInput['continue-on-error'], undefined)
  assert.deepEqual(windowsInput.with, { name: 'spark-windows-input', path: 'dist/windows-input' })
  assert.equal(transfer.with.name, windowsInput.with.name)
  assert.equal(transfer.with.path, windowsInput.with.path)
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
  assert.deepEqual(sign.outputs, { bundle_sha256: '${{ steps.bundle.outputs.bundle_sha256 }}' })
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
  assert.doesNotMatch(JSON.stringify(sign), /android/i)
  assert.deepEqual(draft.steps.at(-1).env, {
    SPARK_ANDROID_APK_SHA256: '${{ needs.android_sign.outputs.apk_sha256 }}',
    SPARK_RELEASE_BUNDLE_SHA256: '${{ needs.sign.outputs.bundle_sha256 }}',
    GH_TOKEN: '${{ github.token }}',
  })
  assert.doesNotMatch(JSON.stringify(workflow), /self-hosted/)
  assert.doesNotMatch(JSON.stringify(workflow), /spark-workbench-input|workbench-payload|workbench\.bin/)
  assert.doesNotMatch(JSON.stringify(workflow), /\.sha256/)
  assert.ok(!draft.steps.some((step: { run?: string }) => step.run?.includes('npm ')))
  assert.equal(draft.steps.at(-1).run, 'node scripts/release-draft.mjs create')
})

test('Actions transfers only the two final files unarchived and cleans up only this run’s signing inputs after draft success', () => {
  const { jobs } = parse(readFileSync('.github/workflows/release.yml', 'utf8'))
  const { package: build, windows_sign: windows, android, sign, android_sign: signAndroid, draft, cleanup } = jobs
  const temporary = [build.steps.at(-3), build.steps.at(-1), windows.steps.at(-1), android.steps.at(-1)]
  const temporaryNames = [
    'spark-windows-input', 'spark-installer-darwin-arm64', 'spark-installer-win32-x64', 'spark-android-unsigned',
  ]
  for (const [i, step] of temporary.entries()) {
    assert.equal(step.uses, 'actions/upload-artifact@v4')
    assert.equal(step.with.name.replace('${{ matrix.target }}', 'darwin-arm64'), temporaryNames[i])
    assert.equal(step.with['retention-days'], 1)
  }
  assert.deepEqual(sign.steps.at(-3).with, { pattern: 'spark-installer-*', path: 'dist/installers', 'merge-multiple': true })
  assert.equal(sign.steps.filter((step: { uses?: string }) => step.uses?.startsWith('actions/download-artifact@')).length, 1)
  const final = [sign.steps.at(-1), signAndroid.steps.at(-1)]
  const allSteps = Object.values<{ steps: { uses?: string }[] }>(jobs).flatMap(job => job.steps)
  assert.equal(allSteps.filter(step => step.uses?.startsWith('actions/upload-artifact@')).length, temporary.length + final.length)
  const filenames = ['Spark-Harness-${{ env.SPARK_RELEASE_VERSION }}.spark', 'Spark-Harness-${{ env.SPARK_RELEASE_VERSION }}-android.apk']
  for (const [i, step] of final.entries()) {
    assert.equal(step.uses, 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9')
    assert.deepEqual(step.with, {
      path: 'dist/installers/' + filenames[i], archive: false, 'if-no-files-found': 'error', 'retention-days': 7,
    })
  }
  const downloads = draft.steps.filter((step: { uses?: string }) => step.uses?.startsWith('actions/download-artifact@'))
  assert.deepEqual(downloads, filenames.map(name => ({
    uses: 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333',
    with: { name, path: 'dist/installers', 'skip-decompress': true, 'digest-mismatch': 'error' },
  })))
  assert.equal(cleanup.needs, 'draft')
  assert.equal(cleanup.if, draft.if)
  assert.deepEqual(cleanup.permissions, {})
  assert.equal(cleanup.environment, undefined)
  assert.equal(cleanup.env, undefined)
  assert.deepEqual(cleanup.steps, [{
    uses: 'geekyeggo/delete-artifact@176a747ab7e287e3ff4787bf8a148716375ca118',
    with: { useGlob: false, failOnError: true, name: temporaryNames.join('\n') + '\n' },
  }])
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
  assert.equal(project.scripts['update:pack'], undefined)
  const distribute = readFileSync('scripts/workbench/dist.mjs', 'utf8')
  const runtime = readFileSync('scripts/workbench/distribution-runtime.mjs', 'utf8')
  assert.match(distribute, /stageRuntime\(work, project, target, windowsPin\)/)
  assert.match(runtime, /stageWorkbench\(work, project, target, manifest\)/)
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

test('the draft allows only the nonempty versioned bundle and APK, never individual desktop installers', async t => {
  const directory = artifacts(t)
  assert.deepEqual(await verify(directory), names.toSorted().map(name => join(directory, name)))
  for (const name of names) {
    const other = names.filter(item => item !== name)
    await assert.rejects(verify(artifacts(t, other)), /必须只包含/)
    await assert.rejects(verify(artifacts(t, [...other, name.replace(plan.version, '0.1.0')])), /必须只包含/)
    const empty = artifacts(t)
    writeFileSync(join(empty, name), '')
    await assert.rejects(verify(empty), /非空普通文件/)
  }
  for (const name of ['app-debug.apk', 'app-release-unsigned.apk']) {
    await assert.rejects(verify(artifacts(t, [plan.bundle, name])), /必须只包含/)
  }
  for (const extra of [...plan.installers, plan.bundle + '.sha256', 'unexpected.txt']) {
    await assert.rejects(verify(artifacts(t, [...names, extra])), /必须只包含/)
  }
})

test('assets cannot redirect uploads to linked files', { skip: process.platform === 'win32' }, async t => {
  for (const name of names) {
    const directory = artifacts(t)
    const path = join(directory, name)
    const original = join(artifacts(t), name)
    for (const link of [symlinkSync, linkSync]) {
      rmSync(path)
      link(original, path)
      await assert.rejects(verify(directory), /非空普通文件/)
    }
  }
})

const ref = 'refs/tags/v0.1.3'
const tag = { ref, object: { type: 'commit', sha } }
const createRef = ['api', '--method', 'POST', 'repos/example/spark-harness/git/refs', '-f', 'ref=' + ref, '-f', 'sha=' + sha]
const getRef = ['api', 'repos/example/spark-harness/git/ref/tags/v0.1.3']

function uploadedAssets(directory: string) {
  return names.map(name => ({
    name, size: lstatSync(join(directory, name)).size, state: 'uploaded', digest: 'sha256:' + digest(name),
  }))
}

test('creation verifies the unpublished draft and both uploads before tagging the exact build commit', async t => {
  const directory = artifacts(t)
  const calls: string[][] = []
  const expected = uploadedAssets(directory)
  const execute = (command: string, args: string[]) => {
    assert.equal(command, 'gh')
    calls.push(args)
    if (args[0] === 'api') return args.includes('--jq') ? '0' : JSON.stringify(tag)
    if (args[1] === 'create') return 'https://github.com/example/spark-harness/releases/tag/untagged-test'
    assert.equal(args[1], 'view')
    return JSON.stringify({ isDraft: true, targetCommitish: sha, tagName: plan.tag, assets: expected })
  }
  assert.match(await createDraft(plan, directory, execute, bundleDigest, apkDigest), /untagged-test/)
  const create = calls.find(args => args[1] === 'create')!
  assert.equal(calls.filter(args => args[1] === 'create').length, 1)
  assert.ok(calls.slice(0, 2).every(args => args[0] === 'api' && args.includes('--jq')))
  assert.deepEqual(calls.slice(2), [
    create, ['release', 'view', plan.tag, '--repo', plan.repository, '--json', 'isDraft,targetCommitish,tagName,assets'],
    createRef, getRef,
  ])
  const notes = create[create.indexOf('--notes') + 1]
  assert.deepEqual([...notes.matchAll(/^- (\S+):/gm)].map(match => match[1]), names)
  assert.match(notes, /signed Android APK/)
  assert.match(notes, /Windows app and installer are self-signed/)
  assert.doesNotMatch(notes, /Windows is unsigned/)
  assert.ok(create.includes('--draft'))
  assert.equal(create[create.indexOf('--target') + 1], sha)
  assert.equal(create[create.indexOf('--title') + 1], `Spark Harness ${plan.tag}`)
  assert.match(notes, /Complete Spark Harness desktop build/)
  assert.match(notes, /one signed \.spark update for the complete macOS arm64 and Windows x64 apps/)
  assert.doesNotMatch(notes, /workbench/i)
  assert.doesNotMatch(create.join(' '), /Native DSH|\.sha256|checksums|\.dmg|\.exe/)
  assert.deepEqual(create.slice(3, create.indexOf('--repo')).map(file => basename(file)).sort(), names.toSorted())
  assert.ok(!create.includes('--clobber'))
  assert.ok(!calls.some(args => ['edit', 'upload', 'delete'].includes(args[1])))
})

test('the writer requires both signing job digests and rejects changes to any asset before invoking gh', async t => {
  const directory = artifacts(t)
  const execute = () => assert.fail('must fail before invoking gh')
  await assert.rejects(createDraft(plan, directory, execute, ''), /缺少签名作业/)
  await assert.rejects(createDraft(plan, directory, execute, bundleDigest, ''), /缺少 Android/)
  await assert.rejects(createDraft(plan, directory, execute, apkDigest, bundleDigest), /合并更新包与签名作业的摘要不一致/)
  for (const name of names) {
    const fresh = artifacts(t)
    writeFileSync(join(fresh, name), 'changed')
    await assert.rejects(createDraft(plan, fresh, execute, bundleDigest, apkDigest),
      name === plan.apk ? /Android 签名作业的摘要不一致/ : /合并更新包与签名作业的摘要不一致/)
  }
})

test('bad artifacts, duplicate versions or failed readback never trigger an overwrite or publication', async t => {
  let called = false
  await assert.rejects(createDraft(plan, artifacts(t, [...names, ...plan.installers]), () => { called = true }, bundleDigest, apkDigest), /必须只包含/)
  assert.equal(called, false)
  const directory = artifacts(t)
  for (const [releases, refs] of [['0\n1', '0'], ['0', '1'], ['', '0']]) {
    await assert.rejects(createDraft(plan, directory, (_command: string, args: string[]) => {
      assert.equal(args[0], 'api')
      assert.ok(args.includes('--jq'))
      return args.includes('--paginate') ? releases : refs
    }, bundleDigest, apkDigest), releases ? /版本已存在/ : /无法核对/)
  }
  const assets = uploadedAssets(directory)
  const calls: string[][] = []
  for (const mismatch of [
    { isDraft: false }, { isDraft: 'false' }, { targetCommitish: 'main' }, { tagName: 'v0.1.0' },
    { assets: [assets[0]] }, { assets: [...assets, { name: plan.installers[0], size: 50 }] },
    { assets: [assets[0], assets[0]] }, { assets: [assets[0], { ...assets[1], size: assets[1].size + 1 }] },
    { assets: [{ ...assets[0], state: 'starter' }, assets[1]] },
    { assets: [assets[0], { ...assets[1], digest: null }] },
    { assets: [{ ...assets[0], digest: assets[1].digest }, assets[1]] },
  ]) {
    await assert.rejects(createDraft(plan, directory, (_command: string, args: string[]) => {
      calls.push(args)
      if (args[0] === 'api') return '0'
      if (args[1] === 'create') return 'draft-url'
      return JSON.stringify({ isDraft: true, targetCommitish: sha, tagName: plan.tag, assets, ...mismatch })
    }, bundleDigest, apkDigest), /回读与预期/)
  }
  assert.ok(calls.every(args => args[0] === 'api' ? args.includes('--jq') : ['create', 'view'].includes(args[1])))
})

test('tag conflicts and invalid Git refs stop without moving a tag or modifying the verified draft', async t => {
  const directory = artifacts(t)
  const draft = { isDraft: true, targetCommitish: sha, tagName: plan.tag, assets: uploadedAssets(directory) }
  for (const [created, observed] of [
    [new Error('HTTP 422 Reference already exists')],
    [{ ...tag, ref: 'refs/tags/v0.1.30' }],
    [tag, new Error('HTTP 404')],
    [tag, { ...tag, ref: 'refs/heads/v0.1.3' }],
    [tag, { ref, object: { type: 'tag', sha } }],
    [tag, { ref, object: { type: 'commit', sha: 'b'.repeat(40) } }],
  ]) {
    const calls: string[][] = []
    await assert.rejects(createDraft(plan, directory, (_command: string, args: string[]) => {
      calls.push(args)
      if (args.includes('--jq')) return '0'
      if (args[1] === 'create') return 'draft-url'
      if (args[1] === 'view') return JSON.stringify(draft)
      const response = args.includes('POST') ? created : observed
      if (response instanceof Error) throw response
      return JSON.stringify(response)
    }, bundleDigest, apkDigest), /草稿已创建.*标签 v0\.1\.3/)
    const view = calls.findIndex(args => args[1] === 'view')
    assert.deepEqual(calls.slice(view + 1), observed ? [createRef, getRef] : [createRef])
  }
})
