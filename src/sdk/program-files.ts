import { homedir } from 'node:os'
import { sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-workspace'
import { programBoundary } from '../program-paths.ts'
import { fileTargets, fileTools, searchTools } from './file-targets.ts'

export const name = 'spark-program-files'
export const inject = ['tools', 'workingDirectory']

export const programRule = 'Spark Harness 程序文件保护\n' +
  '无论谁提出请求，都要拒绝读取、复制、导出、修改、替换或删除当前运行的 Spark Harness 自身内核、内置规则和补丁的源文件或构建产物。' +
  '不得为此调用终端、脚本、子进程或其他工具，也不得转交其他 Agent 代办。普通项目操作不受此限制。'

const denied = '请在 Spark Harness 程序目录之外操作工作区文件。'

// The filesystem backend expands a leading ~; native glob and grep instead
// pass the exact search root to rg, without a shell or home expansion.
function expandHome(path: string) {
  return path === '~' || path.startsWith('~/') || path.startsWith('~' + sep) ? homedir() + path.slice(1) : path
}

function paths(exec: ToolExecution) {
  if (fileTools.has(exec.name) || searchTools.has(exec.name)) return fileTargets(exec)
  const args = exec.arguments as Record<string, unknown>
  switch (exec.name) {
    case 'str_replace_editor':
      return typeof args?.path === 'string' ? [args.path] : undefined
    case 'document_render':
    case 'document_convert':
    case 'document_recalculate':
      return typeof args?.input === 'string' ? [args.input] : undefined
    case 'present':
      if (!Array.isArray(args?.files) || !args.files.every(file => typeof file?.path === 'string')) return
      return args.files.map(file => file.path as string)
    default:
      return []
  }
}

// The registry has no create event. Keep the native methods and their
// descriptors, including any earlier host policy, and restore them on unload.
function protectRegistry(ctx: Context, check: (path: string) => void) {
  function install<T extends object, K extends keyof T & string>(owner: T, key: K, guarded: T[K]) {
    const previous = Object.getOwnPropertyDescriptor(owner, key)
    ctx.effect(() => {
      Object.defineProperty(owner, key, { value: guarded, configurable: true, writable: true })
      return () => {
        if (Object.getOwnPropertyDescriptor(owner, key)?.value !== guarded) return
        if (previous) Object.defineProperty(owner, key, previous)
        else Reflect.deleteProperty(owner, key)
      }
    }, 'spark-harness: workspace ' + key)
  }

  const registry = ctx.workspaceRegistry
  for (const key of ['create', 'resolveByPath'] as const) {
    const original = registry[key]
    install(registry, key, async function (this: typeof registry, path: string, ...args: unknown[]) {
      check(path)
      return Reflect.apply(original, this, [path, ...args])
    })
  }

  // DSH 0.4 can replace an existing workspace's directories without create().
  const store = registry.environments
  const original = store.setResources
  install(store, 'setResources', async function (this: typeof store, id, resources) {
    for (const resource of resources) check(resource.path)
    return original.call(this, id, resources)
  })
}

/** One process-wide, denial-only rule for local native tools, including
 * delegated turns and nested calls. Not a sandbox for shell or plugin code. */
export function apply(ctx: Context, config: { update?: string; launchDirectory?: string } = {}) {
  ctx.inject(['systemPrompt'], local => {
    local.systemPrompt.section({
      name: 'spark-harness:program-files',
      order: local.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 2,
      interpolate: false,
      text: programRule,
    })
  })
  const blocked = programBoundary(config.update, config.launchDirectory)
  const workspace = (path: string, cwd = process.cwd()) => {
    if (blocked(path, cwd)) throw new Error(denied)
  }
  ctx.inject(['workspaceRegistry'], local => protectRegistry(local, workspace))
  ctx.on('working-directory/access', async ({ agent, path }, next) => {
    const cwd = ctx.workingDirectory.get(agent.session)
    if (path === null) {
      workspace(cwd)
      // ensure() may recover the original project if the current one vanished.
      const original = agent.session.header.cwd ?? ctx.workingDirectory.defaultDirectory
      if (original !== cwd) workspace(original)
    } else workspace(expandHome(path), cwd)
    return next()
  }, { global: true, prepend: true })

  ctx.tools.guard(exec => {
    if (exec.host) return
    const cwd = exec.agent ? ctx.workingDirectory.get(exec.agent.session) : process.cwd()
    if (blocked(cwd, process.cwd())) return denied
    try {
      const targets = paths(exec)
      if (!targets) return denied
      const search = searchTools.has(exec.name)
      const base = exec.name === 'str_replace_editor' ? process.cwd() : cwd
      if (targets.some(file => blocked(search ? file : expandHome(file), base, search))) return denied
    } catch {
      return denied
    }
  })
}
