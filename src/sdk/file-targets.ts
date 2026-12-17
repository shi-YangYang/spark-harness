import { parsePatch } from '@deepseek-ai/dsh-fs-patch'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'

export const fileTools = new Set(['read', 'read_image', 'write', 'edit', 'apply_patch'])
export const searchTools = new Set(['glob', 'grep'])

/** Return the complete native operation, including both sides of every move.
 * A malformed path-bearing request is not an empty set of targets. */
export function fileTargets(exec: ToolExecution): string[] | undefined {
  const args = exec.arguments
  if (!args || typeof args !== 'object') return
  if (searchTools.has(exec.name)) {
    const path = 'path' in args ? args.path : '.'
    return typeof path === 'string' ? [path] : undefined
  }
  if (exec.name === 'apply_patch') {
    if (!('input' in args) || typeof args.input !== 'string') return
    return parsePatch(args.input).flatMap(op => op.kind === 'update' && op.moveTo ? [op.path, op.moveTo] : [op.path])
  }
  if ('file_path' in args && typeof args.file_path === 'string') return [args.file_path]
}
