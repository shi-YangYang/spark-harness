import type { Context } from '@deepseek-ai/cordis'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import type {} from '@deepseek-ai/dsh-config-editor'
import { TeamError } from '../shared/team.ts'

/** The same fixed binding seeds a new profile and restores the user's choice to follow startup. */
export const launchModel = {
  id: 'agent-default-model', config: { provider: 'spark-model', model: parseEntryYaml('!!js process.env.DSH_SPARK_MODEL') },
}

export async function restoreLaunchModel(ctx: Context) {
  // saveSelection stores the resolved model id, which would pin today's desktop model across restarts.
  const editor = ctx.get('configEditor')
  const entry = editor?.entries().find(row => row.options.id === launchModel.id)
  if (!editor || !entry) throw new TeamError(409, 'api_selection_failed', '默认模型配置不可编辑，请检查模型设置')
  try {
    await editor.edit(entry, () => structuredClone(launchModel.config))
  } catch {
    throw new TeamError(409, 'api_selection_failed', '启动模型未能恢复，请刷新后重试')
  }
}
