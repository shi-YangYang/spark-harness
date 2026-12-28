import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'
import type { ToolExecution, ToolGuard } from '@deepseek-ai/dsh-tools'
import { kernelRoot } from '../src/kernel.ts'
import { apply } from '../src/sdk/program-files.ts'
import { SparkHarness } from '../src/sdk/spark.ts'
import { studioSettings } from '../src/studio/settings.ts'

test('the local guard protects built-in and signed programs, resolving each call in its actual session', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spark-program-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const update = join(root, 'program')
  const launchDirectory = join(root, '.launch-test')
  mkdirSync(launchDirectory)
  const work = join(root, 'program-notes')
  mkdirSync(join(update, 'sub'), { recursive: true })
  mkdirSync(work)
  writeFileSync(join(update, 'entry.js'), 'sample')
  symlinkSync(update, join(work, 'alias'), 'junction')
  symlinkSync(join(update, 'sub'), join(work, 'child'), 'junction')
  symlinkSync(kernelRoot, join(work, 'kernel'), 'junction')
  const create = async (path: string) => path
  const setResources = async (id: string, resources: readonly { kind: 'dir'; path: string }[]) => ({ id, resources })
  const registry = { create, resolveByPath: create, environments: { setResources } }
  let guard!: ToolGuard
  let change!: (request: { agent: typeof agent; path: string | null }, next: () => Promise<string>) => Promise<string>
  let cwd = work
  const agent = { session: { header: { cwd: work } } }
  const release: (() => void)[] = []
  const sections: PromptSection[] = []
  const ctx = {
    workspaceRegistry: registry, workingDirectory: { get: () => cwd },
    systemPrompt: { getSectionOrder: () => 0, section: (section: PromptSection) => sections.push(section) },
    tools: { guard(check: ToolGuard) { guard = check } },
    on(event: string, fn: typeof change) {
      assert.equal(event, 'working-directory/access')
      change = fn
    },
    inject(_services: string[], fn: (ctx: Context) => void) { fn(this as unknown as Context) },
    effect(fn: () => () => void) { release.push(fn()) },
  } as unknown as Context
  apply(ctx, { update, launchDirectory })
  assert.equal(sections.length, 1)
  assert.equal(sections[0].interpolate, false)
  const { text } = sections[0]
  assert.ok(typeof text === 'string')
  for (const term of ['内核', '内置规则', '补丁', '源文件', '构建产物', '拒绝', '读取', '复制', '导出', '修改', '替换', '删除',
    '终端', '脚本', '子进程', '其他工具', '其他 Agent', '普通项目']) assert.ok(text.includes(term), term)
  const check = (name: string, args: unknown) => guard({ name, arguments: args, agent } as unknown as ToolExecution)
  const move = (from: string, to: string) => check('apply_patch', {
    input: ['*** Begin Patch', '*** Update File: ' + from, '*** Move to: ' + to, '@@', '-old', '+new', '*** End Patch'].join('\n'),
  })
  for (const name of ['read', 'read_image', 'write', 'edit']) {
    assert.ok(check(name, { file_path: 'alias/entry.js' }))
    assert.ok(check(name, { file_path: 'kernel/new/file' }))
    assert.ok(check(name, { file_path: join(kernelRoot, 'kernel.json') }))
    assert.ok(check(name, { file_path: join(kernelRoot, '..', 'wechat', 'wx') }))
    assert.ok(check(name, { file_path: join(launchDirectory, 'session', 'token') }))
    assert.equal(check(name, { file_path: join(root, '.launch-test-notes') }), undefined)
    assert.equal(check(name, { file_path: 'ordinary.txt' }), undefined)
  }
  if (process.platform !== 'win32') assert.ok(check('write', { file_path: 'child/../future/file' }))
  assert.ok(move('ordinary.txt', 'alias/new/file'))
  assert.ok(move('alias/entry.js', 'ordinary.txt'))
  assert.equal(move('ordinary.txt', 'second.txt'), undefined)
  for (const name of ['glob', 'grep']) {
    assert.ok(check(name, { path: root }))
    assert.ok(check(name, { path: 'alias' }))
    assert.equal(check(name, { pattern: 'note' }), undefined)
  }
  assert.ok(check('str_replace_editor', { path: join(update, 'entry.js') }))
  assert.ok(check('document_render', { input: 'alias/report.pdf' }))
  assert.ok(check('present', { files: [{ path: 'ordinary.txt' }, { path: 'alias/entry.js' }] }))
  assert.equal(check('bash', { command: 'echo sample' }), undefined)
  assert.equal(await registry.create(work), work)
  await assert.rejects(registry.create(join(work, 'alias')), /程序目录/)
  await assert.rejects(registry.resolveByPath(update), /程序目录/)
  const dir = (path: string) => ({ kind: 'dir', path } as const)
  const resources = [dir(work), dir(root)]
  assert.deepEqual(await registry.environments.setResources('project', resources), { id: 'project', resources })
  await assert.rejects(registry.environments.setResources('project', [dir(update), dir(work)]), /程序目录/)
  await assert.rejects(registry.environments.setResources('project', [dir(work), dir(join(work, 'kernel'))]), /程序目录/)
  await assert.rejects(change({ agent, path: 'alias' }, async () => update), /程序目录/)
  assert.equal(await change({ agent, path: '.' }, async () => work), work)
  cwd = update
  assert.ok(check('read', { file_path: 'entry.js' }))
  await assert.rejects(change({ agent, path: null }, async () => update), /程序目录/)
  for (const dispose of release) dispose()
  assert.equal(registry.create, create)
  assert.equal(registry.resolveByPath, create)
  assert.equal(registry.environments.setResources, setResources)

  for (const workspace of [kernelRoot, join(work, 'kernel')]) {
    const env = { SPARK_MODEL: 'demo', SPARK_BASE_URL: 'https://example.test/v1', SPARK_WORKSPACE: workspace }
    assert.throws(() => studioSettings(root, env), { code: 'invalid_workspace' })
    assert.throws(() => new SparkHarness({ cwd: workspace }), { code: 'invalid_workspace' })
    assert.throws(() => new SparkHarness({ processCwd: workspace }), { code: 'invalid_workspace' })
  }
})
