import { createHash } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { androidVersionCode, parseAndroidVersionCode } from '../shared/android-version.ts'
import { transaction } from '../shared/database.ts'
import { desktopVersion, MAX_INSTALLER_BYTES } from '../shared/desktop-release.ts'
import { compareVersions } from '../shared/release.ts'
import { TeamError } from '../shared/team.ts'
import type { AdminAudit } from './audit.ts'
import {
  type DesktopFiles, type DesktopPackage, downloadName, type Installer, type InstallerFile, type InstallerTarget, type Retirement,
  type UploadBody, type UploadSource,
} from './desktop-files.ts'
import type { DesktopReleases } from './desktop-releases.ts'
import { requireNewer } from './releases.ts'

// Android is an installer-only target. It never has a desktop release channel.
const android = { target: 'android' } as const
type Channel = DesktopReleases | typeof android
const androidVersion = z.string().refine(value => androidVersionCode(value) !== undefined)
export const installerVersion = (target: InstallerTarget) => target === 'android' ? androidVersion : desktopVersion
export const installerChannel = (desktop: Map<string, DesktopReleases>, target: string) =>
  target === 'android' ? android : desktop.get(target)

type Upload = Installer & { id: string; file: string | null }
type Selection = (InstallerFile & { source: 'upload' }) | (DesktopPackage & { source: 'update' })
export type Download = Installer & { name: string; url: string }
export type ListedInstaller = Download & { source: 'upload' | 'update'; notes: string }
const missing = () => new TeamError(404, 'not_found', '安装包不存在或已撤回')
const conflict = () => new TeamError(409, 'installer_conflict', '此版本已有不同的安装包，请核对文件或发布新版本')

// One public identity for the same GitHub asset, regardless of upload order.
// It is distinct from the signed manifest ID used by the online updater.
function installerId({ target, version, size, sha256 }: Installer) {
  return createHash('sha256').update(JSON.stringify([target, version, size, sha256])).digest('hex')
}

async function receive({ stream }: UploadBody, file: FileHandle, target: InstallerTarget, version: string) {
  const hash = createHash('sha256')
  let size = 0
  for await (const bytes of stream.iterator({ destroyOnReturn: false })) {
    size += bytes.length
    if (size > MAX_INSTALLER_BYTES) throw new TeamError(413, 'too_large', '安装包过大')
    hash.update(bytes)
    await file.writeFile(bytes)
  }
  return { target, version, size, sha256: hash.digest('hex') }
}

// A direct upload affects fresh installations only. Keep a row only while
// ahead of a desktop update channel, or always for Android. A NULL file
// retains the withdrawal floor and must not fall back to an older release.
export class Installers {
  readonly #db: DatabaseSync
  readonly #audit: AdminAudit
  readonly #files: DesktopFiles

  constructor(db: DatabaseSync, audit: AdminAudit, files: DesktopFiles) {
    this.#db = db
    this.#audit = audit
    this.#files = files
    db.exec(`
      CREATE TABLE IF NOT EXISTS installer_uploads (
        target TEXT PRIMARY KEY REFERENCES desktop_control(target),
        id TEXT NOT NULL, file TEXT UNIQUE, version TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL
      ) STRICT;
      -- Existing installer_uploads databases reference this platform registry.
      INSERT OR IGNORE INTO desktop_control (target, revision) VALUES ('android', 'none');
    `)
  }

  snapshot() {
    return this.#db.prepare('SELECT target, id, file FROM installer_uploads ORDER BY target').all()
  }

