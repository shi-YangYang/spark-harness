import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { kernelRequire, kernelRoot } from '../src/kernel.ts'

test('the complete 1.2.0 source and built core are present and independently addressable', () => {
  const source = JSON.parse(readFileSync('vendor/dsh-unregulated/SOURCE.json', 'utf8')) as { version: string; files: Record<string,string> }
  assert.equal(source.version, '1.2.0')
  for (const [file, hash] of Object.entries(source.files)) assert.equal(createHash('sha256').update(readFileSync(join('vendor/dsh-unregulated',file))).digest('hex'), hash, file)
  const resolver = kernelRequire()
  assert.ok(resolver.resolve('@deepseek-ai/dsh/lib/bin.js').startsWith(kernelRoot))
  const prompt = readFileSync(resolver.resolve('@deepseek-ai/dsh-system-prompt'), 'utf8')
  assert.match(prompt, /spark: built-in core prompt/)
  assert.ok(!existsSync('src/studio/unregulated/service.ts'))
  const report = JSON.parse(readFileSync(join(kernelRoot,'patch-report.json'),'utf8')) as {status:string}[]
  assert.equal(report.length, 82)
  assert.ok(report.every(r=>['applied','already','missing_file','skipped','na','off'].includes(r.status)))
})
