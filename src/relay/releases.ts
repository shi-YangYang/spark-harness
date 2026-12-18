import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../shared/database.ts'
import { compareVersions, MAX_MANIFEST_BYTES, MAX_RELEASE_BYTES, type ReleaseManifest, verifyRelease } from '../shared/release.ts'
import { TeamError } from '../shared/team.ts'
import type { AdminAudit, ReleaseAction } from './audit.ts'
import {
  findRelease, listReleases, type ReleaseItem, type ReleaseMetadata, type ReleasePage, type ReleaseQuery, type ReleaseRecord,
} from './release-catalog.ts'

export type { ReleaseItem, ReleaseMetadata, ReleaseQuery, ReleaseRecord } from './release-catalog.ts'
export type ReleaseState = ReleasePage & {
  configured: boolean; revision: string; active: ReleaseRecord | null; history: ReleaseRecord[]
  maxBytes: number; maxManifestBytes: number; floor: string | null; maxDrafts: number; draftCount: number
}
export type ReleaseDetail = { revision: string; item: ReleaseItem }
type Control = { revision: string; floor: string | null }
type Active = { id: string; manifest: ReleaseManifest; bytes: Buffer }
type Kind = 'draft' | 'release'
export const maxDrafts = 8

export function requireNewer(version: string, floor: string | null) {
  if (floor && compareVersions(version, floor) <= 0) {
    throw new TeamError(409, 'release_version', '请使用高于 ' + floor + ' 的版本')
  }
}

function verified(bytes: Buffer, key: string): Active {
  try {
    const { id, manifest } = verifyRelease(bytes, key)
    return { bytes, id, manifest }
  } catch {
    throw new TeamError(422, 'release_invalid', '更新包校验失败，请检查文件、签名和发行公钥')
  }
}

export class Releases {
  readonly #db: DatabaseSync
  readonly #key?: string
  readonly #audit: AdminAudit
  #active?: Active

  constructor(db: DatabaseSync, audit: AdminAudit, key?: string) {
    this.#db = db
    this.#key = key
    this.#audit = audit
    db.exec(`
      CREATE TABLE IF NOT EXISTS releases (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, version TEXT NOT NULL, notes TEXT NOT NULL,
        size INTEGER NOT NULL, publishedAt INTEGER NOT NULL, withdrawnAt INTEGER, package BLOB
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS releases_current ON releases ((1)) WHERE package IS NOT NULL;
      CREATE TABLE IF NOT EXISTS release_control (
        singleton INTEGER PRIMARY KEY CHECK(singleton = 1), revision TEXT NOT NULL, floor TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS release_drafts (
        id TEXT PRIMARY KEY, version TEXT NOT NULL UNIQUE, notes TEXT NOT NULL, size INTEGER NOT NULL,
        createdAt INTEGER NOT NULL, package BLOB NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS release_metadata (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, remark TEXT NOT NULL, updatedAt INTEGER NOT NULL,
        runtime TEXT, sha256 TEXT
      ) STRICT;
    `)
    // Old releases were strictly increasing. Seed once; never reconstruct the floor after a deletion.
    const latest = db.prepare('SELECT id, version, withdrawnAt FROM releases ORDER BY seq DESC LIMIT 1').get()
    const initial = latest ? (latest.withdrawnAt === null ? latest.id : 'withdrawn-' + latest.id) : 'none'
    db.prepare('INSERT OR IGNORE INTO release_control (singleton, revision, floor) VALUES (1, ?, ?)')
      .run(initial, latest?.version ?? null)
    // Only cache a verified package. Key rotation or a corrupt file must fail closed on restart.
    if (!key) return
    const row = db.prepare('SELECT id, package FROM releases WHERE package IS NOT NULL AND withdrawnAt IS NULL').get()
    if (row && row.id === latest?.id) {
      try {
        const active = verified(Buffer.from(row.package as Uint8Array), key)
        if (active.id === row.id && active.manifest.version === this.control().floor) this.#active = active
      } catch (error) {
        if (!(error instanceof TeamError)) throw error
      }
    }
  }