  #upload(target: InstallerTarget) {
    return this.#db.prepare('SELECT * FROM installer_uploads WHERE target = ?').get(target) as Upload | undefined
  }

  // Android has no update channel. Its control row stores the last APK code,
  // including after withdrawal. Only pre-override builds had a NULL floor.
  #androidFloor(version: string) {
    const { floor } = this.#db.prepare("SELECT floor FROM desktop_control WHERE target = 'android'").get() as {
      floor: string | null
    }
    return floor === null ? androidVersionCode(version) : parseAndroidVersionCode(floor)
  }

  #current(channel: Channel): Selection | undefined {
    const row = this.#upload(channel.target)
    if (!row) {
      if (channel.target === 'android') return
      try {
        const update = channel.publication()
        if (update) return { source: 'update', ...update }
      } catch (error) {
        if (!(error instanceof TeamError)) throw error
      }
    } else if (row.file) {
      const { target, version, size, sha256, id, file } = row
      if (!installerVersion(target).safeParse(version).success || id !== installerId(row)) return
      const versionCode = target === 'android' ? this.#androidFloor(version) : undefined
      return { source: 'upload', manifest: { target, version, size, sha256 }, id, file, versionCode }
    }
  }

  async #inspect(next: Selection | undefined) {
    if (!next) return
    try { await this.#files.verify(next, true) }
    catch { return } // Do not advertise a missing or damaged installer.
    const { target, version, size, sha256 } = next.manifest
    const url = '/v1/downloads/' + target + '/' + installerId(next.manifest)
    const download: Download = { target, version, size, sha256, name: downloadName(next.manifest), url }
    // Preserve the original admin URL for desktop publications. Public links
    // always resolve against the current fresh-install selection.
    const admin: ListedInstaller = {
      ...download, source: next.source, notes: next.source === 'update' ? next.manifest.notes : '',
      url: next.source === 'update' ? '/v1/updates/desktop/' + target + '/packages/' + next.id : url,
    }
    return { download, admin }
  }

  async list(channels: DesktopReleases[]) {
    // A cold file check can overlap publication. Ignore unrelated admin edits;
    // re-read changed downloads once, then omit any still moving targets.
    const select = () => [...channels, android].map(channel => this.#current(channel))
    let selected = select()
    for (let attempt = 0; ; attempt++) {
      const items = await Promise.all(selected.map(item => this.#inspect(item)))
      const current = select()
      const stable = selected.map((item, index) => item?.file === current[index]?.file)
      if (attempt || stable.every(Boolean)) return items.flatMap((item, i) => item && stable[i] ? [item] : [])
      selected = current
    }
  }

  async download(channel: Channel, id: string, res: ServerResponse) {
    const next = this.#current(channel)
    if (!next || installerId(next.manifest) !== id) throw missing()
    await this.#files.send(res, next, () => {
      const current = this.#current(channel)
      return !!current && installerId(current.manifest) === id
    }, id)
  }

  async publish(source: UploadSource, channel: Channel, version: string, match: () => void) {
    match()
    const { target } = channel
    const floor = this.#upload(target)?.version ?? (channel.target === 'android' ? null : channel.control().floor)
    const previous = version === floor ? this.#current(channel) : undefined
    if (!previous) requireNewer(version, floor)
    const alreadyAvailable = previous && !!await this.#inspect(previous)
    await this.#files.stageUpload(source, MAX_INSTALLER_BYTES,
      (stage, body) => stage(file => receive(body, file, target, version), installerId),
      next => transaction(this.#db, () => {
        match()
        const old = this.#upload(target)
        if (previous) {
          if (installerId(previous.manifest) !== next.id) throw conflict()
          if (alreadyAvailable) return [next.file]
          // A second identical upload can repair a damaged direct file, but
          // must never replace an online update through this endpoint.
          if (!old) throw new TeamError(409, 'release_invalid', '当前更新包不可用，请发布新版本')
        }
        if (target === 'android') {
          const code = next.versionCode
          if (!code) throw new TeamError(422, 'release_invalid', '缺少 Android versionCode')
          if (old) {
            const minimum = this.#androidFloor(old.version)
            if (!minimum || (previous && code !== minimum)) throw conflict()
            if (!previous && code <= minimum) {
              throw new TeamError(409, 'release_version', '请使用高于 ' + minimum + ' 的 Android versionCode')
            }
          }
          this.#db.prepare("UPDATE desktop_control SET floor = ? WHERE target = 'android'").run(String(code))
        }
        this.#db.prepare(`
          INSERT INTO installer_uploads (target, id, file, version, size, sha256) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(target) DO UPDATE SET id = excluded.id, file = excluded.file, version = excluded.version,
            size = excluded.size, sha256 = excluded.sha256
        `).run(target, next.id, next.file, version, next.manifest.size, next.manifest.sha256)
        this.#audit.release('installer-publish', next.id, version, old?.id, target)
        return old?.file ? [old.file] : []
      }))
  }

  async withdraw(target: InstallerTarget, version: string, match: () => void) {
    const file = transaction(this.#db, () => {
      match()
      const current = this.#upload(target)
      if (!current?.file || current.version !== version) throw missing()
      this.#db.prepare('UPDATE installer_uploads SET file = NULL WHERE target = ?').run(target)
      this.#audit.release('installer-withdraw', current.id, version, undefined, target)
      return current.file
    })
    await this.#files.remove(file)
  }

  // Called only in the desktop publication transaction. Old files are
  // unlinked by the owner of that transaction, after all channels commit.
  supersede(replacement: DesktopPackage): Retirement[] {
    const next = replacement.manifest
    const old = this.#upload(next.target)
    if (!old || compareVersions(next.version, old.version) < 0) return []
    if (next.version === old.version) {
      if (!old.file) requireNewer(next.version, old.version)
      if (installerId(next) !== old.id) throw conflict()
    }
    this.#db.prepare('DELETE FROM installer_uploads WHERE target = ?').run(next.target)
    if (!old.file) return []
    return next.version === old.version ? [{ file: old.file, replacement }] : [old.file]
  }
}
