import { env, stdin, stdout } from 'node:process'
import { json } from 'node:stream/consumers'

// gh api --paginate --slurp returns one array per page. The PR files API
// stops after 3,000 entries; never accept a partial list as a docs-only PR.
// Avoid Node 24's synchronous UTF-8 reader on large, unevenly chunked pipes.
const pages = await json(stdin)
const expected = Number(env.CHANGED_FILES || NaN)
if (!Array.isArray(pages) || !pages.every(Array.isArray) || expected > 3000) {
  throw new Error('无法完整读取 PR 文件列表，请检查响应或拆分超大 PR')
}
const files = pages.flat()
// A move out of a shared directory still changes that directory.
const paths = files.flatMap(file => file?.status === 'renamed' || file?.previous_filename !== undefined
  ? [file.previous_filename, file.filename] : [file?.filename])
if (files.length !== expected || paths.some(path => typeof path !== 'string' || !path) ||
    new Set(files.map(file => file.filename)).size !== expected) {
  throw new Error('PR 文件列表缺失或重复，无法核对测试变更')
}

function code(path) {
  return /^(?:src|web\/src|scripts)\/[\s\S]+\.(?:[cm]?[jt]sx?|css|html|nsi|sh|ps1|py)$/.test(path)
    || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)
}

const changed = paths.some(code)
const updated = files.some(file =>
  /^tests\/(?:[^/]+\.test|e2e\/.+\.spec)\.ts$/.test(file.filename)
  && file.status !== 'removed' && file.additions > 0 && /^\+[^\S\n]*\S/m.test(file.patch))

if (changed && !updated) {
  throw new Error('代码或工作流变更必须同步更新 tests/*.test.ts 或 tests/e2e/**/*.spec.ts 中的对应测试')
}

// Both gates apply to mixed changes. Only JVM test sources executed by
// :app:testDebugUnitTest count, not fixtures or on-device instrumentation.
function androidCode(path) {
  if (!path?.startsWith('android/') || /\/src\/(?:test|androidTest)\w*\//.test(path) || /\.md$/i.test(path)) return false
  return /^android\/(?:gradlew(?:\.bat)?|(?:.+\/)?src\/.+|.+\.(?:kt|kts|java|gradle|properties|jar|toml|pro))$/.test(path)
}

function addedStatement(line) {
  if (!line.startsWith('+')) return false
  const text = line.slice(1).trim()
  return /[\w\p{L}]/u.test(text) && !/^(?:[/*@]|package\b|import\b|(?:\w+\s+)*(?:class|interface|object)\b)/.test(text)
}

const androidChanged = paths.some(androidCode)
const androidTest = files.some(file =>
  /^android\/app\/src\/test(?:Debug)?\/(?:java|kotlin)\/(?:.+\/)?[^/]*Test\.(?:kt|java)$/.test(file.filename)
  && file.status !== 'removed' && file.additions > 0
  && file.patch?.split('\n').some(addedStatement))

if (androidChanged && !androidTest) {
  throw new Error('Android 代码、资源或构建变更必须同步更新对应的 JVM 单元测试')
}

function documentation(path) {
  return ['README.md', 'README.zh-CN.md', 'AGENTS.md', 'android/README.md'].includes(path)
    || /^(?:docs|specs|constitution|\.ai\/(?:decisions|prompts|rules|workflows))\/.+\.md$/.test(path)
    || /^docs\/.+\.(?:png|jpe?g|webp|gif|svg)$/.test(path)
}

function desktop(path) {
  return /^src\/desktop\/.+\.ts$/.test(path)
    || /^scripts\/workbench\/desktop\/.+\.cjs$/.test(path)
    || path === 'web/src/plugin.tsx'
    || /^web\/src\/(?:brand|entry|friends|settings|usage)\/.+\.(?:tsx?|css|html)$/.test(path)
    || /^tests\/(?:desktop|desktop-windows|packaged-desktop|friend-address|friend-tool-progress)\.test\.ts$/.test(path)
    || /^tests\/e2e\/(?:appearance|console|inbox|model-api|team-directory|team-login|workspace)\.spec\.ts$/.test(path)
}

// Only known paths can opt out. An empty diff cannot establish a scope.
const changes = paths.filter(path => !documentation(path))
let mode = 'full'
if (paths.length && !changes.length) mode = 'docs'
else if (changes.length && changes.every(desktop)) mode = 'desktop'
stdout.write(`mode=${mode}\n`)
