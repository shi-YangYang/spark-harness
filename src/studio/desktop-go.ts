import { lstatSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { z } from 'zod'

// Read data only: Include leaves !!js as an expression node, never a string or executable.
// Parser errors may contain the source line, including a credential; never propagate them.
function document(file: string): unknown {
  try {
    const info = lstatSync(file)
    if (info.isFile() && info.size <= 2 * 1024 * 1024) return parseEntryYaml(readFileSync(file, 'utf8'))
  } catch { /* Missing or invalid local configuration is not an authenticated route. */ }
}

const selection = z.object({
  provider: z.literal('opencode-go'),
  model: z.string().regex(/^[a-zA-Z0-9._:/+-]{1,256}$/),
  reasoningEffort: z.enum(['low', 'high', 'max']).optional().catch(undefined),
})
const capabilities = z.object({
  maxTokens: z.int().positive(), contextWindow: z.int().positive(),
  input: z.array(z.string()),
})
const credentials = z.object({
  version: z.literal(1), refs: z.object({ OPENCODE_GO_API_KEY: z.string() }),
})

/** The desktop's endpoint, arbitrary references and other providers never participate in routing. */
export function desktopGo(home: string | undefined) {
  if (!home || !isAbsolute(home)) return
  const dir = join(home, '.dsh')
  const rows = document(join(dir, 'profiles', 'desktop', 'cordis.patch.yml'))
  if (!Array.isArray(rows)) return
  const choice = selection.safeParse(rows.findLast(row => row?.id === 'agent-default-model')?.config)
  if (!choice.success) return
  const route = rows.findLast(row => row?.config?.providers?.['opencode-go'])?.config.providers['opencode-go']
  if (route?.apiKeyEnv !== 'OPENCODE_GO_API_KEY') return
  const { model, reasoningEffort } = choice.data
  const models: unknown = route.models
  const match = Array.isArray(models) ? models.find(item => item?.id === model) : undefined
  const limits = capabilities.safeParse(match)
  return {
    model, reasoningEffort, limits: limits.data,
    readKey() {
      const values = credentials.safeParse(document(join(dir, '.credentials.yaml')))
      return values.data?.refs.OPENCODE_GO_API_KEY
    },
  }
}
