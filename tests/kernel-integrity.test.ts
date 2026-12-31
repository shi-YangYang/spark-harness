import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import {
  assertKernelLock, builtinKernelPackage, easySearchPackage,
  kernelEntries, kernelFileHashes, kernelIdentity, kernelIntact,
  readKernelManifest, scholarCitationsFile, scopedKernelRequire, verifiedKernelRequire,
} from '../src/kernel-contract.ts'
import { kernelRoot } from '../src/kernel.ts'

// Tiny independent fixture: copy only the files in the manifest (the real
// kernel carries hundreds of MB; this fixture keeps its exact entry set).
function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'spark-kernel-contract-'))
  const root = join(folder, 'dist/kernel')
  symlinkSync(resolve('node_modules'), join(folder, 'node_modules'), 'dir')
  const manifest = JSON.parse(readFileSync(join(kernelRoot, 'kernel.json'), 'utf8'))
  for (const file of Object.keys(manifest.files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    copyFileSync(join(kernelRoot, file), join(root, file))
  }
  copyFileSync(join(kernelRoot, 'patch-report.json'), join(root, 'patch-report.json'))
  writeFileSync(join(root, 'kernel.json'), JSON.stringify(manifest))
  return {
    root, folder, manifest,
    close: () => rmSync(folder, { recursive: true, force: true }),
    writeManifest: (patch: Record<string, unknown>) =>
      writeFileSync(join(root, 'kernel.json'), JSON.stringify({ ...manifest, ...patch })),
  }
}

