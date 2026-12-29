import type { DatabaseSync } from 'node:sqlite'
import type { InstallerTarget } from './desktop-files.ts'

export type ReleaseAction = 'draft-create' | 'draft-edit' | 'draft-replace' | 'draft-delete' |
  'publish' | 'withdraw' | 'edit' | 'delete' | 'installer-publish' | 'installer-withdraw'
type AccountAction = 'create' | 'disable' | 'enable' | 'reset-password' | 'dingtalk-create'
type LoginAction = 'configure' | 'enable' | 'disable' | 'rotate' | 'clear'
type Operation =
  | { category: 'release'; action: ReleaseAction }
  | { category: 'account'; action: AccountAction }
  | { category: 'login'; action: LoginAction }
  | { category: 'official'; action: 'configure' | 'rotate' }

export type AuditEntry = Operation & {
  seq: number; at: number; target: string; version: string | null; previousId: string | null; platform: InstallerTarget | null
}
export type AuditPage = { page: number; limit: number; total: number; items: AuditEntry[] }

// Called inside the corresponding business transaction. Never retain request bodies or credentials.
export class AdminAudit {
  readonly #db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.#db = db
    db.exec(`
      CREATE TABLE IF NOT EXISTS admin_audit (
        seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, category TEXT NOT NULL, action TEXT NOT NULL,
        target TEXT NOT NULL, version TEXT, previousId TEXT, platform TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS admin_audit_category ON admin_audit(category, seq);
    `)
    if (!db.prepare("SELECT 1 FROM pragma_table_info('admin_audit') WHERE name = 'platform'").get()) {
      db.exec('ALTER TABLE admin_audit ADD COLUMN platform TEXT')
    }
  }

  #record(operation: Operation, target: string, version: string | null = null, previousId: string | null = null,
    platform: InstallerTarget | null = null) {
    this.#db.prepare(`
      INSERT INTO admin_audit (at, category, action, target, version, previousId, platform) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(Date.now(), operation.category, operation.action, target, version, previousId, platform)
  }

  release(action: ReleaseAction, id: string, version: string, previousId?: string, platform?: InstallerTarget) {
    this.#record({ category: 'release', action }, id, version, previousId, platform)
  }

  account(action: AccountAction, handle: string) {
    this.#record({ category: 'account', action }, handle)
  }

  login(action: LoginAction) {
    this.#record({ category: 'login', action }, 'dingtalk')
  }

  official(action: 'configure' | 'rotate') {
    this.#record({ category: 'official', action }, 'opencode-go')
  }

  list({ category, page, limit }: {
    category: Operation['category'] | 'all'; page: number; limit: number
  }): AuditPage {
    const where = category === 'all' ? '' : ' WHERE category = ?'
    const params = category === 'all' ? [] : [category]
    const total = Number(this.#db.prepare('SELECT count(*) AS n FROM admin_audit' + where).get(...params)!.n)
    const items = this.#db.prepare(`
      SELECT seq, at, category, action, target, version, previousId, platform FROM admin_audit${where}
      ORDER BY seq DESC LIMIT ? OFFSET ?
    `).all(...params, limit, (page - 1) * limit) as AuditEntry[]
    return { page, limit, total, items }
  }
}
