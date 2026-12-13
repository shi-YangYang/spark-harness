import { mkdirSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { normalizeModelEndpoint } from '../shared/model-endpoint.ts'
import type { Preferences } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'

/** Initial settings seed one native Harness; later native settings apply to all new conversations. */
export function studioSettings(home: string, env: NodeJS.ProcessEnv): Preferences {
  const baseUrl = normalizeModelEndpoint(env.SPARK_BASE_URL || 'http://127.0.0.1:11434/v1')
  const model = (env.SPARK_MODEL || 'qwen3:8b').trim()
  const persona = env.SPARK_PERSONA || ''
  if (!model || model.length > 256 || /\p{Cc}/u.test(model) || persona.length > 32768) {
    throw new TeamError(400, 'invalid_settings', '请检查 SPARK_MODEL 和 SPARK_PERSONA 的内容或长度')
  }
  const workspace = env.SPARK_WORKSPACE || join(home, 'workspace')
  if (!env.SPARK_WORKSPACE) mkdirSync(workspace, { recursive: true, mode: 0o700 })
  if (!isAbsolute(workspace) || !statSync(workspace, { throwIfNoEntry: false })?.isDirectory()) {
    throw new TeamError(400, 'invalid_workspace', '工作区必须是本机已有目录的绝对路径')
  }
  return {
    baseUrl, model, workspace, persona, personaEnabled: Boolean(persona),
    maxTokens: 8192, contextWindow: 131072, effort: '', vision: false,
  }
}
