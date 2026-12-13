import { createHash } from 'node:crypto'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { formatPersona } from '../plugins/vendor/personal/format.ts'
import { transaction } from '../shared/database.ts'
import { personalRevisionInput, type StudioApi, type UnregulatedState } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'

export const personalBrand = '你是 spark-harness 个人助手。'
export const personalStyleVariable = 'spark_personal_style'
const defaultPrompt = '先给出结论或可执行的下一步，再简要说明理由。区分已验证的结果和推测，遇到关键歧义先问我。'

/** Only this placeholder, never the workbench's preference, belongs in a saved template. */
export function personalTemplate(prefix = personalBrand) {
  return prefix + '\n{{' + personalStyleVariable + '}}'
}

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

  #change(ifMatch: string | undefined, write: () => void) {
    return transaction(this.#db, () => {
      if (ifMatch && createHash('sha256').update(personalRevisionInput(this.state())).digest('hex') !== ifMatch) {
        throw new TeamError(409, 'preferences_changed', '个人偏好已在其他窗口更新')
      }
      write()
      return this.state()
    })
  }

  save({ enabled, prompt, ifMatch }: StudioApi['saveUnregulated'][0]) {
    return this.#change(ifMatch, () => {
      this.#db.prepare(`
        INSERT INTO local_unregulated (id, enabled, prompt) VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, prompt = excluded.prompt
      `).run(Number(enabled), prompt)
    })
  }

  reset({ ifMatch }: StudioApi['resetUnregulated'][0] = {}) {
    return this.#change(ifMatch, () => this.#db.prepare('DELETE FROM local_unregulated WHERE id = 1').run())
  }

  /** The registry inserts this value literally, without re-interpolating paths or user text. */
  personalStyle({ session, modelSelection }: PersonalContext) {
    if (!session) return ''
    const { enabled, prompt } = this.state()
    if (!enabled) return ''
    const values = { cwd: session.header.cwd, provider: modelSelection?.provider, model: modelSelection?.model }
    return formatPersona(prompt).replace(/\{\{(cwd|provider|model)\}\}/g,
      (token, name: keyof typeof values) => values[name] ?? token)
  }
}
