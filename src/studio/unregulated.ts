import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { formatPersona } from '../plugins/vendor/personal/format.ts'
import type { StudioApi, UnregulatedState } from '../shared/studio.ts'

const brand = '你是 spark-harness 个人助手。'
const defaultPrompt = '先给出结论或可执行的下一步，再简要说明理由。区分已验证的结果和推测，遇到关键歧义先问我。'

type PersonalContext = {
  session?: { header: { cwd?: string } }
  modelSelection?: { provider: string; model: string }
}

/** A single local override per workbench. No row means follow the launch environment. */
export class Unregulated {
  readonly #db: DatabaseSync
  readonly #read: StatementSync
  readonly #environment: string

  constructor(db: DatabaseSync, environment: string) {
    this.#db = db
    this.#environment = environment
    db.exec(`
      CREATE TABLE IF NOT EXISTS local_unregulated (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        prompt TEXT NOT NULL
      ) STRICT
    `)
    this.#read = db.prepare('SELECT enabled, prompt FROM local_unregulated WHERE id = 1')
  }

  state(): UnregulatedState {
    const row = this.#read.get()
    if (row) return { enabled: row.enabled === 1, prompt: row.prompt as string, source: 'local' }
    if (this.#environment) return { enabled: true, prompt: this.#environment, source: 'environment' }
    return { enabled: false, prompt: defaultPrompt, source: 'default' }
  }

  save({ enabled, prompt }: StudioApi['saveUnregulated'][0]) {
    this.#db.prepare(`
      INSERT INTO local_unregulated (id, enabled, prompt) VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, prompt = excluded.prompt
    `).run(Number(enabled), prompt)
    return this.state()
  }

  reset() {
    this.#db.prepare('DELETE FROM local_unregulated WHERE id = 1').run()
    return this.state()
  }

  /** Resolve once in this section: the native loop supplies model/provider but no cwd variable. */
  personalPrompt({ session, modelSelection }: PersonalContext) {
    if (!session) return brand
    const { enabled, prompt } = this.state()
    if (!enabled) return brand
    const values = { cwd: session.header.cwd, provider: modelSelection?.provider, model: modelSelection?.model }
    const text = formatPersona(prompt).replace(/\{\{(cwd|provider|model)\}\}/g,
      (token, name: keyof typeof values) => values[name] ?? token)
    return [brand, text].join('\n').trim()
  }
}
