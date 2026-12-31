import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { kernelEntries, kernelIdentity, readKernelManifest } from '../src/kernel-contract.ts'
import { kernelRequire, kernelRoot } from '../src/kernel.ts'

const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

test('the vendored kernel runtime matches SOURCE.json and the built kernel pins it', async () => {
  const directory = 'vendor/dsh-unregulated'
  const sourcePath = join(directory, 'SOURCE.json')
  const source = JSON.parse(readFileSync(sourcePath, 'utf8'))
  assert.equal(source.version, '1.6.1')
  assert.equal(source.scope, 'kernel-runtime')
  assert.equal(source.commit, '7bf4f1ad05632698c4b2ad830342d72e6384c574')
  assert.equal(source.derived['package.json'].upstreamSha256,
    '06e80dfbd6dd72a8743a3e4f46a56c78b1686154a2d6841cc82f52474ed9e99f')
  assert.equal(source.derived['lib/host/core.js'].upstreamSha256,
    '1a13d37b3e83eadeea4661c878879f6d3626d549e23c79adbaf5b655adb5215f')
  assert.match(source.derived['lib/refusal-retry.js'].change, /textOf/)
  for (const file of [
    'LICENSE', 'package.json', 'lib/diagnostics.js', 'lib/prompt.js', 'lib/preset-gate.js',
    'lib/seal.js', 'lib/prompt-slot.js', 'lib/tuning.js', 'lib/audit.js', 'lib/refusal-retry.js',
    'lib/prompt-format.js', 'lib/host-compat.js', 'lib/host/core.js', 'prompts/unregulated.md',
    'tests/diagnostics.test.mjs', 'tests/refusal-retry.test.mjs', 'tests/host-compat.test.mjs',
    'tests/patch-table.test.mjs',
  ]) assert.ok(Object.hasOwn(source.files, file), file)
  for (const [file, hash] of Object.entries(source.files)) {
    assert.equal(digest(readFileSync(join(directory, file))), hash, file)
    assert.equal(digest(readFileSync(join('dist', directory, file))), hash, file)
  }
  const runtime = readKernelManifest(kernelRoot)
  assert.equal(runtime.dsh, '0.4.0-rc.2')
  assert.equal(runtime.easySearch, '0.1.2')
  assert.equal(runtime.unregulated, source.version)
  assert.equal(runtime.unregulatedScope, source.scope)
  assert.equal(runtime.unregulatedCommit, source.commit)
  assert.equal(runtime.sourceSha256, digest(readFileSync(sourcePath)))
  const { escapeDshInterpolation, peelChatmlEnvelope } = await import(
    pathToFileURL(resolve('vendor/dsh-unregulated/lib/prompt-format.js')).href
  ) as { escapeDshInterpolation(text: string): string; peelChatmlEnvelope(text: string): string }
  const prompt = readFileSync(join(directory, 'prompts/unregulated.md'), 'utf8')
  assert.equal(runtime.promptSha256, digest(escapeDshInterpolation(peelChatmlEnvelope(prompt))))
  assert.equal(runtime.patches, 82)
  const report = JSON.parse(readFileSync(join(kernelRoot, 'patch-report.json'), 'utf8')) as { status: string }[]
  assert.equal(report.length, kernelIdentity.patches)
  assert.equal(report.filter(row => row.status === 'applied').length > 0, true)
  const resolver = kernelRequire()
  for (const entry of kernelEntries) {
    const path = resolver.resolve(entry)
    assert.ok(path.startsWith(kernelRoot), entry)
    const key = path.slice(kernelRoot.length + 1).replaceAll('\\', '/')
    assert.equal(runtime.files[key], digest(readFileSync(path)), entry)
  }
  const runtimePrefix = 'node_modules/spark-harness-unregulated/'
  assert.equal(
    digest(readFileSync(join(kernelRoot, runtimePrefix + 'prompts/unregulated.md'))),
    digest(readFileSync(join(directory, 'prompts/unregulated.md'))),
  )
  assert.ok(!existsSync('src/studio/unregulated/service.ts'))
})