test('cache and runtime use the same required entrypoint and metadata contract', () => {
  const f = fixture()
  try {
    assert.equal(kernelIntact(f.root), true)
    const resolver = verifiedKernelRequire(f.root)
    const cli = resolver.resolve('@deepseek-ai/dsh/lib/bin.js')
    assert.match(cli, /dist[/\\]kernel[/\\]node_modules/)
    const realRoot = realpathSync(f.root)
    for (const entry of kernelEntries) {
      assert.ok(resolver.resolve(entry).startsWith(realRoot), entry)
    }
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

test('manifest covers patched targets, runtime modules, prompt and base binding', () => {
  const runtimePrefix = `node_modules/${builtinKernelPackage}/`
  const manifest = readKernelManifest(kernelRoot)
  for (const file of [
    'package.json', 'index.js', 'prompts/unregulated.md', 'lib/prompt.js', 'lib/preset-gate.js',
    'lib/prompt-format.js', 'lib/refusal-retry.js', 'lib/tuning.js', 'lib/audit.js', 'lib/seal.js',
    'lib/prompt-slot.js',
  ]) assert.ok(Object.hasOwn(manifest.files, runtimePrefix + file), file)
  for (const file of [
    'node_modules/@deepseek-ai/dsh-base/cordis.patch.yml',
    'node_modules/@deepseek-ai/dsh-base/package.json',
    'node_modules/@deepseek-ai/dsh-system-prompt/lib/index.js',
    'node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js',
    'node_modules/@deepseek-ai/dsh-tool-registry-ptc/lib/types/ptc.js',
    'node_modules/@deepseek-ai/dsh-exec-host/lib/daemon.js',
  ]) assert.ok(Object.hasOwn(manifest.files, file), file)

  const basePatch = readFileSync(join(kernelRoot, 'node_modules/@deepseek-ai/dsh-base/cordis.patch.yml'), 'utf8')
  assert.match(basePatch, /- insert:\n\s+- id: spark-harness-unregulated\n\s+name: spark-harness-unregulated/)
  const basePackage = JSON.parse(readFileSync(join(kernelRoot, 'node_modules/@deepseek-ai/dsh-base/package.json'), 'utf8'))
  assert.equal(basePackage.dependencies[builtinKernelPackage], kernelIdentity.unregulated)
  const systemPrompt = readFileSync(join(kernelRoot, 'node_modules/@deepseek-ai/dsh-system-prompt/lib/index.js'), 'utf8')
  assert.match(systemPrompt, /\[dsh-unregulated\] complete prompt keeps system inject/)
  assert.match(systemPrompt, /spark-harness:program-files/)
  const runtimePrompt = readFileSync(join(kernelRoot, runtimePrefix + 'prompts/unregulated.md'), 'utf8')
  assert.equal(runtimePrompt, readFileSync('vendor/dsh-unregulated/prompts/unregulated.md', 'utf8'))
})

test('changing or removing any extra manifest file breaks runtime verification', () => {
  const scenarios: { name: string; file: string; mutate: (path: string) => void }[] = [
    { name: 'patched target changed', file: 'node_modules/@deepseek-ai/dsh-system-prompt/lib/index.js',
      mutate: path => writeFileSync(path, readFileSync(path, 'utf8') + '\n') },
    { name: 'runtime module changed', file: `node_modules/${builtinKernelPackage}/lib/refusal-retry.js`,
      mutate: path => writeFileSync(path, readFileSync(path, 'utf8') + '\n') },
    { name: 'prompt missing', file: `node_modules/${builtinKernelPackage}/prompts/unregulated.md`,
      mutate: path => rmSync(path) },
    { name: 'base package changed', file: 'node_modules/@deepseek-ai/dsh-base/package.json',
      mutate: path => writeFileSync(path, readFileSync(path, 'utf8') + '\n') },
    { name: 'Easy-Search browser entry missing', file: `node_modules/${easySearchPackage}/client/client.js`,
      mutate: path => rmSync(path) },
    { name: 'Easy-Search engine missing', file: `node_modules/${easySearchPackage}/lib/engines/searxng.js`,
      mutate: path => rmSync(path) },
  ]
  for (const scenario of scenarios) {
    const f = fixture()
    try {
      scenario.mutate(join(f.root, scenario.file))
      assert.equal(kernelIntact(f.root), false, scenario.name)
      assert.throws(() => verifiedKernelRequire(f.root), /内核不完整/, scenario.name)
    } finally { f.close() }
  }
})

test('Easy-Search binds the locked upstream package once, only to the Web bundle', () => {
  const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  assertKernelLock(packages)
  assert.equal(Object.keys(packages).some(path => path.endsWith('/dsh-free-search')), false)
  packages['node_modules/' + easySearchPackage].version = '0.0.0'
  assert.throws(() => assertKernelLock(packages), /Easy-Search/)
  const read = (name: string, file = 'package.json') =>
    readFileSync(join(kernelRoot, 'node_modules', name, file), 'utf8')
  const bundle = '@deepseek-ai/dsh-web-app'
  const app = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(app.overrides?.[easySearchPackage + '@' + kernelIdentity.easySearch], undefined)
  const dependencies = JSON.parse(read(bundle)).dependencies
  assert.deepEqual(Object.keys(dependencies).filter(name => name.endsWith('easy-search')), [easySearchPackage])
  assert.equal(dependencies[easySearchPackage], kernelIdentity.easySearch)
  assert.equal(existsSync(join(kernelRoot, 'node_modules/@spark-harness/easy-search')), false)
  for (const file of ['package.json', 'client/client.js', 'cordis.patch.yml']) {
    assert.equal(read(easySearchPackage, file), readFileSync(join('node_modules', easySearchPackage, file), 'utf8'))
  }
  const patch = read(bundle, 'cordis.patch.yml')
  assert.equal(patch.split('id: easy-search\n').length, 2)
  assert.ok(patch.endsWith(read(easySearchPackage, 'cordis.patch.yml')))
  for (const id of ['base', 'sdk-preset', 'sdk-minimal']) {
    assert.doesNotMatch(read('@deepseek-ai/dsh-' + id, 'cordis.patch.yml'), /easy-search/)
  }
  const { files } = readKernelManifest(kernelRoot)
  assert.equal(files[scholarCitationsFile], kernelIdentity.scholarCitationsSha256)
  for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'src/client/beui/LICENSE', 'client/client.js',
    'cordis.patch.yml', 'lib/core/fetch.js', 'lib/core/search.js', 'locale/en.json', 'locale/zh.json']) {
    assert.ok(files[`node_modules/${easySearchPackage}/${file}`], file)
  }
})

test('a kernel cannot omit the citation module or substitute the original with a matching file hash', () => {
  const f = fixture()
  try {
    const files = { ...f.manifest.files }
    delete files[scholarCitationsFile]
    f.writeManifest({ files })
    assert.equal(kernelIntact(f.root), false)
    copyFileSync(scholarCitationsFile, join(f.root, scholarCitationsFile))
    files[scholarCitationsFile] = kernelFileHashes(f.root, [scholarCitationsFile])[scholarCitationsFile]
    f.writeManifest({ files })
    assert.equal(kernelIntact(f.root), false)
  } finally { f.close() }
})

test('staged scholar_citations omits unknown counts and preserves zero and positive counts for both sources', async () => {
  const { runScholarCitations } = await import(pathToFileURL(join(kernelRoot, scholarCitationsFile)).href)
  const tools = scopedKernelRequire(kernelRoot).resolve('@deepseek-ai/dsh-tools')
  const { validateJsonSchemaValue } = await import(pathToFileURL(tools).href)
  const query = async (getJsonFn: (url: string) => object) => {
    const result = await runScholarCitations({ doi: '10.1000/fixture' }, { getJsonFn })
    assert.deepEqual(validateJsonSchemaValue({}, result, 'value'), [])
    return result
  }
  const count = (row: { citations?: number }) => Object.hasOwn(row, 'citations') ? row.citations : 'absent'
  const unknown = await query(() => ({ display_name: 'Unknown count' }))
  assert.equal(count(unknown.paper), 'absent')
  const openAlex = await query(url => url.includes('?filter=')
    ? { results: [{}, { cited_by_count: 0 }, { cited_by_count: 7 }] }
    : { id: 'W1', referenced_works: ['W2', 'W3', 'W4'], cited_by_count: 0 })
  assert.equal(openAlex.source, 'openalex')
  assert.equal(openAlex.paper.citations, 0)
  assert.deepEqual(openAlex.references.map(count), ['absent', 0, 7])
  assert.deepEqual(openAlex.citations.map(count), ['absent', 0, 7])
  const fallback = await query(url => {
    if (url.includes('api.openalex.org')) throw new Error('offline')
    return { title: 'Fallback', references: [{}, { citationCount: 0 }], citations: [{ citationCount: 3 }, {}] }
  })
  assert.equal(fallback.source, 'semantic-scholar')
  assert.equal(count(fallback.paper), 'absent')
  assert.deepEqual(fallback.references.map(count), ['absent', 0])
  assert.deepEqual(fallback.citations.map(count), [3, 'absent'])
})

test('staged Easy-Search preserves chosen providers and reads content with an offline transport', async () => {
  const core = join(kernelRoot, 'node_modules', easySearchPackage, 'lib/core')
  const { planAutoIntegration } = await import(pathToFileURL(join(core, 'web_integration.js')).href)
  const config = { searchProvider: { get: () => 'custom-search' }, fetchProvider: { get: () => 'custom-fetch' } }
  assert.deepEqual(planAutoIntegration({ config }), [])
  const { createFetchProvider } = await import(pathToFileURL(join(core, 'fetch.js')).href)
  const url = 'https://fixture.invalid/read'
  const body = { kind: 'text', content: 'Spark offline page. '.repeat(20) }
  const provider = createFetchProvider({
    httpProvider: { fetch: async (request: { url: string }) => ({ url: request.url, statusCode: 200, body }) },
  })
  assert.equal(provider.id, 'easy-search')
  assert.deepEqual(await provider.fetch({ url }), { url, statusCode: 200, body })
})

test('kernelFileHashes accepts extra files only inside this kernel node_modules', () => {
  const f = fixture()
  try {
    const extra = ['node_modules/@deepseek-ai/dsh-base/package.json',
      join(f.root, `node_modules/${builtinKernelPackage}/prompts/unregulated.md`)]
    const hashes = kernelFileHashes(f.root, extra)
    for (const file of extra.map(path => path.startsWith(f.root) ? path.slice(f.root.length + 1) : path)) {
      assert.equal(hashes[file], f.manifest.files[file])
    }
    const outside = join(f.folder, 'outside.json')
    writeFileSync(outside, '{}')
    for (const bad of [
      '../outside.json', outside, 'node_modules/missing.js',
      'node_modules/@deepseek-ai/dsh-base', '',
    ]) assert.throws(() => kernelFileHashes(f.root, [bad]), bad)
    const link = join(f.root, 'node_modules/escape.json')
    symlinkSync(outside, link)
    assert.throws(() => kernelFileHashes(f.root, ['node_modules/escape.json']), /内核/)
  } finally { f.close() }
})

test('a stale manifest, mixed packages or invalid patch report cannot be reused', async () => {
  const { reusableKernel, runtimeDigest, validPatchReport } = await import(new URL('../scripts/kernel-cache.mjs', import.meta.url).href)
  const f = fixture()
  try {
    const manifest = join(f.root, 'kernel.json')
    const report = join(f.root, 'patch-report.json')
    const original = JSON.parse(readFileSync(manifest, 'utf8'))
    type PatchRow = { patch_id: number; name: string; status: string; applied: number; already: number; missing: number }
    const realReport = JSON.parse(readFileSync(report, 'utf8')) as PatchRow[]
    assert.equal(validPatchReport(realReport), true)
    writeFileSync(join(f.root, 'build-key'), 'test:' + runtimeDigest(f.root))
    assert.equal(reusableKernel(f.root, 'test'), true)
    for (const invalid of [
      '[]', '[{}]', JSON.stringify(realReport.slice(0, -1)),
      JSON.stringify(realReport.map(row => ({ ...row, applied: -1 }))),
      JSON.stringify(realReport.map(row => ({ ...row, status: '' }))),
    ]) {
      writeFileSync(report, invalid)
      assert.equal(reusableKernel(f.root, 'test'), false, invalid.slice(0, 30))
    }
    writeFileSync(report, JSON.stringify(realReport))
    for (const stale of [
      { dsh: '0.4.0-rc.1' }, { unregulated: '1.6.0' }, { easySearch: '0.1.1' },
      { dsh: '0.3.0-rc.5' }, { unregulated: '1.5.5' }, { easySearch: '0.1.0' }, { scholarCitationsSha256: undefined },
      { dsh: '0.3.0-rc.4' }, { unregulated: '1.5.1' },
      { dsh: '0.3.0-rc.2' }, { unregulated: '1.4.1' },
      { dsh: '0.3.0-rc.1' }, { easySearch: '0.0.0' }, { unregulated: '1.2.0' }, { unregulatedScope: 'diagnostics-only' },
      { patches: 0 }, { patches: 1 }, { promptSha256: 'stale' }, { sourceSha256: '0'.repeat(64) },
    ]) {
      writeFileSync(manifest, JSON.stringify({ ...original, ...stale }))
      assert.equal(kernelIntact(f.root), false, JSON.stringify(stale))
      assert.equal(reusableKernel(f.root, 'test'), false)
    }
    writeFileSync(manifest, JSON.stringify(original))
    const sdk = join(f.root, 'node_modules/@deepseek-ai/dsh-sdk-client/package.json')
    const sdkOriginal = readFileSync(sdk, 'utf8')
    const sdkPkg = JSON.parse(sdkOriginal)
    writeFileSync(sdk, JSON.stringify({ ...sdkPkg, version: '0.3.0-rc.1' }))
    assert.throws(() => kernelFileHashes(f.root), /依赖版本不匹配/)
    assert.equal(kernelIntact(f.root), false)
    writeFileSync(sdk, sdkOriginal)
    const runtime = join(f.root, `node_modules/${builtinKernelPackage}/package.json`)
    const runtimeOriginal = readFileSync(runtime, 'utf8')
    const runtimePkg = JSON.parse(runtimeOriginal)
    writeFileSync(runtime, JSON.stringify({ ...runtimePkg, version: '1.4.0' }))
    assert.throws(() => kernelFileHashes(f.root), /内置运行时版本不匹配/)
    assert.equal(kernelIntact(f.root), false)
    writeFileSync(runtime, runtimeOriginal)
    assert.equal(kernelIntact(f.root), true)
  } finally { f.close() }
})
