import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
const { scope, core, browser, android, project } = ci.jobs
const readPR = scope.steps.find((step: { run?: string }) => step.run?.includes('gh api'))
const gate = scope.steps.find((step: { id?: string }) => step.id === 'gate')
const bashOnly = { skip: process.platform === 'win32' && 'GitHub jobs use Ubuntu Bash' }

test('CI reports an aggregate check only when a pull request is first opened', () => {
  assert.deepEqual(ci.on, { pull_request: { types: ['opened'] } })
  assert.deepEqual(ci.permissions, { contents: 'read' })
  assert.deepEqual(scope.permissions, { contents: 'read', 'pull-requests': 'read' })
  assert.deepEqual(Object.keys(ci.jobs).sort(), ['android', 'browser', 'core', 'project', 'scope'])
  assert.equal(project.name, 'CI')
  assert.equal(project.if, 'always()')
  assert.deepEqual(project.needs, ['scope', 'core', 'browser', 'android'])
  assert.deepEqual(project.permissions, {})
  assert.deepEqual(project.steps[0].env, {
    MODE: '${{ needs.scope.outputs.mode }}', SCOPE: '${{ needs.scope.result }}',
    CORE: '${{ needs.core.result }}', BROWSER: '${{ needs.browser.result }}', ANDROID: '${{ needs.android.result }}',
  })
})

test('CI accepts only complete results and planned skips for each mode', bashOnly, () => {
  const result = (mode: string, statuses: string[]) => {
    const [SCOPE, CORE, BROWSER, ANDROID] = statuses
    return spawnSync('bash', ['-ec', project.steps[0].run], { env: { MODE: mode, SCOPE, CORE, BROWSER, ANDROID } }).status
  }
  const full = ['success', 'success', 'success', 'success']
  for (const [mode, expected] of Object.entries({
    docs: ['success', 'skipped', 'skipped', 'skipped'],
    desktop: ['success', 'success', 'success', 'skipped'],
    full,
  })) {
    assert.equal(result(mode, expected), 0)
    for (const [index, status] of expected.entries()) {
      for (const other of ['success', 'skipped', 'failure', 'cancelled', '']) {
        if (other !== status) assert.equal(result(mode, expected.with(index, other)), 1)
      }
    }
  }
  assert.equal(result('', full), 1)
  assert.equal(result('unknown', full), 1)
})

test('independent jobs use the same read-only merge preview and install only when selected', () => {
  for (const job of [scope, core, browser, android]) {
    const checkout = job.steps[0]
    assert.match(checkout.uses, /^actions\/checkout@/)
    assert.deepEqual(checkout.with, { ref: '${{ github.sha }}', 'persist-credentials': false })
    assert.equal(job['continue-on-error'], undefined)
    if (job !== scope) {
      assert.equal(job.needs, 'scope')
      assert.equal(job.permissions, undefined)
    }
  }
  for (const job of [scope, core, browser]) {
    const setup = job.steps[1]
    assert.match(setup.uses, /^actions\/setup-node@/)
    assert.equal(setup.with['node-version-file'], '.nvmrc')
    if (job !== scope) assert.equal(setup.with.cache, 'npm')
  }
  assert.equal(core.if, "needs.scope.outputs.mode == 'desktop' || needs.scope.outputs.mode == 'full'")
  assert.equal(browser.if, core.if)
  assert.equal(android.if, "needs.scope.outputs.mode == 'full'")
  assert.deepEqual(browser.strategy, { 'fail-fast': false, matrix: { shard: [1, 2, 3, 4] } })
  const install = 'npm ci --no-audit --no-fund'
  assert.deepEqual(core.steps.slice(2).map((step: { run: string }) => step.run), [
    install, 'npm run lint', 'npm run typecheck', 'npm run build', 'npm test', 'docker build -t spark-harness-relay:ci .',
  ])
  assert.deepEqual(browser.steps.slice(2).map((step: { run: string }) => step.run), [
    install, 'npm run build', 'npx playwright install --with-deps chromium',
    'npm run test:e2e -- --fully-parallel --shard=${{ matrix.shard }}/4',
  ])
})

test('the scope gate runs without installing dependencies or passing the PR token to project code', () => {
  assert.deepEqual(scope.steps.slice(2), [readPR, gate])
  assert.deepEqual(scope.outputs, { mode: '${{ steps.gate.outputs.mode }}' })
  assert.deepEqual(readPR.env, {
    GH_TOKEN: '${{ github.token }}', PR_NUMBER: '${{ github.event.pull_request.number }}',
    PR_REVISION: '${{ github.event.pull_request.head.sha }}:${{ github.event.pull_request.base.sha }}',
  })
  assert.deepEqual(gate.env, { CHANGED_FILES: '${{ github.event.pull_request.changed_files }}' })
})

