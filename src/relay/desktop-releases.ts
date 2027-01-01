import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../shared/database.ts'
import {
  desktopManifestBytes, desktopReleaseId, type DesktopTarget, desktopTargets, MAX_DESKTOP_BYTES,
} from '../shared/desktop-release.ts'
import { MAX_MANIFEST_BYTES } from '../shared/release.ts'
import { TeamError } from '../shared/team.ts'
import type { AdminAudit, ReleaseAction } from './audit.ts'
import { DesktopFiles, type DesktopPackage, readDesktopManifest, type Retirement, type UploadSource } from './desktop-files.ts'
import { Installers } from './installers.ts'
import { listCatalog } from './release-catalog.ts'
import {
  maxDrafts, type ReleaseDetail, type ReleaseItem, type ReleaseMetadata, type ReleaseQuery, type ReleaseRecord,
  type ReleaseState, requireNewer,
} from './releases.ts'

type Control = { revision: string; floor: string | null }
type Stored = { id: string; file: string; manifest: string }
type Draft = Stored & ReleaseMetadata & { createdAt: number }
type Kind = 'draft' | 'release'
const missing = () => new TeamError(404, 'release_missing', '版本记录不存在')
const current = 'publishedAt IS NOT NULL AND withdrawnAt IS NULL AND file IS NOT NULL'
const catalog = `
  WITH catalog AS (
    SELECT id, version, notes, size, createdAt, updatedAt, publishedAt, withdrawnAt, title, remark, NULL AS runtime,
      json_extract(manifest, '$.sha256') AS sha256,
      CASE WHEN publishedAt IS NULL THEN 'draft'
           WHEN withdrawnAt IS NOT NULL THEN 'withdrawn'
           WHEN id = ? AND file IS NOT NULL THEN 'active'
           WHEN file IS NOT NULL THEN 'paused'
           ELSE 'superseded' END AS status
    FROM desktop_releases WHERE target = ?
  )
`

