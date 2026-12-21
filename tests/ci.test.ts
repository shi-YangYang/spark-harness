import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse } from 'yaml'

const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'))

test('CI reports a single read-only check only when a pull request is first opened', () => {
  assert.deepEqual(ci.on, { pull_request: { types: ['opened'] } })
  assert.deepEqual(ci.permissions, { contents: 'read', 'pull-requests': 'read' })
  assert.deepEqual(Object.keys(ci.jobs), ['project'])
  assert.equal(ci.jobs.project.name, 'CI')
  assert.equal(ci.jobs.project.if, undefined)
  assert.equal(ci.jobs.project.permissions, undefined)
})

test('CI checks the opening event merge preview without retaining credentials and runs project tests', () => {
  const steps = ci.jobs.project.steps
  const checkout = steps.find((step: { uses?: string }) => step.uses?.startsWith('actions/checkout@'))
  assert.equal(checkout.with.ref, '${{ github.sha }}')
  assert.equal(checkout.with['persist-credentials'], false)
  assert.ok(steps.some((step: { run?: string }) => step.run === 'npm test'))
})

test('CI checks every page of the opened PR for a matching test change before installing', () => {
  const steps = ci.jobs.project.steps
  const gate = steps.find((step: { run?: string }) => step.run?.includes('node scripts/ci-test-coverage.mjs'))
  assert.match(gate.run, /gh api --paginate --slurp/)
  assert.equal(gate.env.CHANGED_FILES, '${{ github.event.pull_request.changed_files }}')
  assert.equal(gate.env.PR_NUMBER, '${{ github.event.pull_request.number }}')
  assert.ok(steps.indexOf(gate) < steps.findIndex((step: { run?: string }) => step.run?.startsWith('npm ci ')))
})

function check(pages: object[][], count = pages.flat().length) {
  return spawnSync(process.execPath, ['scripts/ci-test-coverage.mjs'], {
    input: JSON.stringify(pages), encoding: 'utf8', env: { CHANGED_FILES: String(count) },
  })
}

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
    { ...unit, status: 'renamed', additions: 0 },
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
  assert.match(check([[file]], 3001).stderr, /拆分超大 PR/)
})

test('the same PR check verifies the pinned wrapper and builds, tests and lints only debug Android', () => {
  const steps = ci.jobs.project.steps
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
  assert.equal(check([[app], [jvm]]).status, 0)
  assert.equal(check([[app, script], [node, jvm]]).status, 0)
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
    { ...jvm, status: 'renamed', additions: 0 },
    { ...jvm, patch: '+\n+    \n+// note\n+ import team.Fixture\n+ private class LoginTest {\n+}' },
  ]) assert.match(check([[app, file]]).stderr, /JVM/)
})
