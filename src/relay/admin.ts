import { createHash, timingSafeEqual } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { z } from 'zod'
import { MAX_DESKTOP_BYTES, MAX_INSTALLER_BYTES } from '../shared/desktop-release.ts'
import { MAX_BUNDLE_BYTES } from '../shared/release-bundle.ts'
import { displayNameSchema, handleSchema, passwordSchema, TeamError } from '../shared/team.ts'
import type { Accounts } from './accounts.ts'
import type { AdminAudit } from './audit.ts'
import type { UploadSource } from './desktop-files.ts'
import type { DesktopReleases } from './desktop-releases.ts'
import { installerChannel, type Installers, installerVersion } from './installers.ts'
import type { DingTalkLogin } from './dingtalk.ts'
import { adminCredentials, json, Limits, parse, readJson } from './http.ts'
import { loginInput, type LoginOptions, type LoginSettings } from './login.ts'
import { officialInput, type OfficialSettings } from './official-settings.ts'
import type { createReleaseBundle } from './release-bundle.ts'
import { releaseStatuses } from './release-catalog.ts'
import { uploadPlan, type Uploads } from './uploads.ts'

// Older callers may still supply a public key. Only guard against reusing it as the admin password.
export type AdminOptions = LoginOptions & { adminPassword?: string; updatePublicKey?: string }
type AdminServices = {
  audit: AdminAudit; accounts: Accounts; login: LoginSettings; dingtalk: DingTalkLogin
  official: OfficialSettings; officialChanged: () => void
  desktop: Map<string, DesktopReleases>; installers: Installers; bundle: ReturnType<typeof createReleaseBundle>
  uploads: Uploads
}
const assets = new URL(import.meta.url.endsWith('.ts') ? '../../dist/admin/' : '../../admin/', import.meta.url)
const files = new Map([
  ['/myadmin', ['index.html', 'text/html; charset=utf-8']],
  ['/myadmin/admin.js', ['admin.js', 'text/javascript; charset=utf-8']],
  ['/myadmin/admin.css', ['admin.css', 'text/css; charset=utf-8']],
  ['/myadmin/spark.svg', ['spark.svg', 'image/svg+xml']],
  ['/download/', ['download.html', 'text/html; charset=utf-8']],
  ['/download/download.js', ['download.js', 'text/javascript; charset=utf-8']],
  ['/download/download.css', ['download.css', 'text/css; charset=utf-8']],
  ['/download/spark.svg', ['spark.svg', 'image/svg+xml']],
])
const withdrawal = z.strictObject({ id: z.string().regex(/^[a-f0-9]{64}$/) })
const pagination = z.strictObject({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})
const releaseQuery = pagination.extend({
  q: z.string().trim().max(128).default(''), status: z.enum([...releaseStatuses, 'all']).default('all'),
})
const auditQuery = pagination.extend({ category: z.enum(['all', 'release', 'account', 'login', 'official']).default('all') })
const accountQuery = pagination.extend({
  q: z.string().trim().max(128).default(''), source: z.enum(['all', 'local', 'dingtalk']).default('all'),
  status: z.enum(['all', 'enabled', 'disabled']).default('all'),
})
const reset = z.strictObject({ password: passwordSchema.refine(value => value.isWellFormed()) })
const account = reset.extend({ handle: handleSchema, displayName: displayNameSchema.refine(value => value.isWellFormed()) })
const activation = z.strictObject({ enabled: z.boolean() })
const text = (max: number) => z.string().trim().max(max).refine(value => value.isWellFormed() && !value.includes('\0'))
const metadata = z.strictObject({ title: text(80).refine(value => !/[\r\n]/.test(value)), remark: text(512) })
const metadataHelp = '内部标题限单行 80 字，备注限 512 字；更新内容只能通过上传整包替换'
const digest = (value: string) => createHash('sha256').update(value).digest()
const passwordFailureLimit = 12

// Optional URI-encoded JSON in a header keeps the signed body byte-for-byte unchanged.
function draftMetadata(req: IncomingMessage) {
  const header = req.headers['x-spark-release-metadata']
  if (header === undefined) return
  let data: unknown
  try { data = JSON.parse(decodeURIComponent(String(header))) }
  catch { throw new TeamError(400, 'invalid_input', metadataHelp) }
  return parse(metadata, data, metadataHelp)
}

