import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parse } from 'yaml'
import { desktopVersion, installerName } from '../src/shared/desktop-release.ts'

const { releasePlan, assertUnusedRelease, verifyAssets, createDraft, assetFingerprint } = await import(
  new URL('../scripts/release-draft.mjs', import.meta.url).href
)
const sha = 'a'.repeat(40)
const environment = {
  GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: sha, GITHUB_REPOSITORY: 'example/spark-harness',
}
const project = { version: '0.1.1' }
const plan = releasePlan(project, environment, () => sha)

const names: string[] = [...plan.installers, plan.bundle]
const fingerprint = assetFingerprint(project.version, names.map(name =>
  createHash('sha256').update('test installer ' + name).digest('hex')))

function artifacts(t: TestContext, files: string[] = names) {
  const directory = mkdtempSync(join(tmpdir(), 'spark-draft-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  for (const name of files) {
    const bytes = Buffer.from('test installer ' + name)
    writeFileSync(join(directory, name), bytes)
    writeFileSync(join(directory, name + '.sha256'), createHash('sha256').update(bytes).digest('hex') + '  ' + name + '\n')
  }
  return directory
}

test('draft workflow is manual main only and grants write access only after protected signing', () => {
  const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8'))
  assert.deepEqual(workflow.on, { workflow_dispatch: null })
  assert.deepEqual(workflow.permissions, { contents: 'read' })
  assert.deepEqual(workflow.concurrency, { group: 'spark-harness-draft-release', 'cancel-in-progress': false })
  const { prepare, package: build, workbench, sign, draft } = workflow.jobs
  const gate = "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'"
  assert.equal(prepare.if, gate)
  assert.equal(draft.if, gate)
  assert.equal(build.needs, 'prepare')
  assert.equal(workbench.needs, 'prepare')
  assert.deepEqual(sign.needs, ['prepare', 'package', 'workbench'])
  assert.equal(sign.if, gate)
  assert.equal(draft.needs, 'sign')
  assert.equal(prepare.environment, 'spark-release')
  assert.equal(sign.environment, 'spark-release')
  assert.equal(workbench.permissions, undefined)
  assert.equal(sign.permissions, undefined)
  assert.equal(prepare.permissions, undefined)
  assert.equal(build.permissions, undefined)
  assert.deepEqual(draft.permissions, { contents: 'write' })
  assert.equal(workflow.name, 'Draft Release')
  assert.deepEqual(build.strategy.matrix.include, [
    { runner: 'macos-15', platform: 'darwin', target: 'darwin-arm64' },
    { runner: 'windows-2025', platform: 'win32', target: 'win32-x64' },
  ])
  for (const job of [prepare, build, workbench, sign, draft]) {
    const checkout = job.steps.find((step: { uses?: string }) => step.uses?.startsWith('actions/checkout@'))
    assert.equal(checkout.with.ref, '${{ github.sha }}')
    assert.equal(checkout.with['persist-credentials'], false)
  }
  const installer = build.steps.find((step: { run?: string }) => step.run === 'npm run dist -- ${{ matrix.platform }}')
  const publicKey = '${{ needs.prepare.outputs.public_key }}'
  assert.deepEqual(installer?.env, {
    SPARK_INSTALLER_RELAY_URL: '${{ vars.SPARK_INSTALLER_RELAY_URL }}', SPARK_INSTALLER_UPDATE_PUBLIC_KEY: publicKey,
  })
  const secret = '${{ secrets.SPARK_UPDATE_PRIVATE_KEY }}'
  assert.deepEqual(prepare.steps.at(-1).env, { SPARK_UPDATE_PRIVATE_KEY: secret })
  assert.equal(prepare.steps.at(-1).run, 'node scripts/workbench/release-key.mjs')
  assert.equal(prepare.outputs.public_key, '${{ steps.key.outputs.public_key }}')
  assert.deepEqual(sign.steps.at(-2).env, { SPARK_UPDATE_PRIVATE_KEY: secret, SPARK_INSTALLER_UPDATE_PUBLIC_KEY: publicKey })
  assert.equal(sign.steps.at(-2).run, 'node scripts/workbench/sign-bundle.mjs')
  assert.equal(sign.outputs.assets_sha256, '${{ steps.bundle.outputs.assets_sha256 }}')
  assert.equal(JSON.stringify(workflow).split('secrets.').length - 1, 2)
  assert.doesNotMatch(JSON.stringify(workflow), /self-hosted/)
  assert.ok(workbench.steps.some((step: { run?: string }) => step.run === 'node scripts/workbench/workbench-payload.mjs'))
  assert.equal(draft.steps.at(-1).env.SPARK_RELEASE_ASSETS_SHA256, '${{ needs.sign.outputs.assets_sha256 }}')
  assert.ok(build.steps.some((step: { run?: string }) => step.run === 'node scripts/release-draft.mjs verify ${{ matrix.target }}'))
  assert.ok(!draft.steps.some((step: { run?: string }) => step.run?.includes('npm ')))
  assert.equal(draft.steps.at(-1).run, 'node scripts/release-draft.mjs create')
})

test('release packaging uses the existing full project entry rather than an alternate kernel', () => {
  const project = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(project.scripts.dist, 'node scripts/workbench/dist.mjs')
  assert.equal(project.scripts['dist:official'], undefined)
  const distribute = readFileSync('scripts/workbench/dist.mjs', 'utf8')
  const runtime = readFileSync('scripts/workbench/distribution-runtime.mjs', 'utf8')
  assert.match(distribute, /stageRuntime\(work, project, target\)/)
  assert.match(runtime, /import \{ prepareKernel \} from '\.\.\/build-kernel\.mjs'/)
  assert.match(runtime, /await prepareKernel\(\{ root, stage: runtime, \.\.\.target \}\)/)
  assert.doesNotMatch(distribute + runtime, /--official|prepareOfficialKernel|sparkKernel/)
})

test('release plan requires manual main and the exact checked-out SHA, never a tag or moving branch', () => {
  assert.equal(plan.sha, sha)
  assert.equal(plan.tag, 'v0.1.1')
  for (const event of ['push', 'pull_request', 'workflow_run', 'release']) {
    assert.throws(() => releasePlan(project, { ...environment, GITHUB_EVENT_NAME: event }, () => sha), /手动选择 main/)
  }
  for (const ref of ['refs/heads/dev', 'refs/tags/main', 'refs/tags/v0.1.1']) {
    assert.throws(() => releasePlan(project, { ...environment, GITHUB_REF: ref }, () => sha), /手动选择 main/)
  }
  assert.throws(() => releasePlan(project, environment, () => 'b'.repeat(40)), /提交/)
  assert.throws(() => releasePlan(project, { ...environment, GITHUB_SHA: 'main' }, () => 'main'), /提交/)
})

test('dependency-free publishing follows the desktop version and installer naming contract', () => {
  for (const version of ['0.0.0', '0.1.1', '65535.65535.65535', '01.2.3', '1.2', '1.2.3-beta', '65536.0.0', '1.2.3\n']) {
    const parseVersion = () => releasePlan({ version }, environment, () => sha)
    if (!desktopVersion.safeParse(version).success) assert.throws(parseVersion, /发行版本/)
    else {
      const value = parseVersion()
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

test('all six exact assets and each platform pair must be nonempty files with matching checksums', async t => {
  const directory = artifacts(t)
  assert.equal((await verifyAssets(plan, directory)).length, 6)
  await assert.rejects(verifyAssets(plan, artifacts(t, plan.installers)), /必须只包含/)
  assert.equal((await verifyAssets(plan, artifacts(t, [plan.installers[0]]), 'darwin-arm64')).length, 2)
  assert.equal((await verifyAssets(plan, artifacts(t, [plan.installers[1]]), 'win32-x64')).length, 2)
  await assert.rejects(verifyAssets(plan, artifacts(t, [plan.installers[0]])), /必须只包含/)
  writeFileSync(join(directory, 'unexpected.txt'), 'extra')
  await assert.rejects(verifyAssets(plan, directory), /必须只包含/)
  rmSync(join(directory, 'unexpected.txt'))
  writeFileSync(join(directory, plan.installers[0]), '')
  await assert.rejects(verifyAssets(plan, directory), /非空普通文件/)
  writeFileSync(join(directory, plan.installers[0]), 'tampered')
  await assert.rejects(verifyAssets(plan, directory), /SHA-256/)
  await assert.rejects(verifyAssets(plan, directory, 'linux-x64'), /未知/)
})

test('checksums cannot redirect uploads to linked files', { skip: process.platform === 'win32' }, async t => {
  const directory = artifacts(t)
  const name = plan.installers[0] + '.sha256'
  rmSync(join(directory, name))
  symlinkSync(join(directory, plan.installers[1] + '.sha256'), join(directory, name))
  await assert.rejects(verifyAssets(plan, directory), /非空普通文件/)
})

test('creation sends only verified assets, fixed SHA and draft flag, then observes the same draft', async t => {
  const directory = artifacts(t)
  const calls: string[][] = []
  const expected = (await verifyAssets(plan, directory)).map((file: string) => ({ name: basename(file), size: lstatSync(file).size }))
  const execute = (command: string, args: string[]) => {
    assert.equal(command, 'gh')
    calls.push(args)
    if (args[0] === 'api') return '0'
    if (args[1] === 'create') return 'https://github.com/example/spark-harness/releases/tag/untagged-test'
    assert.equal(args[1], 'view')
    return JSON.stringify({ isDraft: true, targetCommitish: sha, tagName: plan.tag, assets: expected })
  }
  assert.match(await createDraft(plan, directory, execute, fingerprint), /untagged-test/)
  const create = calls.find(args => args[1] === 'create')!
  assert.ok(create.includes('--draft'))
  assert.equal(create[create.indexOf('--target') + 1], sha)
  assert.equal(create[create.indexOf('--title') + 1], `Spark Harness ${plan.tag}`)
  assert.match(create[create.indexOf('--notes') + 1], /Complete Spark Harness desktop build/)
  assert.match(create[create.indexOf('--notes') + 1], /one signed \.spark/)
  assert.doesNotMatch(create.join(' '), /Native DSH/)
  assert.deepEqual(create.slice(3, 9).map(file => basename(file)).sort(), expected.map((asset: { name: string }) => asset.name).sort())
  assert.ok(!create.includes('--clobber'))
  assert.ok(!calls.some(args => ['edit', 'upload', 'delete'].includes(args[1])))
})

test('the writer requires the independent signing job digest even for matching sidecars', async t => {
  const directory = artifacts(t)
  const execute = () => assert.fail('must fail before invoking gh')
  await assert.rejects(createDraft(plan, directory, execute, ''), /缺少签名作业/)
  const path = join(directory, plan.bundle)
  writeFileSync(path, 'changed')
  writeFileSync(path + '.sha256', createHash('sha256').update('changed').digest('hex') + '  ' + plan.bundle + '\n')
  await assert.rejects(createDraft(plan, directory, execute, fingerprint), /摘要不一致/)
})

test('bad artifacts, duplicate versions or failed readback never trigger an overwrite or publication', async t => {
  let called = false
  await assert.rejects(createDraft(plan, artifacts(t, [plan.installers[0]]), () => { called = true }, fingerprint), /必须只包含/)
  assert.equal(called, false)
  const directory = artifacts(t)
  for (const response of ['0\n1', '']) {
    await assert.rejects(createDraft(plan, directory, (_command: string, args: string[]) => {
      assert.equal(args[0], 'api')
      return response
    }, fingerprint), response ? /版本已存在/ : /无法核对/)
  }
  const calls: string[][] = []
  await assert.rejects(createDraft(plan, directory, (_command: string, args: string[]) => {
    calls.push(args)
    if (args[0] === 'api') return '0'
    if (args[1] === 'create') return 'draft-url'
    return JSON.stringify({ isDraft: false })
  }, fingerprint), /回读与预期/)
  assert.ok(calls.every(args => args[0] === 'api' || ['create', 'view'].includes(args[1])))
})
