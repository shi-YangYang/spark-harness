import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  TeamError, type Credentials, type DesktopDevice, type SignedDevice, type TeamMemberPage, type TeamMemberQuery, type User,
} from '../shared/team.ts'
import { transaction } from '../shared/database.ts'
import type { AdminAudit } from './audit.ts'
import { grantPeers, revokeTaskAccess } from './contacts.ts'
import type { RelayServer } from './events.ts'

const lifetime = 30 * 24 * 3600_000
// A busy workspace and its event streams share a single rolling session.
// Move the expiry in place at most once per hour; never replace the grant key.
const renewalInterval = 3600_000

function digest(secret: string) {
  return createHash('sha256').update(secret).digest()
}

function derive(password: string, salt: Uint8Array) {
  const cost = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, cost, (err, key) => err ? reject(err) : resolve(key))
  })
}

export type LoginPlatform = 'Desktop' | 'Android'
export type Principal = { handle: string; hash: Uint8Array; expires: number; platform: string | null }
// Internal value key for matching a live connection to one login, never a wire identifier.
export const loginKey = ({ hash }: Pick<Principal, 'hash'>) => Buffer.from(hash).toString('hex')
export type Account = User & { source: 'local' | 'dingtalk'; enabled: boolean; revision: string }
export type DingTalkIdentity = { corpId: string; unionId: string; displayName: string }
type AccountQuery = {
  page: number; limit: number; q: string; source: Account['source'] | 'all'; status: 'enabled' | 'disabled' | 'all'
}

function account(row: Record<string, unknown>): Account {
  return { handle: String(row.handle), displayName: String(row.displayName), source: row.source as Account['source'],
    enabled: !!row.enabled, revision: String(row.revision) }
}

export class Accounts {
  readonly #db: DatabaseSync
  readonly #audit: AdminAudit
  readonly #server: RelayServer
  readonly #teamVersions = new Map<string, string>()
  #active = 0

