import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase, transaction } from '../shared/database.ts'
import { compareVersions, MAX_RELEASE_BYTES, verifyRelease } from '../shared/release.ts'

export const builtin = 'builtin'
type Selection = { current: string; pending: string | null }

const file = (home: string) => join(home, 'updates.sqlite')

// Format 1 signs the complete compiled inventory. Old bundles predate the
// scoped trust adapter and cannot safely use a private relay issuer.
export function supportsRelayCA(release: ReturnType<typeof verifyRelease>) {
  return release.files.has('dist/src/shared/relay-ca.js')
}

/** Only the launcher reads the saved selection, under the workbench home reservation. */
export function installed(home: string) {
  if (!existsSync(file(home))) return
  const db = openDatabase(file(home))
  try {
    // SQLite may have created an empty file just before a first, interrupted install.
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='selection'").get()) return
    const result = db.prepare('SELECT current, previous, pending FROM selection WHERE id = 1')
      .get() as Selection & { previous: string | null }
    // Read the old field only to retire a queued switch. Never load its
    // package, even when an old application saved a manual switch to builtin.
    const { current, previous } = result
    const pending = [previous, current, builtin].includes(result.pending) ? null : result.pending
    const packages = new Map<string, Buffer>()
    const load = db.prepare('SELECT bytes FROM packages WHERE id = ? AND length(bytes) <= ?')
    for (const id of [pending, current]) {
      if (!id || id === builtin || packages.has(id)) continue
      const row = load.get(id, MAX_RELEASE_BYTES)
      if (row) packages.set(id, Buffer.from(row.bytes as Uint8Array))
    }
    return { current, pending, packages, cleanup: previous !== null || pending !== result.pending }
  } finally { db.close() }
}

/** Also used under the installer's home lock. A signed workbench may be
 * newer than the desktop, even when its runtime can no longer start it. */
export function selectedRelease(saved: ReturnType<typeof installed>, key: string, base: string) {
  if (!saved || saved.current === builtin) return
  const bytes = saved.packages.get(saved.current)
  if (!bytes) throw new Error('工作台记录不完整')
  const release = verifyRelease(bytes, key)
  if (release.id !== saved.current) throw new Error('工作台记录无效')
  if (compareVersions(release.manifest.version, base) > 0) return release
}

/** The signed bytes and their pointers must either both change or both survive a crash. */
export function select(home: string, { current, pending }: Selection, bytes?: Buffer) {
  const db = openDatabase(file(home))
  try {
    transaction(db, () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS selection (
          id INTEGER PRIMARY KEY CHECK (id = 1), current TEXT NOT NULL, previous TEXT, pending TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS packages (id TEXT PRIMARY KEY, bytes BLOB NOT NULL) STRICT;
      `)
      if (bytes) db.prepare('INSERT INTO packages (id, bytes) VALUES (?, ?)').run(pending, bytes)
      db.prepare('INSERT OR REPLACE INTO selection VALUES (1, ?, NULL, ?)').run(current, pending)
      db.prepare('DELETE FROM packages WHERE id NOT IN (?, ?)').run(current, pending ?? builtin)
    })
  } finally { db.close() }
}