test('the opened PR gate refuses a later file list even when the count matches', bashOnly, t => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-pr-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const output = join(dir, 'output')
  const run = (revision: string) => spawnSync('bash', ['-ec', `
    gh() {
      case "$*" in
        "api --paginate --slurp repos/org/repo/pulls/1/files?per_page=100") echo '[[{"filename":"README.md"}]]' ;;
        "api repos/org/repo/pulls/1 --jq "*) echo "$REVISION" ;;
        *) exit 2 ;;
      esac
    }
    ${readPR.run}
    ${gate.run}
  `], { encoding: 'utf8', env: {
    PATH: process.env.PATH, GITHUB_REPOSITORY: 'org/repo', PR_NUMBER: '1', CHANGED_FILES: '1',
    PR_REVISION: 'head:base', REVISION: revision, RUNNER_TEMP: dir, GITHUB_OUTPUT: output,
  } })
  for (const revision of ['new:base', 'head:new']) {
    const mismatch = run(revision)
    assert.equal(mismatch.status, 1)
    assert.match(mismatch.stderr, /PR changed/)
  }
  const current = run('head:base')
  assert.equal(current.status, 0, current.stderr)
  assert.equal(readFileSync(output, 'utf8'), 'mode=docs\n')
})

function check(pages: object[][], count = pages.flat().length) {
  return spawnSync(process.execPath, ['scripts/ci-test-coverage.mjs'], {
    input: JSON.stringify(pages), encoding: 'utf8', env: { CHANGED_FILES: String(count) },
  })
}

test('only explicit documentation and desktop changes can skip checks; moves count both paths', () => {
  function mode(files: object[], expected: string) {
    const result = check([files])
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, `mode=${expected}\n`)
  }
  const doc = { filename: 'README.zh-CN.md' }
  const desktop = { filename: 'src/desktop/index.ts' }
  const unit = { filename: 'tests/desktop.test.ts', additions: 1, patch: '+assert.ok(opened)' }
  const browserTest = { ...unit, filename: 'tests/e2e/workspace.spec.ts' }
  mode([doc, { filename: 'docs/说明.md', previous_filename: 'README.md', status: 'renamed' },
    { filename: 'docs/banner.svg' }, { filename: 'specs/说明/spec.md' }, { filename: 'constitution/mission.md' }], 'docs')
  mode([doc, desktop, unit], 'desktop')
  mode([{ filename: 'web/src/settings/settings.tsx' }, { filename: 'web/src/usage/usage.css' }, browserTest], 'desktop')
  mode([{ filename: 'docs/old.md', previous_filename: desktop.filename, status: 'renamed' }, unit], 'desktop')
  mode([], 'full')
  for (const filename of [
    'README.MD', 'vendor/runtime/README.md', 'docs/build.js', 'android/app/src/main/assets/info.md',
    'src/shared/team.ts', 'src/studio/mobile.ts', 'web/src/mobile-prompts.ts', 'web/src/admin/admin.css',
    'package.json', 'package-lock.json', '.github/workflows/ci.yml', 'tests/e2e/mobile-workbench.spec.ts', 'unknown',
  ]) mode([doc, desktop, unit, { filename }], 'full')
  mode([{ filename: 'docs/new.md', previous_filename: 'src/shared/mobile.ts', status: 'renamed' }, unit], 'full')
  mode([{ filename: 'package-lock.json', status: 'removed' }, doc], 'full')
})

test('code changes require non-empty test additions in the same PR, including later pages', () => {
  const code = { filename: 'src/relay/admin.ts' }
  const unit = { filename: 'tests/relay.test.ts', status: 'modified', additions: 1, patch: '+assert.ok(value)' }
  assert.equal(check([[code], [unit]]).status, 0)
  assert.equal(check([[code, { ...unit, filename: 'tests/e2e/group/admin.spec.ts' }]]).status, 0)
  assert.equal(check([[{ filename: 'README.md' }, { filename: 'package.json' }]]).status, 0)
  for (const file of [
    { filename: 'web/src/app.css', status: 'removed' },
    { filename: 'notes.md', previous_filename: 'scripts/workbench/dist.mjs' },
    { filename: '.github/workflows/ci.yml' },
    { filename: 'scripts/relay-cd/receive.py' },
  ]) assert.match(check([[file]]).stderr, /必须同步更新/)
  for (const file of [
    { ...unit, filename: 'tests/fixture.ts' },
    { ...unit, filename: 'tests/nested/other.test.ts' },
    { ...unit, status: 'removed', additions: 0 },
    { ...unit, status: 'renamed', previous_filename: 'tests/old.test.ts', additions: 0 },
    { ...unit, patch: '-old test\n+   \n unchanged' },
  ]) assert.match(check([[code, file]]).stderr, /必须同步更新/)
})

