import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { dirname, isAbsolute } from 'node:path'
import { z } from 'zod'
import { openDatabase } from '../shared/database.ts'
import { developmentMember } from '../shared/environment.ts'
import {
  TeamError, accessRequestInput, desktopDevice, friendRemoval, friendRequest, handleSchema, idSchema, messageInput,
  agentOnly, channelSchema, developmentPassword, loginSchema, taskAccessInput, taskUpgradeRequired, teamMemberQuery,
} from '../shared/team.ts'
import { Accounts } from './accounts.ts'
import { createAdmin, type AdminOptions } from './admin.ts'
import { AdminAudit } from './audit.ts'
import { Contacts } from './contacts.ts'
import { createDesktopReleases } from './desktop-releases.ts'
import { DingTalkLogin } from './dingtalk.ts'
import { RelayServer } from './events.ts'
import {
  conditionalJson, json, limitBodyTime, Limits, loginPlatform, parse, readJson, relayHeaderSize, respondError, TRANSFER_TIMEOUT,
} from './http.ts'
import { LoginSettings } from './login.ts'
import { Messages } from './messages.ts'
import { MobileRelay } from './mobile.ts'
import { OfficialRelay } from './official.ts'
import { OfficialSettings } from './official-settings.ts'
import { createReleaseBundle } from './release-bundle.ts'
import { Uploads } from './uploads.ts'

const credentials = loginSchema()
const authHelp = '账号需为 3 至 32 位小写字母、数字、下划线或短横线，密码需为 8 至 256 位'
// Older SDK callers without a friendshipId still address the current friendship.
const relationship = z.discriminatedUnion('action', [friendRequest, friendRemoval.partial({ friendshipId: true })])
const conversation = z.strictObject({ peer: handleSchema, friendshipId: z.uuid().optional() })
const agentReply = conversation.required().extend({ clientId: messageInput.shape.clientId })
const cursor = conversation.extend({ through: idSchema, channel: channelSchema.optional() })
const limit = z.coerce.number().int().min(1).max(100)
const history = conversation.extend({
  before: z.coerce.number().int().positive().optional(), limit: limit.default(50),
})
const pending = z.strictObject({ after: z.coerce.number().int().nonnegative().default(0), limit: limit.default(100) })
const directory = z.strictObject({
  q: teamMemberQuery.shape.q.default(''),
  page: z.coerce.number().pipe(teamMemberQuery.shape.page).default(1),
  limit: z.coerce.number().pipe(teamMemberQuery.shape.limit).default(30),
})

export type RelayOptions = AdminOptions & { database: string }

export function createRelay(options: RelayOptions): Server {
  return initialize(options).server
}

const loopback = (host: string) => host === '127.0.0.1' || host === '::1'

/** Source desktop only. Provision before listening; only the handle reaches the workbench. */
export async function createDevelopmentRelay(options: RelayOptions, host: string) {
  const member = import.meta.filename.endsWith('.ts') && loopback(host) && isAbsolute(options.database)
    ? developmentMember(dirname(options.database)) : undefined
  if (!member) return { server: createRelay(options), developmentHandle: undefined }
  const { handle, password } = parse(z.object({ handle: handleSchema, password: developmentPassword.optional() }),
    member, '请检查开发目录中的测试账号和初始密码（3 至 256 位）')
  const { server, accounts } = initialize(options, handle)
  try {
    // Avoid repeating scrypt at every startup. A concurrent launch can still win the insert.
    if (password && !accounts.has(handle)) await accounts.create({ handle, displayName: handle, password })
  } catch (error) {
    if (!(error instanceof TeamError && error.code === 'taken')) {
      server.close()
      throw error
    }
  }
  return { server, developmentHandle: handle }
}