  get active() { return this.#active }

  control() {
    return this.#db.prepare('SELECT revision, floor FROM release_control WHERE singleton = 1').get() as Control
  }

  #draftCount() {
    return Number(this.#db.prepare('SELECT count(*) AS n FROM release_drafts').get()!.n)
  }

  #draftId(version: string) {
    return this.#db.prepare('SELECT id FROM release_drafts WHERE version = ?').get(version)?.id
  }

  status(query: ReleaseQuery = { page: 1, limit: 20, status: 'all', q: '' }): ReleaseState {
    // Existing clients use the latest 20 publications regardless of draft activity.
    const history = this.#db.prepare(`
      SELECT id, version, notes, size, publishedAt, withdrawnAt FROM releases ORDER BY seq DESC LIMIT 20
    `).all() as ReleaseRecord[]
    const last = history[0]
    return {
      ...listReleases(this.#db, this.#active?.id ?? null, query), ...this.control(),
      configured: !!this.#key, history, maxDrafts, draftCount: this.#draftCount(),
      active: this.#active && this.#active.id === last?.id ? last : null,
      maxBytes: MAX_RELEASE_BYTES, maxManifestBytes: MAX_MANIFEST_BYTES,
    }
  }

  #item(id: string, kind?: Kind) {
    const item = findRelease(this.#db, this.#active?.id ?? null, id)
    if (!item || (kind && (kind === 'draft') !== (item.status === 'draft'))) {
      throw new TeamError(404, 'release_missing', '版本记录不存在')
    }
    return item
  }

  detail(id: string): ReleaseDetail {
    return { revision: this.control().revision, item: this.#item(id) }
  }

  #change<T>(expected: string | undefined, change: (floor: string | null) => T) {
    return transaction(this.#db, () => {
      const { revision, floor } = this.control()
      if (expected !== '"' + revision + '"') {
        throw new TeamError(412, 'release_changed', '版本列表已变化，请刷新后重试')
      }
      return change(floor)
    })
  }

  #record(action: ReleaseAction, id: string, version: string, previousId?: string) {
    // Keep existing publish/withdraw validators. Other mutations must not resurrect an old ETag.
    const revision = action === 'publish' ? id : action === 'withdraw' ? 'withdrawn-' + id : randomUUID()
    this.#db.prepare('UPDATE release_control SET revision = ?, floor = coalesce(?, floor) WHERE singleton = 1')
      .run(revision, action === 'publish' ? version : null)
    this.#audit.release(action, id, version, previousId)
  }

  #verify(bytes: Buffer) {
    if (!this.#key) throw new TeamError(409, 'release_disabled', '请先在中转配置发行公钥')
    return verified(bytes, this.#key)
  }

  #saveMetadata({ id, manifest }: Active, now: number, fields?: ReleaseMetadata) {
    // Promoting an existing draft preserves its internal fields, even via direct publication.
    this.#db.prepare(`
      INSERT INTO release_metadata (id, title, remark, updatedAt, runtime, sha256) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET updatedAt = excluded.updatedAt, runtime = excluded.runtime, sha256 = excluded.sha256
    `).run(id, fields?.title ?? '', fields?.remark ?? '', now, manifest.runtime, manifest.sha256)
  }

  saveDraft(bytes: Buffer, expected: string | undefined, previousId?: string, fields?: ReleaseMetadata) {
    return this.#change(expected, floor => {
      const old = previousId ? this.#item(previousId, 'draft') : undefined
      if (!old && this.#draftCount() >= maxDrafts) {
        throw new TeamError(409, 'draft_limit', '最多保留 ' + maxDrafts + ' 份草稿，请先清理不需要的草稿')
      }
      const next = this.#verify(bytes)
      const { id, manifest: { version, notes } } = next
      requireNewer(version, floor)
      const duplicate = this.#draftId(version)
      if (duplicate && (duplicate !== previousId || duplicate === id)) {
        throw new TeamError(409, 'draft_duplicate', '已有相同版本的草稿，请选择其他版本或用重新签名的文件替换')
      }
      if (old) this.#remove(old)
      const now = Date.now()
      this.#db.prepare(`
        INSERT INTO release_drafts (id, version, notes, size, createdAt, package) VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, version, notes, bytes.length, old?.createdAt ?? now, bytes)
      this.#saveMetadata(next, now, fields ?? old)
      this.#record(old ? 'draft-replace' : 'draft-create', id, version, previousId)
      return id
    })
  }

  edit(id: string, kind: Kind, { title, remark }: ReleaseMetadata, expected?: string) {
    this.#change(expected, () => {
      const item = this.#item(id, kind)
      this.#db.prepare(`
        INSERT INTO release_metadata (id, title, remark, updatedAt) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET title = excluded.title, remark = excluded.remark, updatedAt = excluded.updatedAt
      `).run(id, title, remark, Date.now())
      this.#record(kind === 'draft' ? 'draft-edit' : 'edit', id, item.version)
    })
  }

  #readDraft(id: string) {
    const draft = this.#db.prepare('SELECT version, notes, size, package FROM release_drafts WHERE id = ?').get(id)
    if (!draft) throw new TeamError(404, 'release_missing', '草稿不存在')
    const next = this.#verify(Buffer.from(draft.package as Uint8Array))
    if (id !== next.id || draft.version !== next.manifest.version ||
      draft.notes !== next.manifest.notes || draft.size !== next.bytes.length) {
      throw new TeamError(422, 'release_invalid', '草稿与签名信息不符，请重新上传')
    }
    return next
  }

  #writePublication(next: Active, floor: string | null, fromDraft: boolean) {
    const { id, manifest: { version, notes }, bytes } = next
    requireNewer(version, floor)
    if (!fromDraft) {
      const draft = this.#draftId(version)
      if (draft && draft !== id) {
        throw new TeamError(409, 'draft_conflict', '该版本已有不同签名的草稿，请先替换或删除草稿')
      }
    }
    const now = Date.now()
    this.#db.exec('UPDATE releases SET package = NULL WHERE package IS NOT NULL')
    this.#db.prepare(`
      INSERT INTO releases (id, version, notes, size, publishedAt, package) VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, version, notes, bytes.length, now, bytes)
    this.#db.prepare('DELETE FROM release_drafts WHERE id = ?').run(id)
    this.#saveMetadata(next, now)
    this.#record('publish', id, version)
  }

  publish(source: Buffer | string, expected?: string) {
    const published = this.#change(expected, floor => {
      const next = typeof source === 'string' ? this.#readDraft(source) : this.#verify(source)
      this.#writePublication(next, floor, typeof source === 'string')
      return next
    })
    this.#active = published
  }

  // Verify before writing. A failed desktop publication must never change
  // the in-memory package served by /v1/updates/latest.
  prepareBundle(bytes: Buffer) {
    const next = this.#verify(bytes)
    return {
      write: () => {
        if (!this.#db.isTransaction) throw new Error('无效的工作台发布事务')
        this.#writePublication(next, this.control().floor, false)
      },
      activate: () => { this.#active = next },
    }
  }

  withdraw(id: string, expected?: string) {
    this.#change(expected, () => {
      const current = this.#db.prepare('SELECT version FROM releases WHERE id = ? AND package IS NOT NULL').get(id)
      if (!current) {
        throw new TeamError(409, 'release_inactive', '该版本不在分发中，请刷新后重试')
      }
      this.#db.prepare('UPDATE releases SET package = NULL, withdrawnAt = ? WHERE id = ?').run(Date.now(), id)
      this.#record('withdraw', id, current.version as string)
    })
    this.#active = undefined
  }

  #remove(item: ReleaseItem) {
    if (item.status === 'active' || item.status === 'paused') {
      throw new TeamError(409, 'release_current', '请先撤回当前版本，再删除记录')
    }
    this.#db.prepare(item.status === 'draft'
      ? 'DELETE FROM release_drafts WHERE id = ?'
      : 'DELETE FROM releases WHERE id = ?').run(item.id)
    this.#db.prepare('DELETE FROM release_metadata WHERE id = ?').run(item.id)
  }

  remove(id: string, kind: Kind, expected?: string) {
    this.#change(expected, () => {
      const item = this.#item(id, kind)
      this.#remove(item)
      this.#record(kind === 'draft' ? 'draft-delete' : 'delete', id, item.version)
    })
  }
}
