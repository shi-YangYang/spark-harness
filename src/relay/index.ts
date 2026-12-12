import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { z } from 'zod'
import { TeamError, displayNameSchema, handleSchema, passwordSchema } from '../shared/team.ts'
import { Accounts } from './accounts.ts'
import { openDatabase } from '../shared/database.ts'
import { json, Limits, parse, readJson, respondError } from './http.ts'

const credentials = z.strictObject({ handle: handleSchema, password: passwordSchema })
const registration = credentials.extend({ displayName: displayNameSchema, invite: z.string().max(256).optional() })
const authHelp = '账号需为 3 至 32 位小写字母、数字、下划线或短横线，密码需为 8 至 256 位'

export type RelayOptions = { database: string; invite?: string }

export function createRelay({ database, invite }: RelayOptions) {
  const db = openDatabase(database)
  const accounts = new Accounts(db, invite)
  const limits = new Limits()

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, 'http://relay')
    const route = req.method + ' ' + url.pathname
    if (route === 'GET /healthz') return json(res, { ok: true })
    const body = req.method === 'POST' ? await readJson(req) : undefined
    if (route === 'POST /v1/register' || route === 'POST /v1/login') {
      // Only trust the actual TCP peer, not client-supplied forwarding headers.
      limits.take('auth:' + req.socket.remoteAddress, 120)
      if (route === 'POST /v1/register') {
        const registrationData = parse(registration, body, authHelp + '，昵称需为 1 至 48 位')
        return json(res, await accounts.register(registrationData), 201)
      }
      const login = parse(credentials, body, authHelp)
      limits.take('login:' + login.handle, 12)
      return json(res, await accounts.login(login))
    }

    const session = accounts.authenticate(req.headers.authorization)
    switch (route) {
      case 'POST /v1/logout': {
        accounts.logout(session)
        return json(res, { ok: true })
      }
      default:
        throw new TeamError(404, 'not_found', '接口不存在')
    }
  }

  const server = createServer({ requestTimeout: 30000, headersTimeout: 15000 }, (req, res) => {
    void route(req, res).catch(error => respondError(res, error))
  })
  server.once('close', () => db.close())
  return server
}