  constructor(db: DatabaseSync, audit: AdminAudit, server: RelayServer) {
    this.#db = db
    this.#audit = audit
    this.#server = server
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        handle TEXT PRIMARY KEY, displayName TEXT NOT NULL, salt BLOB NOT NULL, verifier BLOB NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sessions (
        hash BLOB PRIMARY KEY, handle TEXT NOT NULL REFERENCES users, expires INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
      CREATE INDEX IF NOT EXISTS sessions_handle ON sessions(handle);
      CREATE TABLE IF NOT EXISTS session_devices (
        hash BLOB PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE,
        platform TEXT NOT NULL, name TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS account_controls (
        handle TEXT PRIMARY KEY REFERENCES users, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), revision TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS dingtalk_identities (
        corpId TEXT NOT NULL, unionId TEXT NOT NULL, handle TEXT NOT NULL UNIQUE REFERENCES users,
        PRIMARY KEY (corpId, unionId)
      ) STRICT;
      -- No backfill or password changes for users from earlier relay versions.
      CREATE VIEW IF NOT EXISTS account_summary AS
        SELECT u.handle, u.displayName, COALESCE(c.enabled, 1) AS enabled, COALESCE(c.revision, 'initial') AS revision,
          CASE WHEN d.handle IS NULL THEN 'local' ELSE 'dingtalk' END AS source
        FROM users u LEFT JOIN account_controls c USING(handle) LEFT JOIN dingtalk_identities d USING(handle);
    `)
  }

  // Bound concurrent memory use regardless of the host's worker pool size.
  async #derive(password: string, salt: Uint8Array) {
    if (this.#active >= 4) throw new TeamError(429, 'busy', '登录请求较多，请稍后重试')
    this.#active++
    try {
      return await derive(password, salt)
    } finally {
      this.#active--
    }
  }

  list({ page, limit, q, source, status }: AccountQuery) {
    const where = `FROM account_summary WHERE (? = 'all' OR source = ?) AND (? = 'all' OR enabled = ?)
      AND instr(lower(handle || ' ' || displayName), lower(?)) > 0`
    const params = [source, source, status, Number(status === 'enabled'), q]
    const total = Number(this.#db.prepare('SELECT count(*) AS n ' + where).get(...params)!.n)
    const items = this.#db.prepare('SELECT * ' + where + ' ORDER BY handle LIMIT ? OFFSET ?')
      .all(...params, limit, (page - 1) * limit).map(account)
    return { page, limit, total, items }
  }

  #corporation(handle: string) {
    return this.#db.prepare('SELECT corpId FROM dingtalk_identities WHERE handle = ?').get(handle)?.corpId as string | undefined
  }

  // An opaque invalidation hint, not an identity or an access grant. A relay restart
  // gives each company a fresh version so reconnecting clients reload the open page.
  teamRevision(session: Principal) {
    const corpId = this.#corporation(session.handle)
    if (!corpId) return
    if (!this.#teamVersions.has(corpId)) this.#teamVersions.set(corpId, randomUUID())
    return this.#teamVersions.get(corpId)
  }

  #teamChanged(corpId: string) {
    this.#teamVersions.set(corpId, randomUUID())
    const active = this.#db.prepare(`
      SELECT DISTINCT d.handle FROM dingtalk_identities d JOIN sessions s USING(handle)
      WHERE d.corpId = ? AND s.expires > ?
    `)
    for (const row of active.iterate(corpId, Date.now())) this.#server.refresh(String(row.handle))
  }

  teamMembers(session: Principal, { page, limit, q }: TeamMemberQuery): TeamMemberPage {
    const corpId = this.#corporation(session.handle)
    if (!corpId) throw new TeamError(403, 'no_team_directory', '当前账号没有团队通讯录')
    const where = `FROM dingtalk_identities d JOIN account_summary a USING(handle)
      WHERE d.corpId = ? AND d.handle <> ? AND a.enabled
        AND (instr(lower(a.displayName), lower(?)) > 0 OR instr(d.handle, lower(?)) > 0)`
    const params = [corpId, session.handle, q, q.replace(/^@/, '')]
    const total = Number(this.#db.prepare('SELECT count(*) AS n ' + where).get(...params)!.n)
    const items = this.#db.prepare('SELECT d.handle, a.displayName ' + where +
      ' ORDER BY a.displayName COLLATE NOCASE, d.handle LIMIT ? OFFSET ?')
      .all(...params, limit, (page - 1) * limit) as User[]
    return { page, limit, total, items }
  }

  #get(handle: string) {
    const row = this.#db.prepare('SELECT * FROM account_summary WHERE handle = ?').get(handle)
    if (!row) throw new TeamError(404, 'unknown_user', '未找到这个账号')
    return account(row)
  }

  #control(handle: string, enabled: boolean) {
    this.#db.prepare(`
      INSERT INTO account_controls (handle, enabled, revision) VALUES (?, ?, ?)
      ON CONFLICT(handle) DO UPDATE SET enabled = excluded.enabled, revision = excluded.revision
    `).run(handle, Number(enabled), randomUUID())
  }

  has(handle: string) {
    return !!this.#db.prepare('SELECT 1 FROM users WHERE handle = ?').get(handle)
  }

  async create({ handle, displayName, password }: Credentials & User) {
    const salt = randomBytes(16)
    const verifier = await this.#derive(password, salt)
    return transaction(this.#db, () => {
      const result = this.#db.prepare(`
        INSERT INTO users (handle, displayName, salt, verifier) VALUES (?, ?, ?, ?)
        ON CONFLICT(handle) DO NOTHING
      `).run(handle, displayName, salt, verifier)
      if (!result.changes) throw new TeamError(409, 'taken', '账号已被使用')
      this.#control(handle, true)
      this.#audit.account('create', handle)
      return this.#get(handle)
    })
  }

  // Revoke synchronously inside the transaction; end SSE and notify peers only after commit.
  #revoke(handles: string[]) {
    const peers = new Set<string>()
    const remove = this.#db.prepare('DELETE FROM sessions WHERE handle = ?')
    for (const handle of handles) {
      for (const peer of revokeTaskAccess(this.#db, handle)) peers.add(peer)
      remove.run(handle)
    }
    return () => {
      for (const handle of handles) this.#server.revokeAccount(handle)
      for (const peer of peers) this.#server.refresh(peer)
    }
  }

  revokeEnterprise() {
    return this.#revoke(this.#db.prepare('SELECT handle FROM dingtalk_identities').all().map(row => String(row.handle)))
  }

  #checked(handle: string, expected?: string) {
    const current = this.#get(handle)
    if (expected !== '"' + current.revision + '"') throw new TeamError(412, 'stale', '账号已变化，请刷新后重试')
    return current
  }

  setEnabled(handle: string, enabled: boolean, expected?: string) {
    const { result, notify } = transaction(this.#db, () => {
      const current = this.#checked(handle, expected)
      if (current.enabled === enabled) return { result: current }
      this.#control(handle, enabled)
      this.#audit.account(enabled ? 'enable' : 'disable', handle)
      return { result: this.#get(handle), notify: this.#revoke([handle]) }
    })
    notify?.()
    if (notify && result.source === 'dingtalk') {
      const corpId = this.#corporation(handle)
      if (corpId) this.#teamChanged(corpId)
    }
    return result
  }

  async resetPassword(handle: string, password: string, expected?: string) {
    if (this.#checked(handle, expected).source !== 'local') {
      throw new TeamError(409, 'external_account', '不能为钉钉账号设置密码')
    }
    const salt = randomBytes(16)
    const verifier = await this.#derive(password, salt)
    const { result, notify } = transaction(this.#db, () => {
      const current = this.#checked(handle, expected)
      this.#db.prepare('UPDATE users SET salt = ?, verifier = ? WHERE handle = ?').run(salt, verifier, handle)
      this.#control(handle, current.enabled)
      this.#audit.account('reset-password', handle)
      return { result: this.#get(handle), notify: this.#revoke([handle]) }
    })
    notify()
    return result
  }

  async login({ handle, password }: Credentials, platform: LoginPlatform = 'Desktop') {
    const record = this.#db.prepare(`
      SELECT u.salt, u.verifier, a.revision FROM users u JOIN account_summary a USING(handle)
      WHERE u.handle = ? AND a.source = 'local' AND a.enabled
    `).get(handle) as { salt: Uint8Array; verifier: Uint8Array; revision: string } | undefined
    // Missing, disabled and enterprise accounts still incur the password derivation cost.
    const key = await this.#derive(password, record?.salt ?? randomBytes(16))
    const { session, notify } = transaction(this.#db, () => {
      // A disable/re-enable cycle or password reset during scrypt invalidates the attempt.
      const current = record && this.#get(handle)
      if (!record || !current?.enabled || current.revision !== record.revision || !timingSafeEqual(key, record.verifier)) {
        throw new TeamError(401, 'credentials', '账号或密码不正确')
      }
      return this.#issue({ handle, displayName: current.displayName }, platform)
    })
    notify()
    return session
  }

  enterpriseLogin({ corpId, unionId, displayName }: DingTalkIdentity, platform: LoginPlatform = 'Desktop') {
    const { session, notify, created } = transaction(this.#db, () => {
      const bound = this.#db.prepare('SELECT handle FROM dingtalk_identities WHERE corpId = ? AND unionId = ?')
        .get(corpId, unionId)
      if (bound) {
        const current = this.#get(String(bound.handle))
        if (!current.enabled) throw new TeamError(403, 'account_disabled', '账号已停用，请联系管理员')
        return { ...this.#issue({ handle: current.handle, displayName: current.displayName }, platform), created: false }
      }
      const handle = 'ding_' + randomBytes(10).toString('hex')
      // Random unusable material satisfies the legacy NOT NULL columns; no password login path.
      this.#db.prepare('INSERT INTO users (handle, displayName, salt, verifier) VALUES (?, ?, ?, ?)')
        .run(handle, displayName, randomBytes(16), randomBytes(32))
      this.#db.prepare('INSERT INTO dingtalk_identities (corpId, unionId, handle) VALUES (?, ?, ?)').run(corpId, unionId, handle)
      this.#control(handle, true)
      this.#audit.account('dingtalk-create', handle)
      return { ...this.#issue({ handle, displayName }, platform), created: true }
    })
    notify()
    if (created) this.#teamChanged(corpId)
    return session
  }

  // Called inside the successful sign-in transaction. Older desktop sessions
  // may have only a display platform or no device description at all.
  #issue(user: User, platform: LoginPlatform) {
    const token = randomBytes(32).toString('base64url')
    const hash = digest(token)
    const now = Date.now()
    this.#db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now)
    const replaced = this.#db.prepare(`
      SELECT s.*, d.platform FROM sessions s LEFT JOIN session_devices d USING(hash)
      WHERE s.handle = ? AND (COALESCE(d.platform, 'Desktop') = 'Android') = ?
    `).all(user.handle, Number(platform === 'Android')) as Principal[]
    const retired = replaced.map(session => this.#retire(session))
    this.#db.prepare('INSERT INTO sessions (hash, handle, expires) VALUES (?, ?, ?)')
      .run(hash, user.handle, now + lifetime)
    this.#db.prepare('INSERT INTO session_devices (hash, platform) VALUES (?, ?)').run(hash, platform)
    return { session: { token, user }, notify() { for (const close of retired) close() } }
  }

  authenticate(authorization?: string): Principal {
    const token = /^Bearer ([\w-]{43})$/.exec(authorization ?? '')?.[1]
    if (!token) throw new TeamError(401, 'unauthenticated', '请重新登录团队账号')
    return this.#session(digest(token))
  }

  // Reject a session accidentally pasted as a provider key, without renewing it.
  isSessionToken(value: string) {
    return /^[\w-]{43}$/.test(value) && !!this.#db.prepare('SELECT 1 FROM sessions WHERE hash = ?').get(digest(value))
  }

  #session(hash: Uint8Array): Principal {
    const now = Date.now()
    const session = this.#db.prepare(`
      SELECT s.*, d.platform FROM sessions s JOIN account_summary a USING(handle)
      LEFT JOIN session_devices d USING(hash) WHERE s.hash = ? AND s.expires > ? AND a.enabled
    `).get(hash, now) as Principal | undefined
    if (!session) throw new TeamError(401, 'unauthenticated', '请重新登录团队账号')
    if (session.expires <= now + lifetime - renewalInterval) {
      const renewed = this.#db.prepare(`
        UPDATE sessions SET expires = ? WHERE hash = ? AND expires = ? AND expires > ?
          AND handle IN (SELECT handle FROM account_summary WHERE handle = ? AND enabled)
      `).run(now + lifetime, hash, session.expires, now, session.handle)
      if (!renewed.changes) throw new TeamError(401, 'unauthenticated', '请重新登录团队账号')
      session.expires = now + lifetime
    }
    return session
  }

  // Naming a desktop may refine its display platform, never change its login slot.
  describeDevice(session: Principal, { platform, name }: DesktopDevice) {
    if (session.platform === 'Android') throw new TeamError(403, 'desktop_only', '请在电脑上修改设备名称')
    this.#db.prepare(`
      INSERT INTO session_devices (hash, platform, name) VALUES (?, ?, ?)
      ON CONFLICT(hash) DO UPDATE SET platform = excluded.platform, name = excluded.name
      WHERE platform <> excluded.platform OR name IS NOT excluded.name
    `).run(session.hash, platform, name)
  }

  signedDevices(session: Principal, presence = false): SignedDevice[] {
    const now = Date.now()
    const rows = this.#db.prepare(`
      SELECT s.hash, s.hash = ? AS current, d.platform, d.name
      FROM sessions s LEFT JOIN session_devices d USING(hash)
      WHERE s.handle = ? AND s.expires > ?
      ORDER BY current DESC, s.rowid
    `).all(session.hash, session.handle, now) as (Pick<SignedDevice, 'platform' | 'name'> & { current: number; hash: Uint8Array })[]
    const online = presence && this.#server.onlineLogins(session.handle, new Set(rows.map(loginKey)), now)
    return rows.map(row => ({
      current: !!row.current, platform: row.platform, name: row.name,
      ...(online && { online: !!row.current || online.has(loginKey(row)) }),
    }))
  }

  // A different device may be waiting on a mobile request. Recheck it without
  // extending someone else's login on discovery or message delivery.
  active(session: Principal) {
    return !!this.#db.prepare(`
      SELECT 1 FROM sessions s JOIN account_summary a USING(handle)
      WHERE s.hash = ? AND s.handle = ? AND s.expires > ? AND a.enabled
    `).get(session.hash, session.handle, Date.now())
  }

  // A stream can outlive its initial expiry. Re-read authority before extending
  // it; a disconnected, revoked or expired session must never be recreated.
  heartbeat(session: Principal) {
    if (session.expires <= Date.now() + lifetime - renewalInterval) {
      session.expires = this.#session(session.hash).expires
    }
  }

  // The foreign key closes only this login's task grants. End its live channels
  // and invalidate any affected friends' views only after a successful commit.
  #retire(session: Principal) {
    const peers = grantPeers(this.#db, session)
    this.#db.prepare('DELETE FROM sessions WHERE hash = ?').run(session.hash)
    return () => {
      this.#server.revoke(session)
      if (peers.length) this.#server.refresh(session.handle, ...peers)
    }
  }

  logout(session: Principal) {
    const notify = transaction(this.#db, () => this.#retire(session))
    notify()
  }
}
