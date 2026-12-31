import { compareVersions } from '../shared/release.ts'
import { TeamError } from '../shared/team.ts'
import type { ReleaseItem, ReleasePage, ReleaseRecord } from './release-catalog.ts'

export type { ReleaseItem, ReleaseMetadata, ReleaseQuery, ReleaseRecord } from './release-catalog.ts'
export type ReleaseState = ReleasePage & {
  configured: boolean; revision: string; active: ReleaseRecord | null; history: ReleaseRecord[]
  maxBytes: number; maxManifestBytes: number; floor: string | null; maxDrafts: number; draftCount: number
}
export type ReleaseDetail = { revision: string; item: ReleaseItem }
export const maxDrafts = 8

export function requireNewer(version: string, floor: string | null) {
  if (floor && compareVersions(version, floor) <= 0) {
    throw new TeamError(409, 'release_version', '请使用高于 ' + floor + ' 的版本')
  }
}