function initialize(options: RelayOptions, developmentHandle?: string) {
  const localLogin = developmentHandle && loginSchema(developmentHandle)
  const admin = createAdmin(options)
  const db = openDatabase(options.database)
  const audit = new AdminAudit(db)
  const desktop = createDesktopReleases(db, audit, options.database)
  const bundle = createReleaseBundle(db, desktop)
  const uploads = new Uploads(desktop.files)
  const limits = new Limits()

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = URL.parse(req.url!, 'http://relay')
    if (!url) throw new TeamError(400, 'invalid_url', '无效的请求地址')
    const route = req.method + ' ' + url.pathname
    if (route === 'GET /healthz') return json(res, { ok: true })
    if (route === 'POST /v1/register') throw new TeamError(410, 'registration_closed', '请联系管理员开通团队账号')
    if (url.pathname.startsWith('/v1/auth/')) return dingtalk.route(req, res, url)
    const path = url.pathname
    if (route === 'GET /' || route === 'HEAD /' || path === '/myadmin' || path.startsWith('/myadmin/') ||
      path === '/admin' || path.startsWith('/admin/') || path === '/download' || path.startsWith('/download/') ||
      path === '/v1/downloads' || path.startsWith('/v1/downloads/') ||
      path.startsWith('/v1/admin/') || path.startsWith('/v1/updates/')) {
      return admin(req, res, url, {
        desktop: desktop.channels, installers: desktop.installers, bundle, uploads, audit, accounts, login, dingtalk, official,
        officialChanged: () => server.refreshOfficial(),
      })
    }
    if (path === '/v1/official' || path.startsWith('/v1/official/')) {
      return inference.route(req, res, accounts.authenticate(req.headers.authorization))
    }
    const body = req.method === 'POST' ? await readJson(req) : undefined
    if (route === 'POST /v1/login') {
      // Only trust the actual TCP peer, not client-supplied forwarding headers.
      limits.take('auth:' + req.socket.remoteAddress, 120)
      const address = localLogin && server.address()
      const local = localLogin && address && typeof address === 'object' && loopback(address.address)
      const input = local ? parse(localLogin, body, '请检查账号和密码格式') : parse(credentials, body, authHelp)
      limits.take('login:' + input.handle, 12)
      return json(res, await accounts.login(input, loginPlatform(req)))
    }

    const session = accounts.authenticate(req.headers.authorization)
    const me = session.handle
    if (path.startsWith('/v1/mobile/')) {
      // A burst of mobile refreshes must not consume the logout or SSE budget.
      limits.take('mobile:' + me, 1200)
      if (!server.listening) {
        res.shouldKeepAlive = false
        throw new TeamError(503, 'stopping', '中转服务正在关闭')
      }
      if (developmentHandle === me) throw new TeamError(403, 'mobile_disabled', '开发测试账号不支持手机连接')
      if (url.search) throw new TeamError(400, 'invalid_input', '手机连接不接受地址参数')
      return mobile.route(session, route, body, res)
    }
    limits.take('user:' + me, 1200)
    // Validate every occurrence before Object.fromEntries can discard an earlier value.
    if (url.searchParams.getAll('channel').some(value => value !== 'agent')) throw agentOnly()
    switch (route) {
      case 'POST /v1/logout':
        accounts.logout(session)
        return json(res, { ok: true })
      case 'GET /v1/session':
        return json(res, { handle: me })
      case 'POST /v1/session/device':
        accounts.describeDevice(session, parse(desktopDevice, body))
        return json(res, { ok: true })
      case 'GET /v1/devices':
        if (url.search) throw new TeamError(400, 'invalid_input', '设备列表不接受地址参数')
        return json(res, accounts.signedDevices(session, req.headers['x-spark-device-presence'] === '1'))
      case 'GET /v1/events':
        return server.subscribe(session, res, () => accounts.heartbeat(session))
      case 'GET /v1/snapshot': {
        const snapshot = contacts.snapshot(session, {
          agentAccess: url.searchParams.get('agentAccess') === '1', askRevision: url.searchParams.get('askRevision') === '1',
          channels: url.searchParams.get('channels') === '1', taskAccess: url.searchParams.get('taskAccess') === '1',
          accessRequest: req.headers['x-spark-access-request'] === '1',
        })
        // Older clients reject unknown fields in the snapshot.
        if (req.headers['x-spark-team-directory'] === '1') snapshot.teamRevision = accounts.teamRevision(session)
        return json(res, snapshot)
      }
      case 'GET /v1/team-members': {
        limits.take('directory:' + me, 120)
        if (url.searchParams.size !== new Set(url.searchParams.keys()).size) {
          throw new TeamError(400, 'invalid_input', '请求参数重复')
        }
        const query = parse(directory, Object.fromEntries(url.searchParams))
        return json(res, accounts.teamMembers(session, query))
      }
      case 'POST /v1/agent-access':
        throw taskUpgradeRequired()
      case 'POST /v1/access-request': {
        limits.take('contacts:' + me, 60)
        if (url.search) throw new TeamError(400, 'invalid_input', '访问申请不接受地址参数')
        const input = parse(accessRequestInput, body)
        if (contacts.accessRequest(session, input)) server.refresh(me, input.peer)
        return json(res, { ok: true })
      }
      case 'POST /v1/task-access': {
        limits.take('contacts:' + me, 60)
        const input = parse(taskAccessInput, body)
        const grant = contacts.taskAccess(session, input)
        if (grant.revision !== input.revision) server.refresh(me, input.peer)
        return json(res, grant)
      }
      case 'POST /v1/friend': {
        limits.take('contacts:' + me, 60)
        const input = parse(relationship, body)
        contacts.change(me, input.action, input.handle, input.action === 'remove' ? input.friendshipId : undefined)
        server.refresh(me, input.handle)
        return json(res, { ok: true })
      }
      case 'GET /v1/history': {
        url.searchParams.delete('channel')
        const query = parse(history, Object.fromEntries(url.searchParams))
        return json(res, messages.history(me, query.peer, query.limit, query.before, query.friendshipId))
      }
      case 'GET /v1/agent-reply': {
        const { peer, friendshipId, clientId } = parse(agentReply, Object.fromEntries(url.searchParams))
        return json(res, messages.agentReply(me, peer, friendshipId, clientId))
      }
      case 'GET /v1/pending': {
        const { after, limit } = parse(pending, Object.fromEntries(url.searchParams))
        const tasks = req.headers['x-spark-task-access'] === '1'
        if (tasks) res.setHeader('X-Spark-Task-Access', '1')
        const rows = tasks ? messages.pending(session, after, limit) : []
        return conditionalJson(res, rows, session.hash, JSON.stringify([route, me, after, limit, { tasks }]))
      }
      case 'POST /v1/send': {
        const input = parse(messageInput, body, '只支持 Agent 聊天，消息不能为空，最多 16384 个字符，请检查发送参数')
        limits.take('send:' + me, 240)
        const { message, created } = messages.send(session, input)
        if (created) server.refresh(me, message.to)
        return json(res, message, created ? 201 : 200)
      }
      case 'POST /v1/read': {
        const { peer, through, friendshipId } = parse(cursor, body)
        if (messages.read(me, peer, through, friendshipId)) server.refresh(me)
        return json(res, { ok: true })
      }
      default:
        throw new TeamError(404, 'not_found', '接口不存在')
    }
  }

  // A socket can close before its handler finishes (notably during asynchronous scrypt).
  let handlers = 0
  let closed = false
  function dispose() {
    uploads.close()
    desktop.close()
    db.close()
  }
  const server = new RelayServer({
    requestTimeout: TRANSFER_TIMEOUT, headersTimeout: 15000, maxHeaderSize: relayHeaderSize(options.adminPassword),
  }, (req, res) => {
    // A keep-alive connection may still submit another request while the server drains.
    if (!server.listening) {
      res.shouldKeepAlive = false
      return respondError(res, new TeamError(503, 'stopping', '中转服务正在关闭'))
    }
    limitBodyTime(req)
    handlers++
    void route(req, res).catch(error => respondError(res, error)).finally(() => {
      handlers--
      if (closed && !handlers) dispose()
    })
  })
  const accounts = new Accounts(db, audit, server)
  const mobile = new MobileRelay(accounts)
  server.mobile = mobile
  const official = new OfficialSettings(db, audit, accounts, options)
  const inference = new OfficialRelay(official, accounts)
  server.official = inference
  const contacts = new Contacts(db)
  const messages = new Messages(db, contacts)
  const login = new LoginSettings(db, audit, accounts, options)
  const dingtalk = new DingTalkLogin(login, accounts)
  server.once('close', () => {
    dingtalk.clear()
    closed = true
    if (!handlers) dispose()
  })
  return { server, accounts }
}
