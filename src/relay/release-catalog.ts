import type { DatabaseSync } from 'node:sqlite'

export const releaseStatuses = ['draft', 'active', 'paused', 'withdrawn', 'superseded'] as const
export type ReleaseMetadata = { title: string; remark: string }
export type ReleaseRecord = {
  id: string; version: string; notes: string; size: number; publishedAt: number; withdrawnAt: number | null
}
export type ReleaseItem = Omit<ReleaseRecord, 'publishedAt'> & ReleaseMetadata & {
  status: typeof releaseStatuses[number]; createdAt: number; updatedAt: number; publishedAt: number | null
  runtime: string | null; sha256: string | null
}
export type ReleaseQuery = {
  page: number; limit: number; q: string; status: ReleaseItem['status'] | 'all'
}
export type ReleasePage = { page: number; limit: number; total: number; items: ReleaseItem[] }

// Keep binaries out of the projection (including the sortable union). Only the partial
// index for the single current package is needed to distinguish a paused release.
const catalog = `
  WITH versions AS (
    SELECT id, version, notes, size, publishedAt AS createdAt, publishedAt, withdrawnAt,
      CASE WHEN withdrawnAt IS NOT NULL THEN 'withdrawn'
           WHEN id = ? THEN 'active'
           WHEN id = (SELECT id FROM releases WHERE package IS NOT NULL) THEN 'paused'
           ELSE 'superseded' END AS status
    FROM releases
    UNION ALL
    SELECT id, version, notes, size, createdAt, NULL, NULL, 'draft' FROM release_drafts
  ), catalog AS (
    SELECT v.*, coalesce(m.title, '') AS title, coalesce(m.remark, '') AS remark, m.runtime, m.sha256,
      max(coalesce(m.updatedAt, 0), coalesce(v.withdrawnAt, 0), v.createdAt) AS updatedAt
    FROM versions v LEFT JOIN release_metadata m ON m.id = v.id
  )
`

export function findRelease(db: DatabaseSync, activeId: string | null, id: string) {
  return db.prepare(catalog + 'SELECT * FROM catalog WHERE id = ?')
    .get(activeId, id) as ReleaseItem | undefined
}

export function listReleases(db: DatabaseSync, activeId: string | null, query: ReleaseQuery) {
  return listCatalog(db, catalog, [activeId], query)
}

export function listCatalog(db: DatabaseSync, catalog: string, params: (string | null)[], {
  page, limit, q, status,
}: ReleaseQuery): ReleasePage {
  const filters: string[] = []
  if (status !== 'all') {
    filters.push('status = ?')
    params.push(status)
  }
  if (q) {
    filters.push("instr(lower(version || ' ' || title || ' ' || remark || ' ' || notes || ' ' || id), lower(?)) > 0")
    params.push(q)
  }
  const where = filters.length ? ' WHERE ' + filters.join(' AND ') : ''
  const total = Number(db.prepare(catalog + 'SELECT count(*) AS n FROM catalog' + where).get(...params)!.n)
  const items = db.prepare(catalog + `
    SELECT * FROM catalog${where} ORDER BY updatedAt DESC, id DESC LIMIT ? OFFSET ?
  `).all(...params, limit, (page - 1) * limit) as ReleaseItem[]
  return { page, limit, total, items }
}
