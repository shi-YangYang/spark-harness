import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { kernelFileHashes, kernelIntact, scopedKernelRequire, verifiedKernelRequire } from '../src/kernel-contract.ts'

// Tiny independent fixture: only entry files and metadata, not a second 1.6 GB runtime.
function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'spark-kernel-contract-'))
  const root = join(folder, 'dist/kernel')
  symlinkSync(resolve('node_modules'), join(folder, 'node_modules'), 'dir')
  for (const file of Object.keys(kernelFileHashes(resolve('.')))) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    copyFileSync(resolve(file), join(root, file))
  }
  writeFileSync(join(root, 'kernel.json'), JSON.stringify({ dsh: '0.3.0-rc.1', unregulated: '1.2.0', files: kernelFileHashes(root) }))
  return { root, close: () => rmSync(folder, { recursive: true, force: true }) }
}

test('cache and runtime use the same required entrypoint and metadata contract', () => {
  const f = fixture()
  try {
    assert.equal(kernelIntact(f.root), true)
    const resolver = verifiedKernelRequire(f.root)
    const cli = resolver.resolve('@deepseek-ai/dsh/lib/bin.js')
    assert.match(cli, /dist[/\\]kernel[/\\]node_modules/)
    // The cached require resolver must also reject fallback if an entry disappears later.
    rmSync(join(f.root, 'node_modules/@deepseek-ai/dsh'), { recursive: true })
    // Node may cache the old resolution; either a missing file or outside-tree resolution must fail.
    assert.throws(() => resolver.resolve('@deepseek-ai/dsh/lib/bin.js'))
    assert.equal(kernelIntact(f.root), false)
    assert.throws(() => verifiedKernelRequire(f.root), /内核不完整/)
    // A fresh process reproduces the original parent-search case without Node's prior path cache.
    const fresh = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { createRequire } from 'node:module';
      import { kernelIntact, verifiedKernelRequire } from ${JSON.stringify(pathToFileURL(resolve('src/kernel-contract.ts')).href)};
      const root = ${JSON.stringify(f.root)};
      const native = createRequire(root + '/package.json').resolve('@deepseek-ai/dsh/lib/bin.js');
      let rejected = false;
      try { verifiedKernelRequire(root); } catch { rejected = true; }
      console.log(JSON.stringify({ native, intact: kernelIntact(root), rejected }));
    `], { encoding: 'utf8' })
    assert.equal(fresh.status, 0, fresh.stderr)
    const result = JSON.parse(fresh.stdout) as { native: string; intact: boolean; rejected: boolean }
    assert.ok(result.native.startsWith(resolve('node_modules')))
    assert.equal(result.intact, false)
    assert.equal(result.rejected, true)
  } finally { f.close() }
})

test('missing provider, changed metadata and external symlinks cannot be accepted as a built kernel', () => {
  for (const scenario of ['missing', 'changed', 'symlink']) {
    const f = fixture()
    try {
      const provider = scopedKernelRequire(f.root).resolve('@deepseek-ai/dsh-llm-pi-ai/provider')
      if (scenario === 'changed') {
        const metadata = join(f.root, 'node_modules/@deepseek-ai/dsh-llm-pi-ai/package.json')
        writeFileSync(metadata, readFileSync(metadata, 'utf8') + '\n')
      } else {
        rmSync(provider)
        if (scenario === 'symlink') symlinkSync(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-llm-pi-ai/provider'), provider)
      }
      assert.equal(kernelIntact(f.root), false, scenario)
      assert.throws(() => verifiedKernelRequire(f.root), /内核不完整/, scenario)
    } finally { f.close() }
  }
})
