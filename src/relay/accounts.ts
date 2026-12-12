import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { TeamError, type Credentials, type Registration, type User } from '../shared/team.ts'
import { transaction } from '../shared/database.ts'

const lifetime = 30 * 24 * 3600_000

function digest(secret: string) {
  return createHash('sha256').update(secret).digest()
}

function derive(password: string, salt: Uint8Array) {
  const cost = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, cost, (err, key) => err ? reject(err) : resolve(key))
  })
}

export type Principal = { handle: string; hash: Uint8Array; expires: number }

export class Accounts {
  readonly #db: DatabaseSync
  readonly #invite?: Buffer
  #active = 0

  constructor(db: DatabaseSync, invite?: string) {
    this.#db = db
    this.#invite = invite ? digest(invite) : undefined
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        handle TEXT PRIMARY KEY, displayName TEXT NOT NULL, salt BLOB NOT NULL, verifier BLOB NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sessions (
        hash BLOB PRIMARY KEY, handle TEXT NOT NULL REFERENCES users, expires INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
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

  async register({ handle, displayName, password, invite }: Registration) {
    if (this.#invite && !timingSafeEqual(this.#invite, digest(invite ?? ''))) {
      throw new TeamError(403, 'invite', '请填写正确的团队邀请码')
    }
    const salt = randomBytes(16)
    const verifier = await this.#derive(password, salt)
    return transaction(this.#db, () => {
      const result = this.#db.prepare(`
        INSERT INTO users (handle, displayName, salt, verifier) VALUES (?, ?, ?, ?)
        ON CONFLICT(handle) DO NOTHING
      `).run(handle, displayName, salt, verifier)
      if (!result.changes) throw new TeamError(409, 'taken', '账号已被使用')
      return this.#issue({ handle, displayName })
    })
  }

  async login({ handle, password }: Credentials) {
    const record = this.#db.prepare('SELECT displayName, salt, verifier FROM users WHERE handle = ?')
      .get(handle) as { displayName: string; salt: Uint8Array; verifier: Uint8Array } | undefined
    // Missing accounts still incur the password derivation cost.
    const key = await this.#derive(password, record?.salt ?? randomBytes(16))
    if (!record || !timingSafeEqual(key, record.verifier)) {
      throw new TeamError(401, 'credentials', '账号或密码不正确')
    }
    return transaction(this.#db, () => this.#issue({ handle, displayName: record.displayName }))
  }

  #issue(user: User) {
    const token = randomBytes(32).toString('base64url')
    const now = Date.now()
    this.#db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now)
    this.#db.prepare('INSERT INTO sessions (hash, handle, expires) VALUES (?, ?, ?)')
      .run(digest(token), user.handle, now + lifetime)
    return { token, user }
  }

  authenticate(authorization?: string): Principal {
    const token = /^Bearer ([\w-]{43})$/.exec(authorization ?? '')?.[1]
    const session = token && this.#db.prepare('SELECT * FROM sessions WHERE hash = ? AND expires > ?')
      .get(digest(token), Date.now())
    if (!session) throw new TeamError(401, 'unauthenticated', '请重新登录团队账号')
    return session as Principal
  }

  logout(session: Principal) {
    this.#db.prepare('DELETE FROM sessions WHERE hash = ?').run(session.hash)
  }
}