// Initiation checks the same destination and revision as final submission.
// Each publisher still rechecks its own preconditions in the write transaction.
function uploadTarget(path: string, req: IncomingMessage, { bundle, desktop, installers }: AdminServices) {
  const expected = req.headers['if-match']
  const check = () => bundle.match(expected)
  if (path === 'bundle') return {
    check, method: 'POST', maximum: MAX_BUNDLE_BYTES,
    async write(source: UploadSource) {
      await bundle.publish(source, expected)
      return bundle.status()
    },
  }
  const direct = /^installers\/([^/]+)\/([^/]+)$/.exec(path)
  if (direct) {
    const channel = installerChannel(desktop, direct[1])
    if (!channel) throw new TeamError(404, 'not_found', '不支持此平台')
    const version = parse(installerVersion(channel.target), direct[2], '请检查安装包版本号')
    return {
      check, method: 'POST', maximum: MAX_INSTALLER_BYTES,
      async write(source: UploadSource) {
        await installers.publish(source, channel, version, check)
        return bundle.status()
      },
    }
  }
  const draft = /^desktop\/([^/]+)\/drafts(?:\/([a-f0-9]{64}))?$/.exec(path)
  if (draft) {
    const channel = desktop.get(draft[1])
    if (!channel) throw new TeamError(404, 'not_found', '不支持此平台')
    const fields = draftMetadata(req)
    return {
      check: () => channel.match(expected), method: draft[2] ? 'PUT' : 'POST', maximum: MAX_DESKTOP_BYTES,
      async write(source: UploadSource) {
        const id = await channel.saveDraft(source, expected, draft[2], fields)
        return channel.detail(id)
      },
    }
  }
}

function revisionResponse(res: ServerResponse, data: { revision: string }, status = 200) {
  res.setHeader('ETag', '"' + data.revision + '"')
  json(res, data, status)
}

const compress = promisify(gzip)

