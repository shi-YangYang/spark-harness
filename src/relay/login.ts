import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { transaction } from '../shared/database.ts'
import { remoteRelayUrl } from '../shared/environment.ts'
import { TeamError } from '../shared/team.ts'
import type { Accounts } from './accounts.ts'
import type { AdminAudit } from './audit.ts'

export type LoginOptions = { publicHost?: string; httpsPort?: string; dingtalkKey?: string }
export const callbackPath = '/v1/auth/dingtalk/callback'
const identifier = z.string().trim().max(128).regex(/^[a-zA-Z0-9._~-]*$/)
export const loginInput = z.strictObject({
  enabled: z.boolean(), clientId: identifier.optional(), corpId: identifier.optional(),
  clientSecret: z.string().regex(/^[!-~]{1,512}$/).optional(), clearSecret: z.boolean().optional(),
})
type Application = { clientId: string; corpId: string }
type Settings = Application & {
  revision: string; enabled: number; secret: Uint8Array | null; callback: string | null
}

function callbackUrl({ publicHost, httpsPort }: LoginOptions) {
  try {
    const origin = remoteRelayUrl({ SPARK_PUBLIC_HOST: publicHost, SPARK_HTTPS_PORT: httpsPort })
    return origin ? origin + callbackPath : null
  } catch {
    return null // An invalid OAuth origin must not break the password service.
  }
}

function context({ clientId, corpId }: Application) {
  return Buffer.from(JSON.stringify(['spark-dingtalk-v1', clientId, corpId]))
}

function seal(key: Buffer, app: Application, value: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(context(app))
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
}

export class LoginSettings {
  readonly #db: DatabaseSync
  readonly #audit: AdminAudit
  readonly #accounts: Accounts
  readonly #callback: string | null
  readonly #key?: Buffer

  constructor(db: DatabaseSync, audit: AdminAudit, accounts: Accounts, options: LoginOptions) {
    this.#db = db
    this.#audit = audit
    this.#accounts = accounts
    this.#callback = callbackUrl(options)
    if (options.dingtalkKey && /^[a-fA-F0-9]{64}$/.test(options.dingtalkKey)) {
      this.#key = Buffer.from(options.dingtalkKey, 'hex')
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS login_settings (
        id INTEGER PRIMARY KEY CHECK(id = 1), revision TEXT NOT NULL,
        enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), clientId TEXT NOT NULL, corpId TEXT NOT NULL,
        secret BLOB, callback TEXT
      ) STRICT;
      INSERT OR IGNORE INTO login_settings VALUES (1, 'initial', 0, '', '', NULL, NULL);
    `)
    const saved = this.#read()
    // A changed public endpoint or unavailable decryption key requires explicit re-enablement.
    if (saved.enabled && (saved.callback !== this.#callback || this.#issue(saved))) {
      this.save({ enabled: false }, '"' + saved.revision + '"')
    }
  }

  #read() {
    return this.#db.prepare('SELECT * FROM login_settings WHERE id = 1').get() as Settings
  }

  #decrypt(app: Settings) {
    const bytes = app.secret
    if (!this.#key || !bytes) return
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, bytes.subarray(0, 12))
      decipher.setAAD(context(app))
      decipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
    } catch {
      return undefined
    }
  }

  #issue(app: Settings) {
    if (!this.#callback) return '请在中转服务器配置正确的 SPARK_PUBLIC_HOST 和 SPARK_HTTPS_PORT'
    if (!this.#key) return '请在中转服务器配置 64 位十六进制 SPARK_DINGTALK_KEY'
    if (!app.clientId || !app.corpId || !app.secret) return '请填写 Client ID、CorpId 和 Client Secret'
    if (!this.#decrypt(app)) return '无法解密 Client Secret，请恢复原密钥或重新填写'
    return null
  }

  status() {
    const app = this.#read()
    const issue = this.#issue(app)
    return {
      revision: app.revision, password: true,
      dingtalk: {
        enabled: !!app.enabled && !issue, clientId: app.clientId, corpId: app.corpId, hasSecret: !!app.secret,
        callbackUrl: this.#callback, keyConfigured: !!this.#key, ready: !issue, issue,
      },
    }
  }

  current() {
    const app = this.#read()
    const clientSecret = app.enabled && this.#decrypt(app)
    if (!clientSecret || !this.#callback || this.#callback !== app.callback) {
      throw new TeamError(403, 'dingtalk_disabled', '钉钉登录未开启')
    }
    return { clientId: app.clientId, corpId: app.corpId, callbackUrl: this.#callback, clientSecret }
  }

  save(input: z.infer<typeof loginInput>, expected?: string) {
    const notify = transaction(this.#db, () => {
      const saved = this.#read()
      if (expected !== '"' + saved.revision + '"') throw new TeamError(412, 'stale', '登录设置已变化，请刷新后重试')
      const app: Settings = {
        ...saved, enabled: Number(input.enabled), callback: this.#callback,
        clientId: input.clientId ?? saved.clientId, corpId: input.corpId ?? saved.corpId,
      }
      const changedApp = app.clientId !== saved.clientId || app.corpId !== saved.corpId
      if (input.clearSecret) {
        if (input.enabled || input.clientSecret) throw new TeamError(400, 'invalid_input', '请先关闭钉钉登录再清除密钥')
        app.secret = null
      } else if (input.clientSecret) {
        if (!this.#key) throw new TeamError(409, 'key_missing', '请先在中转服务器配置 SPARK_DINGTALK_KEY')
        if (!app.clientId || !app.corpId) throw new TeamError(400, 'invalid_input', '请同时填写 Client ID 和 CorpId')
        app.secret = seal(this.#key, app, input.clientSecret)
      } else if (changedApp && app.secret) {
        throw new TeamError(409, 'secret_required', '更换应用或企业时，请重新填写或清除 Client Secret')
      }
      const issue = this.#issue(app)
      if (app.enabled && issue) throw new TeamError(409, 'not_configured', issue)
      if (!changedApp && saved.enabled === app.enabled && app.secret === saved.secret) return
      this.#db.prepare(`
        UPDATE login_settings SET revision = ?, enabled = ?, clientId = ?, corpId = ?, secret = ?, callback = ? WHERE id = 1
      `).run(randomUUID(), app.enabled, app.clientId, app.corpId, app.secret, app.callback)
      if (changedApp || (!saved.secret && app.secret)) this.#audit.login('configure')
      if (saved.secret && input.clientSecret) this.#audit.login('rotate')
      if (saved.secret && !app.secret) this.#audit.login('clear')
      if (saved.enabled !== app.enabled) this.#audit.login(app.enabled ? 'enable' : 'disable')
      return this.#accounts.revokeEnterprise()
    })
    notify?.()
    return !!notify
  }
}
