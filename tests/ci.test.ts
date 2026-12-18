import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse } from 'yaml'

const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'))

test('CI only checks merged pull requests, not ordinary closes or pushes', () => {
  assert.deepEqual(ci.on, { pull_request: { types: ['closed'] } })
  assert.deepEqual(ci.permissions, { contents: 'read', 'pull-requests': 'read' })
  for (const job of Object.values<{ if: string, permissions?: unknown }>(ci.jobs)) {
    assert.equal(job.if, 'github.event.pull_request.merged == true')
    assert.equal(job.permissions, undefined)
  }
})

test('CI checks the merge result without retaining credentials and runs project tests', () => {
  const steps = ci.jobs.project.steps
  const checkout = steps.find((step: { uses?: string }) => step.uses?.startsWith('actions/checkout@'))
  assert.equal(checkout.with.ref, '${{ github.event.pull_request.merge_commit_sha }}')
  assert.equal(checkout.with['persist-credentials'], false)
  assert.ok(steps.some((step: { run?: string }) => step.run === 'npm test'))
})

test('CI checks every page of the merged PR for a matching test change before installing', () => {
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
