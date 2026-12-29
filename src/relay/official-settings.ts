import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync, realpathSync, writeFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { transaction } from '../shared/database.ts'
import { GO_DEFAULT_MODEL } from '../shared/model-endpoint.ts'
import { TeamError } from '../shared/team.ts'
import type { Accounts } from './accounts.ts'
import type { AdminAudit } from './audit.ts'
import { adminCredentials } from './http.ts'

export const OFFICIAL_KEY_MAX = 512
export const OFFICIAL_KEY_CHAR = /[A-Za-z0-9._~+/-]/
export const officialInput = z.strictObject({
  key: z.string().trim().max(OFFICIAL_KEY_MAX).regex(new RegExp(`^${OFFICIAL_KEY_CHAR.source}+={0,2}$`)),
})
type Saved = { revision: string; secret: Uint8Array | null }
const storageError = () => new TeamError(503, 'official_storage', '无法安全读写密钥，请检查服务器上的密钥文件和权限')
const context = (revision: string) => Buffer.from('spark-official-opencode-go-v1:' + revision)
const reservedDigest = (value: string) => createHash('sha256').update(value.toLowerCase()).digest('hex')

// Only a first save may create the file. Never replace a missing or damaged
// protection key for a database that already contains a sealed credential.
function protectionKey(path: string, initial: boolean) {
  if (!constants.O_NOFOLLOW || !process.getuid) throw storageError()
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat && initial) {
    const file = openSync(path, 'wx', 0o600)
    try {
      writeFileSync(file, randomBytes(32))
      fsyncSync(file)
    } finally { closeSync(file) }
  } else if (!stat?.isFile()) throw storageError()
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(file)
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() ||
      (info.mode & 0o7777) !== 0o600 || info.size !== 32) throw storageError()
    const key = Buffer.alloc(32)
    if (readSync(file, key) !== key.length) throw storageError()
    return key
  } finally { closeSync(file) }
}

function seal(key: Buffer, revision: string, secret: string) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(context(revision))
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted])
}

function unseal(key: Buffer, revision: string, secret: Uint8Array) {
  const decipher = createDecipheriv('aes-256-gcm', key, secret.subarray(0, 12))
  decipher.setAAD(context(revision))
  decipher.setAuthTag(secret.subarray(12, 28))
  return Buffer.concat([decipher.update(secret.subarray(28)), decipher.final()]).toString('utf8')
}

export class OfficialSettings {
  readonly #db: DatabaseSync
  readonly #audit: AdminAudit
  readonly #accounts: Accounts
  readonly #reserved: string[]
  readonly #protection: Buffer | string

  constructor(db: DatabaseSync, audit: AdminAudit, accounts: Accounts,
    { database, adminPassword, dingtalkKey }: { database: string; adminPassword?: string; dingtalkKey?: string }) {
    this.#db = db
    this.#audit = audit
    this.#accounts = accounts
    // API keys are trimmed on input; Basic credentials encode the exact password.
    this.#reserved = [adminPassword?.trim(), adminPassword && adminCredentials(adminPassword), dingtalkKey]
      .flatMap(value => value ? [reservedDigest(value)] : [])
    this.#protection = database === ':memory:' ? randomBytes(32) : realpathSync(database) + '.official.key'
    db.exec(`
      CREATE TABLE IF NOT EXISTS official_subscription (
        id INTEGER PRIMARY KEY CHECK(id = 1), revision TEXT NOT NULL, secret BLOB
      ) STRICT;
      INSERT OR IGNORE INTO official_subscription VALUES (1, 'initial', NULL);
    `)
  }

  #read() {
    return this.#db.prepare('SELECT revision, secret FROM official_subscription WHERE id = 1').get() as Saved
  }

  #key(initial: boolean) {
    return typeof this.#protection === 'string' ? protectionKey(this.#protection, initial) : this.#protection
  }

  #reservedKey(value: string) {
    return this.#reserved.includes(reservedDigest(value)) || this.#accounts.isSessionToken(value)
  }

  current(saved = this.#read()) {
    if (!saved.secret) return
    try {
      const credential = unseal(this.#key(false), saved.revision, saved.secret)
      if (!this.#reservedKey(credential)) return credential
    } catch {
      return undefined
    }
  }

  status() {
    const saved = this.#read()
    return {
      revision: saved.revision, model: GO_DEFAULT_MODEL, configured: !!saved.secret, available: !!this.current(saved),
    }
  }

  save({ key }: z.infer<typeof officialInput>, expected?: string) {
    transaction(this.#db, () => {
      const saved = this.#read()
      if (expected !== '"' + saved.revision + '"') throw new TeamError(412, 'stale', 'spark订阅已变化，请刷新后重试')
      if (this.#reservedKey(key)) throw new TeamError(400, 'invalid_input', '请使用独立的 OpenCode Go API Key')
      const revision = randomUUID()
      let secret
      try {
        const protection = this.#key(!saved.secret)
        if (saved.secret) unseal(protection, saved.revision, saved.secret)
        secret = seal(protection, revision, key)
      } catch { throw storageError() }
      this.#db.prepare('UPDATE official_subscription SET revision = ?, secret = ? WHERE id = 1').run(revision, secret)
      this.#audit.official(saved.secret ? 'rotate' : 'configure')
    })
  }
}
