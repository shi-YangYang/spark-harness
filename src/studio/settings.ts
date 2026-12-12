import { mkdirSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { Preferences } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'

function normalizeEndpoint(value: string) {
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.hash || url.search ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' &&
        ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw new TeamError(400, 'invalid_model_url', '远程模型请使用 HTTPS，地址不能包含凭据、查询参数或片段')
  }
  return url.href.replace(/\/+$/, '')
}

const preferences = z.strictObject({
  baseUrl: z.string().trim().min(1).max(2048),
  model: z.string().trim().min(1).max(256).regex(/^[^\p{Cc}]+$/u),
  workspace: z.string().min(1).max(4096),
  persona: z.string().max(32768),
  personaEnabled: z.boolean(),
  maxTokens: z.int().positive().max(2_000_000),
  contextWindow: z.int().min(512).max(10_000_000),
  effort: z.enum(['', 'low', 'medium', 'high']),
  vision: z.boolean()
})

export function requireWorkspace(path: string) {
  if (!isAbsolute(path) || path.includes('\0') || !statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
    throw new TeamError(400, 'invalid_workspace', '工作区必须是本机已有目录的绝对路径')
  }
}

function checked(value: unknown) {
  const parsed = preferences.safeParse(value)
  if (!parsed.success || parsed.data.contextWindow <= parsed.data.maxTokens) {
    throw new TeamError(400, 'invalid_settings', '请检查模型设置，输出上限必须小于上下文长度')
  }
  return { ...parsed.data, baseUrl: normalizeEndpoint(parsed.data.baseUrl) }
}

/** The model key is never written to preferences; it belongs to one endpoint and one process. */
export class Settings {
  readonly #db: DatabaseSync
  #preferences: Preferences
  #key: string

  constructor(db: DatabaseSync, home: string, env: NodeJS.ProcessEnv) {
    this.#db = db
    db.exec('CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL) STRICT')
    const row = db.prepare('SELECT value FROM settings WHERE id=1').get()
    const baseUrl = normalizeEndpoint(env.SPARK_BASE_URL || 'http://127.0.0.1:11434/v1')
    const workspace = env.SPARK_WORKSPACE || join(home, 'workspace')
    if (!env.SPARK_WORKSPACE && !row) mkdirSync(workspace, { recursive: true, mode: 0o700 })
    this.#preferences = checked(row ? JSON.parse(String(row.value)) : {
      baseUrl, workspace, model: env.SPARK_MODEL || 'qwen3:8b',
      maxTokens: 8192, contextWindow: 131072, effort: '', vision: false, persona: '', personaEnabled: false,
    })
    if (!row) requireWorkspace(workspace)
    this.#key = this.#preferences.baseUrl === baseUrl ? env.SPARK_API_KEY ?? '' : ''
  }

  get preferences() { return this.#preferences }
  get key() { return this.#key }

  save(input: unknown) {
    const { apiKey, ...rest } = z.looseObject({
      apiKey: z.string().trim().max(8192).regex(/^[\x21-\x7e]*$/).optional(),
    }).parse(input)
    const next = checked(rest)
    requireWorkspace(next.workspace)
    const key = apiKey ?? (this.#preferences.baseUrl === next.baseUrl ? this.#key : '')
    this.#db.prepare('INSERT OR REPLACE INTO settings (id, value) VALUES (1, ?)').run(JSON.stringify(next))
    this.#preferences = next
    this.#key = key
  }
}
