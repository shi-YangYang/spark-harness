import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../shared/database.ts'
import type { Entry, PersonalSession, StudioApi } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'

export type SessionRecord = PersonalSession & { initialized: number }

/** Local display transcript; the SDK, not this table, owns resumable model and tool history. */
export class History {
  readonly #db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.#db = db
    db.exec(`
      CREATE TABLE IF NOT EXISTS personal_sessions (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace TEXT NOT NULL,
        updatedAt INTEGER NOT NULL, initialized INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS personal_entries (
        id INTEGER PRIMARY KEY, sessionId TEXT NOT NULL REFERENCES personal_sessions,
        role TEXT NOT NULL CHECK(role IN ('user','assistant','error')), text TEXT NOT NULL,
        image TEXT, time INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS personal_history ON personal_entries(sessionId, id);
      CREATE INDEX IF NOT EXISTS personal_recent ON personal_sessions(updatedAt DESC);
    `)
  }

  sessions() {
    return this.#db.prepare('SELECT id, title, workspace, updatedAt FROM personal_sessions ORDER BY updatedAt DESC, rowid DESC')
      .all() as PersonalSession[]
  }

  get(id: string) {
    const session = this.#db.prepare('SELECT * FROM personal_sessions WHERE id = ?').get(id)
    if (!session) throw new TeamError(404, 'session_missing', '未找到该会话')
    return session as SessionRecord
  }

  entries(id: string): Entry[] {
    this.get(id)
    const rows = this.#db.prepare('SELECT id, role, text, image, time FROM personal_entries WHERE sessionId = ? ORDER BY id')
      .all(id)
    return rows.map(({ image, ...entry }) => ({
      ...entry as Omit<Entry, 'image'>,
      ...(image ? { image: JSON.parse(String(image)) } : {}),
    }))
  }

  begin(input: StudioApi['run'][0], workspace: string) {
    const id = input.sessionId ?? randomUUID()
    const time = Date.now()
    return transaction(this.#db, () => {
      if (!input.sessionId) {
        const title = [...input.text.trim().replace(/\s+/g, ' ')].slice(0, 40).join('') || '图片对话'
        this.#db.prepare('INSERT INTO personal_sessions (id, title, workspace, updatedAt) VALUES (?, ?, ?, ?)')
          .run(id, title, workspace, time)
      } else {
        this.#db.prepare('UPDATE personal_sessions SET updatedAt = ? WHERE id = ?').run(time, id)
      }
      this.#db.prepare("INSERT INTO personal_entries (sessionId, role, text, image, time) VALUES (?, 'user', ?, ?, ?)")
        .run(id, input.text, input.image ? JSON.stringify(input.image) : null, time)
      return this.get(id)
    })
  }

  initialized(id: string) {
    this.#db.prepare('UPDATE personal_sessions SET initialized = 1 WHERE id = ?').run(id)
  }

  finish(id: string, role: 'assistant' | 'error', text: string) {
    const time = Date.now()
    transaction(this.#db, () => {
      this.#db.prepare('INSERT INTO personal_entries (sessionId, role, text, time) VALUES (?, ?, ?, ?)')
        .run(id, role, text, time)
      this.#db.prepare('UPDATE personal_sessions SET updatedAt = ? WHERE id = ?').run(time, id)
    })
  }
}