export function createDesktopReleases(db: DatabaseSync, audit: AdminAudit, database: string) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS desktop_control (
      target TEXT PRIMARY KEY, revision TEXT NOT NULL, floor TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS desktop_releases (
      id TEXT PRIMARY KEY, target TEXT NOT NULL REFERENCES desktop_control(target),
      manifest TEXT NOT NULL CHECK(json_valid(manifest)), file TEXT UNIQUE,
      version TEXT GENERATED ALWAYS AS (json_extract(manifest, '$.version')) STORED NOT NULL,
      notes TEXT GENERATED ALWAYS AS (json_extract(manifest, '$.notes')) NOT NULL,
      size INTEGER GENERATED ALWAYS AS (length(CAST(manifest AS BLOB)) + 1 + json_extract(manifest, '$.size')) NOT NULL,
      title TEXT NOT NULL, remark TEXT NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
      publishedAt INTEGER, withdrawnAt INTEGER, UNIQUE (target, version)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS desktop_current ON desktop_releases(target) WHERE ${current};
    CREATE INDEX IF NOT EXISTS desktop_history ON desktop_releases(target, publishedAt DESC);
  `)
  const files = new DesktopFiles(database)
  const installers = new Installers(db, audit, files)
  const channels = new Map<string, DesktopReleases>()
  for (const target of desktopTargets) {
    db.prepare("INSERT OR IGNORE INTO desktop_control (target, revision) VALUES (?, 'none')").run(target)
    channels.set(target, new DesktopReleases(db, audit, files, target, installers))
  }
  const indexed = db.prepare(`
    SELECT file FROM desktop_releases WHERE file IS NOT NULL
    UNION ALL SELECT file FROM installer_uploads WHERE file IS NOT NULL
  `).all()
  files.clean(new Set(indexed.map(row => String(row.file))))
  return { channels, files, installers, close: () => files.close() }
}

export class DesktopReleases {
  readonly #db: DatabaseSync
  readonly #audit: AdminAudit
  readonly #files: DesktopFiles
  readonly target: DesktopTarget
  readonly #installers: Installers

  constructor(db: DatabaseSync, audit: AdminAudit, files: DesktopFiles, target: DesktopTarget, installers: Installers) {
    this.#db = db
    this.#audit = audit
    this.#files = files
    this.target = target
    this.#installers = installers
  }

  control() {
    return this.#db.prepare('SELECT revision, floor FROM desktop_control WHERE target = ?').get(this.target) as Control
  }

  match(expected?: string) {
    const { revision, floor } = this.control()
    if (expected !== '"' + revision + '"') throw new TeamError(412, 'release_changed', '版本列表已变化，请刷新后重试')
    return floor
  }

  #record(action: ReleaseAction, id: string, version: string, previousId?: string) {
    const revision = action === 'publish' ? id : action === 'withdraw' ? 'withdrawn-' + id : randomUUID()
    this.#db.prepare('UPDATE desktop_control SET revision = ?, floor = coalesce(?, floor) WHERE target = ?')
      .run(revision, action === 'publish' ? version : null, this.target)
    this.#audit.release(action, id, version, previousId, this.target)
  }

  #checked(row: Stored): DesktopPackage {
    const manifest = readDesktopManifest(Buffer.from(row.manifest), this.target)
    if (desktopReleaseId(manifest) !== row.id) throw new TeamError(422, 'release_invalid', '更新清单与版本 ID 不符')
    return { id: row.id, file: row.file, manifest }
  }

  #current() {
    return this.#db.prepare(`
      SELECT id, file, manifest FROM desktop_releases WHERE target = ? AND ${current}
        AND version = (SELECT floor FROM desktop_control WHERE target = ?)
    `).get(this.target, this.target) as Stored | undefined
  }

  // The manifest describes the publication. Check the file before each use.
  publication() {
    const row = this.#current()
    return row && this.#checked(row)
  }

  async latest() {
    try {
      const next = this.publication()
      if (!next) return
      await this.#files.verify(next, true)
      if (this.#current()?.file === next.file) return next.manifest
    } catch { /* A damaged file pauses distribution, not the relay. */ }
  }

  async download(id: string, res: ServerResponse) {
    const row = this.#current()
    const unavailable = new TeamError(404, 'not_found', '更新包不存在或已撤回')
    if (!row || row.id !== id) throw unavailable
    let next: DesktopPackage
    try { next = this.#checked(row) }
    catch { throw unavailable }
    await this.#files.send(res, next, () => this.#current()?.file === row.file)
  }

  #draftCount() {
    return Number(this.#db.prepare('SELECT count(*) AS n FROM desktop_releases WHERE target = ? AND publishedAt IS NULL')
      .get(this.target)!.n)
  }

  async status(query: ReleaseQuery = { page: 1, limit: 20, status: 'all', q: '' }): Promise<ReleaseState> {
    const live = await this.latest()
    const id = live ? desktopReleaseId(live) : null
    const history = this.#db.prepare(`
      SELECT id, version, notes, size, publishedAt, withdrawnAt FROM desktop_releases
      WHERE target = ? AND publishedAt IS NOT NULL ORDER BY publishedAt DESC LIMIT 20
    `).all(this.target) as ReleaseRecord[]
    return {
      ...listCatalog(this.#db, catalog, [id, this.target], query), ...this.control(),
      configured: true, history, active: history[0]?.id === id ? history[0] : null,
      maxBytes: MAX_DESKTOP_BYTES, maxManifestBytes: MAX_MANIFEST_BYTES, maxDrafts, draftCount: this.#draftCount(),
    }
  }

  #item(id: string, kind?: Kind, activeId: string | null = null) {
    const item = this.#db.prepare(catalog + 'SELECT * FROM catalog WHERE id = ?')
      .get(activeId, this.target, id) as ReleaseItem | undefined
    if (!item || (kind && (kind === 'draft') !== (item.status === 'draft'))) throw missing()
    return item
  }

  async detail(id: string): Promise<ReleaseDetail> {
    const live = await this.latest()
    return { revision: this.control().revision, item: this.#item(id, undefined, live && desktopReleaseId(live)) }
  }

  #draft(id: string) {
    const row = this.#db.prepare('SELECT * FROM desktop_releases WHERE target = ? AND id = ? AND publishedAt IS NULL')
      .get(this.target, id) as Draft | undefined
    if (!row) throw missing()
    return row
  }

  // All slow operations happen before BEGIN. Compare the same revision again inside
  // the transaction; return only files that became unreachable in that commit.
  #save(next: DesktopPackage, action: 'draft' | 'publish', expected?: string, previousId?: string, fields?: ReleaseMetadata) {
    return transaction(this.#db, () => this.#write(next, action, this.match(expected), previousId, fields))
  }

  // The caller has matched the combined validator inside this transaction.
  publishStaged(next: DesktopPackage) {
    if (!this.#db.isTransaction || next.manifest.target !== this.target) throw new Error('无效的安装包发布事务')
    return this.#write(next, 'publish', this.control().floor)
  }

  #write(next: DesktopPackage, action: 'draft' | 'publish', floor: string | null, previousId?: string, fields?: ReleaseMetadata) {
    const { id, manifest, file } = next
    const { version } = manifest
    requireNewer(version, floor)
    const duplicate = this.#db.prepare('SELECT id FROM desktop_releases WHERE target = ? AND version = ? AND publishedAt IS NULL')
      .get(this.target, version)?.id
    if (action === 'publish') {
      if (duplicate && duplicate !== id) {
        throw new TeamError(409, 'draft_conflict', '该版本已有不同内容的草稿，请先替换或删除草稿')
      }
      if (duplicate) previousId = id
    } else {
      if (duplicate && (duplicate !== previousId || duplicate === id)) {
        throw new TeamError(409, 'draft_duplicate', '已有相同版本的草稿，请选择其他版本或替换原草稿')
      }
      if (!previousId && this.#draftCount() >= maxDrafts) {
        throw new TeamError(409, 'draft_limit', '最多保留 ' + maxDrafts + ' 份草稿，请先清理不需要的草稿')
      }
    }
    const retired: Retirement[] = []
    const old = previousId ? this.#draft(previousId) : undefined
    if (old) {
      this.#db.prepare('DELETE FROM desktop_releases WHERE target = ? AND id = ?').run(this.target, old.id)
      if (old.file !== file) retired.push(old.file)
    }
    let publishedAt: number | null = null
    if (action === 'publish') {
      retired.push(...this.#installers.supersede(next))
      const active = this.#db.prepare(`SELECT file FROM desktop_releases WHERE target = ? AND ${current}`).get(this.target)
      if (active) {
        this.#db.prepare(`UPDATE desktop_releases SET file = NULL WHERE target = ? AND ${current}`).run(this.target)
        retired.push(String(active.file))
      }
      const last = this.#db.prepare('SELECT max(publishedAt) AS stamp FROM desktop_releases WHERE target = ?').get(this.target)
      publishedAt = Math.max(Date.now(), Number(last!.stamp) + 1)
    }
    const now = publishedAt ?? Date.now()
    const info = fields ?? old
    this.#db.prepare(`
      INSERT INTO desktop_releases (id, target, manifest, file, title, remark, createdAt, updatedAt, publishedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, this.target, desktopManifestBytes(manifest).toString(), file, info?.title ?? '', info?.remark ?? '',
      publishedAt ?? old?.createdAt ?? now, now, publishedAt)
    if (action === 'publish') this.#record('publish', id, version)
    else this.#record(old ? 'draft-replace' : 'draft-create', id, version, previousId)
    return retired
  }

  saveDraft(source: UploadSource, expected: string | undefined, previousId?: string, fields?: ReleaseMetadata) {
    this.match(expected)
    return this.#files.upload(source, this.target,
      next => this.#save(next, 'draft', expected, previousId, fields))
  }

  async publish(source: IncomingMessage | string, expected?: string) {
    this.match(expected)
    if (typeof source !== 'string') {
      await this.#files.upload(source, this.target, next => this.#save(next, 'publish', expected))
      return
    }
    const next = this.#checked(this.#draft(source))
    try { await this.#files.verify(next) }
    catch (error) {
      this.match(expected)
      if (error instanceof TeamError && error.status === 429) throw error
      throw new TeamError(422, 'release_invalid', '草稿安装包校验失败，请重新上传')
    }
    const retired = this.#save(next, 'publish', expected)
    await Promise.all(retired.map(file => this.#files.remove(file)))
  }

  edit(id: string, kind: Kind, { title, remark }: ReleaseMetadata, expected?: string) {
    transaction(this.#db, () => {
      this.match(expected)
      const item = this.#item(id, kind)
      this.#db.prepare('UPDATE desktop_releases SET title = ?, remark = ?, updatedAt = ? WHERE target = ? AND id = ?')
        .run(title, remark, Date.now(), this.target, id)
      this.#record(kind === 'draft' ? 'draft-edit' : 'edit', id, item.version)
    })
  }

  async withdraw(id: string, expected?: string) {
    const file = transaction(this.#db, () => {
      this.match(expected)
      const row = this.#db.prepare(`SELECT version, file FROM desktop_releases WHERE target = ? AND id = ? AND ${current}`)
        .get(this.target, id)
      if (!row) throw new TeamError(409, 'release_inactive', '该版本不在分发中，请刷新后重试')
      const now = Date.now()
      this.#db.prepare('UPDATE desktop_releases SET file = NULL, withdrawnAt = ?, updatedAt = ? WHERE target = ? AND id = ?')
        .run(now, now, this.target, id)
      this.#record('withdraw', id, String(row.version))
      return String(row.file)
    })
    await this.#files.remove(file)
  }

  async remove(id: string, kind: Kind, expected?: string) {
    const file = transaction(this.#db, () => {
      this.match(expected)
      const item = this.#item(id, kind)
      if (item.status === 'paused' || item.status === 'active') {
        throw new TeamError(409, 'release_current', '请先撤回当前版本，再删除记录')
      }
      const row = this.#db.prepare('DELETE FROM desktop_releases WHERE target = ? AND id = ? RETURNING file')
        .get(this.target, id)
      this.#record(kind === 'draft' ? 'draft-delete' : 'delete', id, item.version)
      return row?.file
    })
    if (file) await this.#files.remove(String(file))
  }
}