function prefersGzip(header = '') {
  let gzip = 0
  let identity = 0
  for (const item of header.split(',')) {
    const match = /^(gzip|identity)(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(item.trim())
    if (!match) continue
    const quality = Number(match[2] ?? 1)
    if (match[1].toLowerCase() === 'gzip') gzip = quality
    else identity = quality
  }
  return gzip > 0 && gzip >= identity
}

async function readAsset(file: URL, compressed: boolean) {
  const source = await readFile(file)
  const data = compressed ? await compress(source) : source
  return { data, etag: '"' + createHash('sha256').update(data).digest('hex') + '"' }
}

// One in-flight or completed read per allowlisted file and encoding, local to this relay.
type AssetCache = Map<string, { version: string; content: ReturnType<typeof readAsset> }>

async function cachedAsset(cache: AssetCache, name: string, compressed: boolean) {
  const file = new URL(name, assets)
  const { ino, size, mtimeNs, ctimeNs } = await stat(file, { bigint: true })
  const version = `${ino}:${size}:${mtimeNs}:${ctimeNs}`
  const key = compressed ? name + '.gz' : name
  const previous = cache.get(key)
  if (previous?.version === version) return previous.content
  const content = readAsset(file, compressed)
  cache.set(key, { version, content })
  try { return await content }
  catch (error) {
    if (cache.get(key)?.content === content) cache.delete(key)
    throw error
  }
}

async function servePage(res: ServerResponse, path: string, cache: AssetCache) {
  if (path === '/' || path === '/download') return res.writeHead(308, { Location: '/download/' }).end()
  if (path === '/myadmin/') return res.writeHead(308, { Location: '/myadmin' }).end()
  const entry = files.get(path)
  if (!entry) throw new TeamError(404, 'not_found', '页面不存在')
  const [name, type] = entry
  const headers = {
    'Content-Type': type,
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  }
  if (!name.endsWith('.js') && !name.endsWith('.css')) {
    const data = await readFile(new URL(name, assets))
    return res.writeHead(200, headers).end(data)
  }
  const compressed = prefersGzip(res.req.headers['accept-encoding'])
  const { data, etag } = await cachedAsset(cache, name, compressed)
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Vary', 'Accept-Encoding')
  res.setHeader('ETag', etag)
  if (compressed) res.setHeader('Content-Encoding', 'gzip')
  const ifNoneMatch = res.req.headers['if-none-match']?.trim()
  const unchanged = ifNoneMatch === '*' || ifNoneMatch?.split(',').some(item => {
    const tag = item.trim()
    return tag === etag || tag === 'W/' + etag
  })
  if (unchanged) return res.writeHead(304, headers).end()
  res.setHeader('Content-Length', data.length)
  res.writeHead(200, headers).end(res.req.method === 'HEAD' ? undefined : data)
}

function adminDigest({ adminPassword, dingtalkKey, updatePublicKey }: AdminOptions) {
  if (!adminPassword) return
  if (!adminPassword.trim() || !adminPassword.isWellFormed() || /\p{Cc}/u.test(adminPassword)) {
    throw new Error('管理员密码 SPARK_ADMIN_PASSWORD 不能全为空白或包含控制字符、无效 Unicode 字符')
  }
  if (adminPassword.toLowerCase() === dingtalkKey?.toLowerCase() || adminPassword === updatePublicKey) {
    throw new Error('管理员密码 SPARK_ADMIN_PASSWORD 不得复用钉钉加密密钥或更新公钥')
  }
  return digest(adminCredentials(adminPassword))
}

export function createAdmin(options: AdminOptions) {
  const passwordDigest = adminDigest(options)
  const limits = new Limits()
  const assetCache: AssetCache = new Map()

  return async (req: IncomingMessage, res: ServerResponse, url: URL, services: AdminServices) => {
    const path = url.pathname
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const route = req.method + ' ' + path
    const { desktop, installers, bundle, uploads, audit, accounts, login, dingtalk } = services
    if ((req.method === 'GET' || req.method === 'HEAD') && !path.startsWith('/v1/')) return servePage(res, path, assetCache)
    if (route === 'GET /v1/downloads') {
      limits.take('installer-list:' + req.socket.remoteAddress, 600)
      return json(res, await bundle.downloads())
    }
    const download = /^\/v1\/downloads\/([^/]+)\/([a-f0-9]{64})$/.exec(path)
    if ((req.method === 'GET' || req.method === 'HEAD') && download) {
      const channel = installerChannel(desktop, download[1])
      if (!channel) throw new TeamError(404, 'not_found', '不支持此平台')
      limits.take('desktop-download:' + req.socket.remoteAddress, 60)
      return installers.download(channel, download[2], res)
    }
    const update = /^\/v1\/updates\/desktop\/([^/]+)\/(?:latest|packages\/([a-f0-9]{64}))$/.exec(path)
    if (req.method === 'GET' && update) {
      const channel = desktop.get(update[1])
      if (!channel) throw new TeamError(404, 'not_found', '不支持此平台')
      if (update[2]) {
        limits.take('desktop-download:' + req.socket.remoteAddress, 60)
        return channel.download(update[2], res)
      }
      limits.take('desktop-latest:' + req.socket.remoteAddress, 600)
      const manifest = await channel.latest()
      if (!manifest) return res.writeHead(204).end()
      return json(res, manifest)
    }
    // Older clients still poll for workbench updates. Only full desktop updates are available.
    if (route === 'GET /v1/updates/latest') return res.writeHead(204).end()
    if (!path.startsWith('/v1/admin/')) throw new TeamError(404, 'not_found', '接口不存在')

    // Never use forwarded client addresses or accept a team session as an administrator.
    const peer = req.socket.remoteAddress
    // Compare the exact canonical encoding, not a permissive Base64 decode.
    const headers = req.headersDistinct.authorization
    const basic = headers?.length === 1 && /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(headers[0])?.[1]
    // Check before comparing: a correct guess must not bypass the failure limit.
    const attempts = 'admin-password:' + peer
    if (basic) limits.check(attempts, passwordFailureLimit)
    if (!passwordDigest || !basic || !timingSafeEqual(passwordDigest, digest(basic))) {
      if (basic) limits.take(attempts, passwordFailureLimit)
      else limits.take('admin-auth:' + peer, 60)
      throw new TeamError(401, 'admin_auth', '管理员密码错误或中转未开启管理访问')
    }
    const part = /^\/v1\/admin\/uploads\/([a-f0-9-]{36})(?:\/(\d{1,10}))?$/.exec(path)
    if (part && req.method === 'PUT' && part[2] !== undefined) {
      // Up to 513 chunks per bundle. Never exhaust the budget for real writes.
      limits.take('admin-chunk:' + peer, 2048)
      return json(res, await uploads.put(req, part[1], Number(part[2])))
    }
    if (req.method === 'GET') limits.take('admin-read:' + peer, 600)
    else limits.take('admin-write:' + peer, 60)

    if (part && part[2] === undefined) {
      if (req.method === 'GET') return json(res, uploads.status(part[1]))
      if (req.method === 'DELETE') {
        uploads.cancel(part[1])
        return json(res, { ok: true })
      }
    }
    if (req.method === 'POST' || req.method === 'PUT') {
      const plan = route === 'POST /v1/admin/uploads' ? parse(uploadPlan, await readJson(req)) : undefined
      const key = plan?.path ?? path.slice('/v1/admin/'.length)
      const target = uploadTarget(key, req, services)
      if (plan) {
        if (!target) throw new TeamError(400, 'invalid_input', '上传目标无效')
        target.check()
        return json(res, uploads.start(req, plan, target.maximum))
      }
      if (target?.method === req.method) {
        const result = await uploads.publish(req, key, target.write)
        return revisionResponse(res, result, req.method === 'PUT' ? 200 : 201)
      }
    }
    const expected = req.headers['if-match']
    const installer = /^\/v1\/admin\/installers\/([^/]+)\/([^/]+)$/.exec(path)
    if (installer && req.method === 'DELETE') {
      const channel = installerChannel(desktop, installer[1])
      if (!channel) throw new TeamError(404, 'not_found', '不支持此平台')
      const version = parse(installerVersion(channel.target), installer[2], '请检查安装包版本号')
      await installers.withdraw(channel.target, version, () => bundle.match(expected))
      return revisionResponse(res, await bundle.status())
    }
    if (route === 'GET /v1/admin/bundle') return revisionResponse(res, await bundle.status())
    if (route === 'GET /v1/admin/accounts') {
      return json(res, accounts.list(parse(accountQuery, Object.fromEntries(url.searchParams))))
    }
    if (route === 'POST /v1/admin/accounts') {
      const input = parse(account, await readJson(req), '账号需为 3 至 32 位小写字母、数字、下划线或短横线，昵称 1 至 48 位，密码 8 至 256 位')
      return revisionResponse(res, await accounts.create(input), 201)
    }
    const member = /^\/v1\/admin\/accounts\/([a-z0-9_-]{3,32})(\/password)?$/.exec(path)
    if (member && !member[2] && req.method === 'PATCH') {
      const { enabled } = parse(activation, await readJson(req))
      const updated = accounts.setEnabled(member[1], enabled, expected)
      if (updated.source === 'dingtalk') dingtalk.clear()
      return revisionResponse(res, updated)
    }
    if (member?.[2] && req.method === 'POST') {
      const { password } = parse(reset, await readJson(req), '密码需为 8 至 256 位')
      return revisionResponse(res, await accounts.resetPassword(member[1], password, expected))
    }
    if (route === 'PUT /v1/admin/login') {
      const input = parse(loginInput, await readJson(req), '请检查钉钉应用、企业 ID 与密钥格式')
      if (login.save(input, expected)) dingtalk.clear()
      return revisionResponse(res, login.status())
    }
    if (route === 'GET /v1/admin/login') return revisionResponse(res, login.status())
    if (path === '/v1/admin/official' && (req.method === 'GET' || req.method === 'PUT')) {
      if (url.search) throw new TeamError(400, 'invalid_input', 'spark订阅不接受地址参数')
      if (req.method === 'PUT') {
        const input = parse(officialInput, await readJson(req), '请检查 OpenCode Go API Key 格式')
        services.official.save(input, expected)
        services.officialChanged()
      }
      return revisionResponse(res, services.official.status())
    }
    if (route === 'GET /v1/admin/audit') {
      return json(res, audit.list(parse(auditQuery, Object.fromEntries(url.searchParams))))
    }
    const platform = /^\/v1\/admin\/desktop\/([^/]+)\/(.+)$/.exec(path)
    if (!platform) throw new TeamError(404, 'not_found', '接口不存在')
    const channel = desktop.get(platform[1])
    if (!channel) throw new TeamError(404, 'not_found', '不支持此平台')
    const resource = platform[2]
    if (req.method === 'GET' && resource === 'releases') {
      return revisionResponse(res, await channel.status(parse(releaseQuery, Object.fromEntries(url.searchParams))))
    }
    const record = /^(drafts|releases)\/([a-f0-9]{64})$/.exec(resource)
    const publishDraft = req.method === 'POST' && /^drafts\/([a-f0-9]{64})\/publish$/.exec(resource)
    if (record) {
      const kind = record[1] === 'drafts' ? 'draft' : 'release'
      const id = record[2]
      if (req.method === 'GET' && kind === 'release') return revisionResponse(res, await channel.detail(id))
      if (req.method === 'PATCH') {
        channel.edit(id, kind, parse(metadata, await readJson(req), metadataHelp), expected)
        return revisionResponse(res, await channel.detail(id))
      }
      if (req.method !== 'DELETE') throw new TeamError(404, 'not_found', '接口不存在')
      await channel.remove(id, kind, expected)
    } else if (req.method === 'POST' && resource === 'releases') {
      await channel.publish(req, expected)
    } else if (publishDraft) {
      await channel.publish(publishDraft[1], expected)
    } else if (req.method === 'POST' && resource === 'withdraw') {
      const { id } = parse(withdrawal, await readJson(req))
      await channel.withdraw(id, expected)
    } else {
      throw new TeamError(404, 'not_found', '接口不存在')
    }
    return revisionResponse(res, await channel.status(), resource === 'releases' ? 201 : 200)
  }
}