test('CI reads through large UTF-8 PRs to validate a test change on the last page', () => {
  const patch = '+// 团队工作台的新增内容\n'.repeat(200)
  const pages = Array.from({ length: 5 }, (_, page) =>
    Array.from({ length: 100 }, (_, index) => ({ filename: `src/模块-${page}-${index}.ts`, patch })))
  const unit = { filename: 'tests/工作台.test.ts', status: 'modified', additions: 1 }
  const accepted = check([...pages, [{ ...unit, patch: '+assert.ok(工作台)' }]])
  assert.equal(accepted.status, 0, accepted.stderr)
  const rejected = check([...pages, [{ ...unit, patch: '+   ' }]])
  assert.equal(rejected.status, 1, rejected.stderr)
  assert.match(rejected.stderr, /必须同步更新/)
})

test('CI rejects missing and duplicate PR file pages, including responses beyond the API limit', () => {
  const file = { filename: 'README.md' }
  assert.match(check([[file]], 2).stderr, /缺失或重复/)
  assert.match(check([[file], [file]]).stderr, /缺失或重复/)
  assert.match(check([[{ ...file, status: 'renamed' }]]).stderr, /缺失或重复/)
  assert.match(check([[{}]]).stderr, /缺失或重复/)
  assert.match(check([[file]], 3001).stderr, /拆分超大 PR/)
})

test('the Android job verifies the pinned wrapper and builds, tests and lints only debug Android', () => {
  const steps = android.steps
  const java = steps.find((step: { uses?: string }) => step.uses?.startsWith('actions/setup-java@'))
  assert.equal(java.with['java-version'], '17')
  assert.equal(java.with.cache, undefined)
  const prepare = steps.find((step: { run?: string }) => step.run?.includes('sdkmanager'))
  assert.match(prepare.run, /"platforms;android-36" "build-tools;36\.0\.0"/)
  const wrapper = 'android/gradle/wrapper/gradle-wrapper.jar'
  const checksum = createHash('sha256').update(readFileSync(wrapper)).digest('hex')
  assert.ok(prepare.run.includes(checksum + '  ' + wrapper))
  const build = steps.find((step: { run?: string }) => step.run?.includes('./android/gradlew '))
  assert.ok(steps.indexOf(java) < steps.indexOf(prepare) && steps.indexOf(prepare) < steps.indexOf(build))
  assert.equal(build.run, './android/gradlew -p android --no-daemon :app:testDebugUnitTest :app:assembleDebug :app:lintDebug')
  assert.deepEqual(build.env, {
    GRADLE_USER_HOME: '${{ runner.temp }}/pr-gradle', ANDROID_USER_HOME: '${{ runner.temp }}/pr-android',
  })
  assert.doesNotMatch(JSON.stringify(ci), /secrets\.|spark-release|SPARK_ANDROID_|SPARK_INSTALLER_/)
})

test('Android code, resources and build inputs require executable JVM test changes even in mixed PRs', () => {
  const app = { filename: 'android/app/src/main/java/team/Login.kt' }
  const jvm = { filename: 'android/app/src/test/java/team/LoginTest.kt', status: 'added', additions: 1, patch: '+    assertNotNull(account)' }
  const node = { filename: 'tests/ci.test.ts', additions: 1, patch: '+assert.ok(checks)' }
  const script = { filename: 'scripts/release-draft.mjs' }
  for (const pages of [[[app], [jvm]], [[app, script], [node, jvm]]]) {
    const result = check(pages)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'mode=full\n')
  }
  assert.match(check([[app, script, jvm]]).stderr, /tests\/\*/)
  assert.match(check([[app, script, node]]).stderr, /JVM/)
  assert.equal(check([[{ filename: 'android/README.md' }, { filename: 'android/app/src/test/java/team/TestRelay.kt' }]]).status, 0)
  for (const file of [
    { filename: 'android/app/src/debug/res/xml/network_security_config.xml' },
    { filename: 'android/app/src/main/res/drawable/icon.png' },
    { filename: 'android/gradle/wrapper/gradle-wrapper.jar' },
    { filename: 'android/settings.gradle.kts' },
    { filename: 'android/gradlew' },
    { filename: 'notes.md', previous_filename: 'android/app/build.gradle.kts' },
  ]) assert.match(check([[file]]).stderr, /JVM/)
  for (const file of [
    { ...jvm, filename: 'android/app/src/test/java/team/TestRelay.kt' },
    { ...jvm, filename: 'android/app/src/androidTest/java/team/AppTest.kt' },
    { ...jvm, filename: 'android/app/src/main/java/team/FakeTest.kt' },
    { ...jvm, status: 'removed' },
    { ...jvm, status: 'renamed', previous_filename: 'android/app/src/test/java/team/OldTest.kt', additions: 0 },
    { ...jvm, patch: '+\n+    \n+// note\n+ import team.Fixture\n+ private class LoginTest {\n+}' },
  ]) assert.match(check([[app, file]]).stderr, /JVM/)
})
